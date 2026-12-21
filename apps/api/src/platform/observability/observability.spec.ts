import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

import { createTransport, type TransportMakeRequestResponse } from '@sentry/core';
import { Pool } from 'pg';
import { z } from 'zod';

import { PrismaNoteRepository } from '../../modules/note/infrastructure/prisma-note.repository';
import {
  createTestConfig,
  parseJsonResponse,
  type RunningTestServer,
  startTestServer,
} from '../../test/http-test-helper';
import { runMigrations } from '../database/migrator';
import { PrismaService } from '../database/prisma.service';

import { type Observability, startObservability } from './observability';

const FAKE_DSN = 'http://public@sentry.invalid/1';

const envelopeItemHeaderSchema = z.object({ type: z.string() });

const spanSchema = z.object({
  trace_id: z.string(),
  span_id: z.string(),
  parent_span_id: z.string().optional(),
  name: z.string(),
  is_segment: z.boolean(),
  status: z.string(),
  attributes: z.record(z.string(), z.object({ value: z.unknown() })),
});
type SentSpan = z.infer<typeof spanSchema>;

const errorEventSchema = z.object({
  exception: z.object({ values: z.array(z.object({ type: z.string(), value: z.string() })) }),
  tags: z.record(z.string(), z.unknown()).optional(),
  contexts: z.object({ trace: z.object({ trace_id: z.string() }) }),
});

const spanContainerSchema = z.object({ items: z.array(spanSchema) });

/** Keeps every envelope as the bytes the SDK would have put on the network. */
function createRecordingTransport() {
  const envelopes: string[] = [];

  function items(type: string): unknown[] {
    return envelopes.flatMap((envelope) => {
      const lines = envelope.split('\n');
      const payloads: unknown[] = [];
      for (let index = 1; index + 1 < lines.length; index += 2) {
        const header = envelopeItemHeaderSchema.parse(JSON.parse(lines[index] ?? ''));
        if (header.type === type) {
          payloads.push(JSON.parse(lines[index + 1] ?? ''));
        }
      }
      return payloads;
    });
  }

  return {
    factory: (options: Parameters<typeof createTransport>[0]) =>
      createTransport(options, ({ body }): Promise<TransportMakeRequestResponse> => {
        envelopes.push(typeof body === 'string' ? body : new TextDecoder().decode(body));
        return Promise.resolve({ statusCode: 200 });
      }),
    clear: (): void => {
      envelopes.length = 0;
    },
    text: (): string => envelopes.join('\n'),
    spans: (): SentSpan[] =>
      items('span').flatMap((payload) => spanContainerSchema.parse(payload).items),
    errors: () => items('event').map((payload) => errorEventSchema.parse(payload)),
  };
}

function isInside(options: { spans: SentSpan[]; span: SentSpan; ancestor: SentSpan }): boolean {
  const { spans, span, ancestor } = options;
  if (span.parent_span_id === ancestor.span_id) {
    return true;
  }
  const parent = spans.find((candidate) => candidate.span_id === span.parent_span_id);
  return parent !== undefined && isInside({ spans, span: parent, ancestor });
}

const tokenSchema = z.object({ access_token: z.string() });

async function issueToken(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'demo', password: 'demo1234' }),
  });
  return (await parseJsonResponse(res, tokenSchema)).access_token;
}

describe('observability', () => {
  test('sends nothing without a DSN', async () => {
    const sentry = createRecordingTransport();
    const observability = await startObservability({
      dsn: '',
      environment: 'test',
      tracesSampleRate: 1,
      transport: sentry.factory,
    });
    const server = await startTestServer({ observability });

    try {
      await issueToken(server.baseUrl);
      observability.reportError({ error: new Error('not for Sentry'), requestId: 'r-1' });
      await observability.flush(1_000);
      expect(sentry.text()).toBe('');
    } finally {
      await server.close();
      await observability.close(1_000);
    }
  });
});

const testDbUrl = process.env['TEST_DATABASE_URL']?.trim() ?? '';

