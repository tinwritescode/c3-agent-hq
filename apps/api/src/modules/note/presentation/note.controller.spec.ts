import { describe, expect, test } from 'bun:test';

import { z } from 'zod';

import { LocalTokenManager } from '../../../platform/auth/local-token-manager';
import {
  IDEMPOTENCY_HEADER_NAME,
  IDEMPOTENCY_REPLAYED_HEADER,
} from '../../../platform/idempotency/idempotency.types';
import {
  createTestConfig,
  parseJsonResponse,
  startTestServer,
} from '../../../test/http-test-helper';

import { cursorNotePageResponseSchema, noteResponseSchema } from './note.dto';

const openApiNotesSpecSchema = z.object({
  openapi: z.string(),
  paths: z.record(
    z.string(),
    z.record(z.string(), z.object({ security: z.array(z.unknown()).optional() })),
  ),
});

const problemErrorsSchema = z.object({
  errors: z.array(z.object({ location: z.string().optional() })).optional(),
});

describe('Notes HTTP CRUD, RFC compliance & OpenAPI 3.1 spec', () => {
  test('full end-to-end notes lifecycle, Idempotency-Key, ETag/If-Match, BOLA, and Cursor Pagination', async () => {
    const cfg = createTestConfig({
      jwtSecret: 'test-note-jwt-secret-32-bytes-min!',
      jwtIssuer: 'c3-test',
      jwtTtlMs: 15 * 60 * 1000,
    });
    const tokenManager = new LocalTokenManager({
      secret: cfg.jwtSecret,
      issuer: cfg.jwtIssuer,
      ttlMs: cfg.jwtTtlMs,
    });
    const aliceToken = `Bearer ${(await tokenManager.issue({ userId: 'alice', role: 'member' })).accessToken}`;
    const bobToken = `Bearer ${(await tokenManager.issue({ userId: 'bob', role: 'member' })).accessToken}`;

    const srv = await startTestServer({ cfg, tokenManager });
    try {
      // 0. OpenAPI 3.1 spec documents note endpoints with bearerAuth security automatically.
      const specRes = await fetch(`${srv.baseUrl}/openapi.json`);
      expect(specRes.status).toBe(200);
      const spec = await parseJsonResponse(specRes, openApiNotesSpecSchema);
      expect(spec.openapi).toBe('3.1.0');
      expect(spec.paths).toHaveProperty('/api/v1/notes');
      expect(spec.paths).toHaveProperty('/api/v1/notes/{id}');
      expect(spec.paths['/api/v1/notes']?.['get']?.security?.length).toBeGreaterThan(0);

      // 1. Unauthenticated request is rejected with 401.
      const unauthRes = await fetch(`${srv.baseUrl}/api/v1/notes`);
      expect(unauthRes.status).toBe(401);
      expect(unauthRes.headers.get('www-authenticate')).toContain('Bearer');
      expect(unauthRes.headers.get('content-type')).toContain('application/problem+json');

      // 2. Validation error on empty title -> 422 Problem Details.
      const badRes = await fetch(`${srv.baseUrl}/api/v1/notes`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: aliceToken,
        },
        body: JSON.stringify({ title: '' }),
      });
      expect(badRes.status).toBe(422);
      expect(badRes.headers.get('content-type')).toContain('application/problem+json');

      // 3. Create note with Idempotency-Key -> 201 + ETag + Location; replay preserves ID, ETag & Location.
      const createRes = await fetch(`${srv.baseUrl}/api/v1/notes`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: aliceToken,
          [IDEMPOTENCY_HEADER_NAME]: 'note-create-key-1',
        },
        body: JSON.stringify({ title: 'Architecture', body: 'Original body' }),
      });
      expect(createRes.status).toBe(201);
      const created = await parseJsonResponse(createRes, noteResponseSchema);
      expect(created.owner_id).toBe('alice');
      expect(created.title).toBe('Architecture');
      expect(created.version).toBe(1);
      expect(createRes.headers.get('etag')).toBe('"1"');
      expect(createRes.headers.get('location')).toBe(`/api/v1/notes/${created.id}`);

      // Replay with RFC 9651 quoted Structured Field string preserves exact ETag and Location.
      const replayRes = await fetch(`${srv.baseUrl}/api/v1/notes`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: aliceToken,
          [IDEMPOTENCY_HEADER_NAME]: '"note-create-key-1"',
        },
        body: JSON.stringify({ title: 'Architecture', body: 'Original body' }),
      });
      expect(replayRes.status).toBe(201);
      expect(replayRes.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBe('true');
      expect(replayRes.headers.get('etag')).toBe('"1"');
      expect(replayRes.headers.get('location')).toBe(`/api/v1/notes/${created.id}`);
      const replayed = await parseJsonResponse(replayRes, noteResponseSchema);
      expect(replayed.id).toBe(created.id);

      // 3b. BOLA/IDOR check: bob cannot access alice's note -> 404.
      const bobGetRes = await fetch(`${srv.baseUrl}/api/v1/notes/${created.id}`, {
        headers: { Authorization: bobToken },
      });
      expect(bobGetRes.status).toBe(404);

      // 3c. Partial PATCH with RFC 9110 If-Match: "1" (omitting body preserves "Original body").
      const patchRes = await fetch(`${srv.baseUrl}/api/v1/notes/${created.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: aliceToken,
          'If-Match': '"1"',
        },
        body: JSON.stringify({ title: 'Architecture v2' }),
      });
      expect(patchRes.status).toBe(200);
      expect(patchRes.headers.get('etag')).toBe('"2"');
      const updated = await parseJsonResponse(patchRes, noteResponseSchema);
      expect(updated.version).toBe(2);
      expect(updated.title).toBe('Architecture v2');
      expect(updated.body).toBe('Original body');

      // 3d. RFC 9110 comma-separated If-Match list ("1", "2") matches version 2 -> version 3.
      const listMatchRes = await fetch(`${srv.baseUrl}/api/v1/notes/${created.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: aliceToken,
          'If-Match': '"1", "2"',
        },
        body: JSON.stringify({ body: 'Updated body only' }),
      });
      expect(listMatchRes.status).toBe(200);
      expect(listMatchRes.headers.get('etag')).toBe('"3"');

      // 3e. RFC 9110 wildcard If-Match: * matches any existing version -> version 4.
      const wildcardRes = await fetch(`${srv.baseUrl}/api/v1/notes/${created.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: aliceToken,
          'If-Match': '*',
        },
        body: JSON.stringify({ title: 'Wildcard Update' }),
      });
      expect(wildcardRes.status).toBe(200);
      expect(wildcardRes.headers.get('etag')).toBe('"4"');

      // 3f. Stale If-Match: "1" and weak W/"4" -> RFC 9110 412 Precondition Failed.
      for (const hdr of ['"1"', 'W/"4"']) {
        const res = await fetch(`${srv.baseUrl}/api/v1/notes/${created.id}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: aliceToken,
            'If-Match': hdr,
          },
          body: JSON.stringify({ title: 'Stale If-Match' }),
        });
        expect(res.status).toBe(412);
      }

      // 3g. Missing both If-Match and version -> RFC 6585 428 Precondition Required.
      const noPrecondRes = await fetch(`${srv.baseUrl}/api/v1/notes/${created.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: aliceToken,
        },
        body: JSON.stringify({ title: 'No Precondition' }),
      });
      expect(noPrecondRes.status).toBe(428);

      // 3h. Stale body version fallback -> 409 Conflict.
      const staleRes = await fetch(`${srv.baseUrl}/api/v1/notes/${created.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: aliceToken,
        },
        body: JSON.stringify({ title: 'Stale overwrite', version: 1 }),
      });
      expect(staleRes.status).toBe(409);

      // 4. Get note -> 200 + ETag: "4".
      const getRes = await fetch(`${srv.baseUrl}/api/v1/notes/${created.id}`, {
        headers: { Authorization: aliceToken },
      });
      expect(getRes.status).toBe(200);
      expect(getRes.headers.get('etag')).toBe('"4"');

      // 5. Invalid UUID path param -> 422 with location "path.id".
      const invalidIdRes = await fetch(`${srv.baseUrl}/api/v1/notes/not-a-uuid`, {
        headers: { Authorization: aliceToken },
      });
      expect(invalidIdRes.status).toBe(422);
      const invalidIdProblem = await parseJsonResponse(invalidIdRes, problemErrorsSchema);
      expect(invalidIdProblem.errors?.[0]?.location).toBe('path.id');

      // 5b. Invalid query limit -> 422 with location "query.limit".
      const badLimitRes = await fetch(`${srv.baseUrl}/api/v1/notes?limit=0`, {
        headers: { Authorization: aliceToken },
      });
      expect(badLimitRes.status).toBe(422);
      const badLimitProblem = await parseJsonResponse(badLimitRes, problemErrorsSchema);
      expect(badLimitProblem.errors?.[0]?.location).toBe('query.limit');

      // 5c. Strict Huma-compatible validation edge cases:
      //     - Unknown JSON property -> 422 with location "body.<key>"
      //     - Unsupported Content-Type (text/plain) -> 415 (and 401 when unauthenticated)
      //     - Empty JSON body -> 400 (and 401 when unauthenticated)
      //     - Body version > int32 max (2147483648) -> 422 at DTO boundary
      const unknownFieldRes = await fetch(`${srv.baseUrl}/api/v1/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: aliceToken },
        body: JSON.stringify({ title: 'Strict', boddy: 'unexpected' }),
      });
      expect(unknownFieldRes.status).toBe(422);
      const unknownFieldProblem = await parseJsonResponse(unknownFieldRes, problemErrorsSchema);
      expect(unknownFieldProblem.errors?.[0]?.location).toBe('body.boddy');

      const textPlainRes = await fetch(`${srv.baseUrl}/api/v1/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', Authorization: aliceToken },
        body: JSON.stringify({ title: 'Wrong Media Type' }),
      });
      expect(textPlainRes.status).toBe(415);
      expect(textPlainRes.headers.get('content-type')).toContain('application/problem+json');

      const unauthTextPlainRes = await fetch(`${srv.baseUrl}/api/v1/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ title: 'Wrong Media Type Unauth' }),
      });
      expect(unauthTextPlainRes.status).toBe(401);

      const emptyJsonBodyRes = await fetch(`${srv.baseUrl}/api/v1/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: aliceToken },
        body: '',
      });
      expect(emptyJsonBodyRes.status).toBe(400);
      expect(emptyJsonBodyRes.headers.get('content-type')).toContain('application/problem+json');

      const unauthEmptyBodyRes = await fetch(`${srv.baseUrl}/api/v1/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '',
      });
      expect(unauthEmptyBodyRes.status).toBe(401);

      const overflowVersionRes = await fetch(`${srv.baseUrl}/api/v1/notes/${created.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: aliceToken },
        body: JSON.stringify({ title: 'Overflow', version: 2_147_483_648 }),
      });
      expect(overflowVersionRes.status).toBe(422);

      // 5d. Malformed JSON does NOT short-circuit before auth (401) or routing (404).
      const unauthBadJsonRes = await fetch(`${srv.baseUrl}/api/v1/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{not-valid-json',
      });
      expect(unauthBadJsonRes.status).toBe(401);
      expect(unauthBadJsonRes.headers.get('www-authenticate')).toContain('Bearer');

      const missingRouteBadJsonRes = await fetch(`${srv.baseUrl}/nonexistent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{not-valid-json',
      });
      expect(missingRouteBadJsonRes.status).toBe(404);

      // 6. Delete note -> 204.
      const delRes = await fetch(`${srv.baseUrl}/api/v1/notes/${created.id}`, {
        method: 'DELETE',
        headers: { Authorization: aliceToken },
      });
      expect(delRes.status).toBe(204);

      // 7. Get deleted note -> 404.
      const missingRes = await fetch(`${srv.baseUrl}/api/v1/notes/${created.id}`, {
        headers: { Authorization: aliceToken },
      });
      expect(missingRes.status).toBe(404);

      // 8. Cursor pagination: create 3 notes for alice, fetch page 1 (limit=2) then page 2 via next_cursor.
      for (const title of ['First', 'Second', 'Third']) {
        const res = await fetch(`${srv.baseUrl}/api/v1/notes`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: aliceToken,
          },
          body: JSON.stringify({ title }),
        });
        expect(res.status).toBe(201);
        await Bun.sleep(5);
      }

      const page1Res = await fetch(`${srv.baseUrl}/api/v1/notes?limit=2`, {
        headers: { Authorization: aliceToken },
      });
      expect(page1Res.status).toBe(200);
      const page1 = await parseJsonResponse(page1Res, cursorNotePageResponseSchema);
      expect(page1.items).toHaveLength(2);
      expect(page1.has_more).toBe(true);
      expect(page1.limit).toBe(2);
      expect(page1.next_cursor).toBeTruthy();
      expect(page1Res.headers.get('link')).toContain('rel="next"');

      const page2Res = await fetch(
        `${srv.baseUrl}/api/v1/notes?limit=2&cursor=${page1.next_cursor ?? ''}`,
        { headers: { Authorization: aliceToken } },
      );
      expect(page2Res.status).toBe(200);
      const page2 = await parseJsonResponse(page2Res, cursorNotePageResponseSchema);
      expect(page2.items).toHaveLength(1);
      expect(page2.has_more).toBe(false);
      expect(page2.next_cursor).toBeUndefined();
      expect(page2.items[0]?.id).not.toBe(page1.items[1]?.id);

      // 9. Invalid cursor -> 400 Problem Details.
      const badCurRes = await fetch(`${srv.baseUrl}/api/v1/notes?cursor=not-valid-base64!!!`, {
        headers: { Authorization: aliceToken },
      });
      expect(badCurRes.status).toBe(400);
      expect(badCurRes.headers.get('content-type')).toContain('application/problem+json');

      // 10. Unicode surrogate pairs count by code points (61 emojis = 122 UTF-16 units passes; 121 fails).
      const emojiOkRes = await fetch(`${srv.baseUrl}/api/v1/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: aliceToken },
        body: JSON.stringify({ title: '🚀'.repeat(61) }),
      });
      expect(emojiOkRes.status).toBe(201);

      const emojiTooLongRes = await fetch(`${srv.baseUrl}/api/v1/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: aliceToken },
        body: JSON.stringify({ title: '🚀'.repeat(121) }),
      });
      expect(emojiTooLongRes.status).toBe(422);
    } finally {
      await srv.close();
    }
  });
});