describe.skipIf(testDbUrl === '')('observability with a DSN, against PostgreSQL', () => {
  const sentry = createRecordingTransport();
  const dbName = `c3_observability_${randomUUID().replaceAll('-', '')}`;
  let admin: Pool;
  let prisma: PrismaService;
  let observability: Observability;
  let server: RunningTestServer;
  let token: string;

  beforeAll(async () => {
    admin = new Pool({ connectionString: testDbUrl, max: 1 });
    await admin.query(`CREATE DATABASE ${dbName}`);
    const databaseUrl = new URL(testDbUrl);
    databaseUrl.pathname = `/${dbName}`;

    observability = await startObservability({
      dsn: FAKE_DSN,
      environment: 'test',
      tracesSampleRate: 1,
      transport: sentry.factory,
    });
    const cfg = createTestConfig({ databaseUrl: databaseUrl.toString() });
    prisma = new PrismaService(cfg);
    await prisma.connect();
    await runMigrations({
      pool: prisma.pool,
      migrationsDir: resolve(import.meta.dir, '../../../prisma/migrations'),
    });
    server = await startTestServer({
      cfg,
      noteRepository: new PrismaNoteRepository(prisma),
      observability,
    });
    token = await issueToken(server.baseUrl);
  }, 60_000);

  afterAll(async () => {
    await server.close();
    await prisma.disconnect();
    await observability.close(1_000);
    await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin.end();
  });

  /** Runs one call and returns what Sentry received because of it. */
  async function observe(options: { path: string; init?: RequestInit }): Promise<Response> {
    sentry.clear();
    const headers = new Headers(options.init?.headers);
    headers.set('Authorization', `Bearer ${token}`);
    const res = await fetch(`${server.baseUrl}${options.path}`, { ...options.init, headers });
    await res.arrayBuffer();
    await observability.flush(2_000);
    return res;
  }

  function createNote(note: { title: string; body: string }): Promise<Response> {
    return observe({
      path: '/api/v1/notes',
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(note),
      },
    });
  }

  test('a request is one trace from the HTTP span to its database queries', async () => {
    const res = await createNote({ title: 'A', body: 'B' });
    expect(res.status).toBe(201);

    const spans = sentry.spans();
    const request = spans.find((span) => span.name === 'POST /api/v1/notes');
    expect(request).toMatchObject({
      is_segment: true,
      status: 'ok',
      attributes: {
        'http.route': { value: '/api/v1/notes' },
        'http.response.status_code': { value: 201 },
        request_id: { value: res.headers.get('x-request-id') },
      },
    });

    const insert = spans.find((span) => span.name.startsWith('INSERT'));
    if (!request || !insert) {
      throw new Error(`missing span in: ${spans.map((span) => span.name).join(', ')}`);
    }
    expect(insert.trace_id).toBe(request.trace_id);
    expect(isInside({ spans, span: insert, ancestor: request })).toBe(true);
  });

  test('a span is named by the route, not by the Note it reads', async () => {
    const id = randomUUID();
    const res = await observe({ path: `/api/v1/notes/${id}` });
    expect(res.status).toBe(404);
    expect(sentry.spans().map((span) => span.name)).toContain('GET /api/v1/notes/:id');
  });

  test("continues the browser's trace", async () => {
    const traceId = randomBytes(16).toString('hex');
    const parentSpanId = randomBytes(8).toString('hex');
    await observe({
      path: '/api/v1/notes',
      init: { headers: { 'sentry-trace': `${traceId}-${parentSpanId}-1` } },
    });

    const request = sentry.spans().find((span) => span.name === 'GET /api/v1/notes');
    expect(request).toMatchObject({ trace_id: traceId, parent_span_id: parentSpanId });
  });

  test('starts a trace of its own when the caller has none', async () => {
    await observe({ path: '/api/v1/notes' });
    const [first] = sentry.spans();
    await observe({ path: '/api/v1/notes' });
    const [second] = sentry.spans();
    expect(first?.trace_id).toBeString();
    expect(second?.trace_id).not.toBe(first?.trace_id ?? '');
  });

  test('does not trace health checks', async () => {
    await observe({ path: '/healthz' });
    expect(sentry.spans()).toEqual([]);
  });

  test('a 500 is one error with its request id, in the trace of the request', async () => {
    // PostgreSQL cannot store a NUL character, so this insert fails inside the database.
    const res = await createNote({ title: 'nul \u0000', body: 'B' });
    expect(res.status).toBe(500);

    const [event, ...others] = sentry.errors();
    expect(others).toEqual([]);
    expect(event?.tags).toMatchObject({ request_id: res.headers.get('x-request-id') });
    expect(event?.tags?.['db_error_code']).toBeString();
    const request = sentry.spans().find((span) => span.name === 'POST /api/v1/notes');
    expect(request?.status).toBe('error');
    expect(event?.contexts.trace.trace_id).toBe(request?.trace_id ?? 'no request span');
  });

  test('a refused request is not an error', async () => {
    const res = await createNote({ title: '', body: 'B' });
    expect(res.status).toBe(422);
    expect(sentry.errors()).toEqual([]);
  });

  test('never sends tokens, Note titles, bodies or searches', async () => {
    const secrets = {
      title: 'zq-title',
      body: 'zq-body',
      search: 'zq-search',
      cookie: 'zq-cookie',
    };
    const sent: string[] = [];

    await createNote(secrets);
    sent.push(sentry.text());
    const failed = await createNote({ title: `${secrets.title} \u0000`, body: secrets.body });
    expect(failed.status).toBe(500);
    sent.push(sentry.text());
    await observe({
      path: `/api/v1/notes?q=${secrets.search}`,
      init: { headers: { Cookie: `session=${secrets.cookie}` } },
    });
    sent.push(sentry.text());

    // Prisma prints the arguments of a call it refuses.
    sentry.clear();
    const refused: unknown = await prisma.client.note
      // @ts-expect-error -- an argument Prisma refuses
      .create({ data: { title: secrets.title, body: secrets.body, unknown: true } })
      .catch((error: unknown) => error);
    expect(String(refused)).toContain(secrets.title);
    observability.reportError({ error: refused, requestId: 'r-2' });
    observability.reportError({
      error: new Error('could not save the Note', { cause: refused }),
      requestId: 'r-3',
    });
    await observability.flush(2_000);
    expect(sentry.errors()).toHaveLength(2);
    sent.push(sentry.text());

    const text = sent.join('\n');
    for (const secret of [...Object.values(secrets), token]) {
      expect(text).not.toContain(secret);
    }
  });
});
