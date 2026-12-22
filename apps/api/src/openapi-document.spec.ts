import { afterEach, beforeAll, describe, expect, test } from 'bun:test';

import type { OpenAPIObject } from '@nestjs/swagger';
import { z } from 'zod';

import {
  buildAttachmentStorageKey,
  parseAttachmentId,
} from './modules/attachment/domain/attachment.model';
import {
  MemoryObjectStorage,
  UnconfiguredObjectStorage,
} from './modules/attachment/domain/object-storage.port';
import { ExportEngineUnavailableError } from './modules/note/domain/note-export.port';
import { parseNoteId } from './modules/note/domain/note.model';
import { MemoryNoteRepository } from './modules/note/domain/note.repository';
import { createOpenApiDocument } from './openapi-document';
import { createTestConfig, type RunningTestServer, startTestServer } from './test/http-test-helper';

// Frozen: Go C3 defines the C3 Core API (ADR 0007). New operations are C3 TS Extensions.
const C3_CORE_API_OPERATIONS = [
  'auth-me',
  'create-note',
  'delete-note',
  'get-note',
  'health-check',
  'issue-token',
  'list-notes',
  'update-note',
];

const documentedResponseSchema = z.object({
  headers: z.record(z.string(), z.object({ required: z.boolean().optional() })).default({}),
  content: z.record(z.string(), z.object({ schema: z.unknown() })).default({}),
});
const operationSchema = z.object({
  operationId: z.string(),
  tags: z.array(z.string()),
  responses: z.record(z.string(), documentedResponseSchema),
});
const pathItemSchema = z.record(z.string(), operationSchema);

type Operation = z.infer<typeof operationSchema>;

function listOperations(document: OpenAPIObject): Operation[] {
  return Object.values(document.paths).flatMap((item) => Object.values(pathItemSchema.parse(item)));
}

let document: OpenAPIObject;
beforeAll(async () => {
  document = await createOpenApiDocument();
});

describe('OpenAPI document', () => {
  test('is built without a database and equals what the API serves', async () => {
    const server = await startTestServer();
    try {
      const served: unknown = await (await fetch(`${server.baseUrl}/openapi.json`)).json();
      expect(JSON.parse(JSON.stringify(document))).toEqual(served);
    } finally {
      await server.close();
    }
  });

  test('tags every operation as exactly one of C3 Core API and C3 TS Extension', () => {
    const operations = listOperations(document);
    const surfaces = operations.map(({ operationId, tags }) => ({
      operationId,
      surfaces: tags.filter((tag) => tag === 'C3 Core API' || tag === 'C3 TS Extension').length,
    }));
    expect(surfaces.filter((entry) => entry.surfaces !== 1)).toEqual([]);

    const core = operations.filter(({ tags }) => tags.includes('C3 Core API'));
    expect(core.map(({ operationId }) => operationId).toSorted()).toEqual(C3_CORE_API_OPERATIONS);
    expect(document.tags?.map((tag) => tag.name)).toEqual(['C3 Core API', 'C3 TS Extension']);
  });

  test('documents only response headers a browser on another origin can read', async () => {
    const server = await startTestServer();
    try {
      const res = await fetch(`${server.baseUrl}/healthz`, {
        headers: { Origin: 'https://app.example.com' },
      });
      const exposed = (res.headers.get('access-control-expose-headers') ?? '').split(', ');
      const corsSafelisted = new Set(['Cache-Control', 'Pragma']);
      const documented = listOperations(document).flatMap((operation) =>
        Object.values(operation.responses).flatMap((response) => Object.keys(response.headers)),
      );
      const unreadable = documented.filter(
        (name) => !exposed.includes(name) && !corsSafelisted.has(name),
      );
      expect([...new Set(unreadable)]).toEqual([]);
    } finally {
      await server.close();
    }
  });
});

/** Asserts a live response is what the document promises for that operation and status. */
async function expectDocumented(operationId: string, res: Response): Promise<void> {
  const operation = listOperations(document).find((op) => op.operationId === operationId);
  const documented = operation?.responses[String(res.status)];
  if (!documented) {
    throw new Error(`${operationId} does not document status ${res.status}`);
  }
  const requiredHeaders = Object.entries(documented.headers)
    .filter(([, header]) => header.required)
    .map(([name]) => name);
  expect(requiredHeaders).toContain('X-Request-Id');
  expect(requiredHeaders.filter((name) => !res.headers.has(name))).toEqual([]);

  const contentType = res.headers.get('content-type')?.split(';')[0] ?? '';
  expect(Object.keys(documented.content)).toEqual(contentType ? [contentType] : []);
  const bodySchema = documented.content[contentType]?.schema;
  if (contentType.endsWith('json')) {
    const selfContained: unknown = JSON.parse(
      JSON.stringify({
        ...z.record(z.string(), z.unknown()).parse(bodySchema),
        $defs: document.components?.schemas,
      }).replaceAll('#/components/schemas/', '#/$defs/'),
    );
    const body: unknown = await res.json();
    expect(
      z.fromJSONSchema(z.record(z.string(), z.any()).parse(selfContained)).parse(body),
    ).toEqual(body);
  }
}

async function expectCase(operationId: string, status: number, res: Response): Promise<void> {
  expect(res.status).toBe(status);
  await expectDocumented(operationId, res);
}

describe('live responses match the document', () => {
  let server: RunningTestServer;
  let authorization = '';

  async function start(options: Parameters<typeof startTestServer>[0] = {}): Promise<void> {
    server = await startTestServer(options);
    const res = await fetch(`${server.baseUrl}/api/v1/auth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'demo', password: 'demo1234' }),
    });
    await expectDocumented('issue-token', res.clone());
    authorization = `Bearer ${z.object({ access_token: z.string() }).parse(await res.json()).access_token}`;
  }

  function call(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    return fetch(`${server.baseUrl}${path}`, {
      method,
      headers: { Authorization: authorization, 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
  }

  afterEach(async () => {
    await server.close();
  });

  const missingId = '00000000-0000-4000-8000-000000000000';

  test('reads, writes and client errors', async () => {
    const objectStorage = new MemoryObjectStorage();
    await start({ objectStorage });
    const key = { 'Idempotency-Key': 'key-1' };
    const created = await call('POST', '/api/v1/notes', { title: 'One' }, key);
    const id = z.object({ id: z.string() }).parse(await created.clone().json()).id;
    await expectCase('create-note', 201, created);
    const note = `/api/v1/notes/${id}`;

    await expectCase('create-note', 422, await call('POST', '/api/v1/notes', { title: 'X' }, key));
    await expectCase('create-note', 422, await call('POST', '/api/v1/notes', { title: '' }));
    await expectCase('create-note', 400, await call('POST', '/api/v1/notes', '{'));
    await expectCase(
      'create-note',
      413,
      await call('POST', '/api/v1/notes', { title: 'x'.repeat(2_000_000) }),
    );
    await expectCase(
      'create-note',
      415,
      await call('POST', '/api/v1/notes', 'plain', { 'Content-Type': 'text/plain' }),
    );
    await expectCase(
      'create-note',
      401,
      await call('POST', '/api/v1/notes', { title: 'x' }, { Authorization: '' }),
    );

    await expectCase('list-notes', 200, await call('GET', '/api/v1/notes'));
    await expectCase('list-notes', 400, await call('GET', '/api/v1/notes?cursor=!!bad!!'));
    await expectCase('list-notes', 422, await call('GET', '/api/v1/notes?limit=0'));
    await expectCase('get-note', 200, await call('GET', note));
    await expectCase('get-note', 404, await call('GET', `/api/v1/notes/${missingId}`));
    await expectCase('get-note', 422, await call('GET', '/api/v1/notes/not-a-uuid'));

    const edit = (headers: Record<string, string>, body: unknown = { title: 'Two' }) =>
      call('PATCH', note, body, headers);
    await expectCase('update-note', 428, await edit({}));
    await expectCase('update-note', 400, await edit({ 'If-Match': '"1"' }, { version: 2 }));
    await expectCase('update-note', 200, await edit({ 'If-Match': '"1"' }));
    await expectCase('update-note', 412, await edit({ 'If-Match': '"1"' }));
    await expectCase('update-note', 409, await edit({}, { title: 'Three', version: 1 }));
    await expectCase(
      'update-note',
      404,
      await call('PATCH', `/api/v1/notes/${missingId}`, { title: 'x' }, { 'If-Match': '*' }),
    );

    await expectCase('export-notes-csv', 200, await call('GET', '/api/v1/notes/export.csv'));
    const eventsStream = await call('GET', '/api/v1/notes/events', undefined, {
      Accept: 'text/event-stream',
    });
    await expectCase('stream-note-events', 200, eventsStream);
    await eventsStream.body?.cancel();
    await expectCase(
      'stream-note-events',
      401,
      await fetch(`${server.baseUrl}/api/v1/notes/events`, {
        headers: { Accept: 'text/event-stream' },
      }),
    );
    const job = await call('POST', '/api/v1/notes/imports', { items: [{ title: 'Imported' }] });
    const jobId = z.object({ id: z.string() }).parse(await job.clone().json()).id;
    await expectCase('enqueue-note-import', 202, job);
    await expectCase(
      'enqueue-note-import',
      422,
      await call('POST', '/api/v1/notes/imports', { items: [] }),
    );
    await expectCase(
      'get-note-import-job',
      200,
      await call('GET', `/api/v1/notes/imports/${jobId}`),
    );
    await expectCase(
      'get-note-import-job',
      404,
      await call('GET', `/api/v1/notes/imports/${missingId}`),
    );

    // Attachment operations (C3 TS Extension)
    await expectCase('list-note-attachments', 200, await call('GET', `${note}/attachments`));
    await expectCase(
      'list-note-attachments',
      404,
      await call('GET', `/api/v1/notes/${missingId}/attachments`),
    );
    const presignedRes = await call('POST', `${note}/attachments/presign`, {
      filename: 'hello.txt',
      content_type: 'text/plain',
      size_bytes: 5,
    });
    const presignedBody = z
      .object({ attachment: z.object({ id: z.string() }) })
      .parse(await presignedRes.clone().json());
    await expectCase('presign-note-attachment', 201, presignedRes);
    await expectCase(
      'presign-note-attachment',
      422,
      await call('POST', `${note}/attachments/presign`, {
        filename: 'bad.exe',
        content_type: 'application/octet-stream',
        size_bytes: 5,
      }),
    );
    await expectCase(
      'presign-note-attachment',
      404,
      await call('POST', `/api/v1/notes/${missingId}/attachments/presign`, {
        filename: 'hello.txt',
        content_type: 'text/plain',
        size_bytes: 5,
      }),
    );

    const attachmentId = presignedBody.attachment.id;
    // Object not uploaded yet -> 409 Conflict; pending attachment download -> 404 Not Found.
    await expectCase(
      'confirm-note-attachment',
      409,
      await call('POST', `${note}/attachments/${attachmentId}/confirm`),
    );
    await expectCase(
      'get-note-attachment-download-url',
      404,
      await call('GET', `${note}/attachments/${attachmentId}/download-url`),
    );
    await expectCase(
      'confirm-note-attachment',
      404,
      await call('POST', `${note}/attachments/${missingId}/confirm`),
    );

    // Simulate direct browser PUT to object storage, then confirm & issue download URL.
    const storageKey = buildAttachmentStorageKey(parseNoteId(id), parseAttachmentId(attachmentId));
    objectStorage.putObject(storageKey, {
      body: new TextEncoder().encode('hello'),
      contentType: 'text/plain',
    });
    await expectCase(
      'confirm-note-attachment',
      200,
      await call('POST', `${note}/attachments/${attachmentId}/confirm`),
    );
    await expectCase(
      'get-note-attachment-download-url',
      200,
      await call('GET', `${note}/attachments/${attachmentId}/download-url`),
    );
    await expectCase(
      'delete-note-attachment',
      204,
      await call('DELETE', `${note}/attachments/${attachmentId}`),
    );
    await expectCase(
      'delete-note-attachment',
      404,
      await call('DELETE', `${note}/attachments/${attachmentId}`),
    );

    await expectCase('delete-note', 204, await call('DELETE', note));
    await expectCase('delete-note', 404, await call('DELETE', note));

    // Agent HQ operations (C3 TS Extension)
    await expectCase('list-agents', 200, await call('GET', '/api/v1/agents'));
    await expectCase('list-agents', 401, await fetch(`${server.baseUrl}/api/v1/agents`));
    const createdAgentRes = await call('POST', '/api/v1/agents', {
      handle: 'qa-specialist',
      name: 'QA Specialist',
      role: 'Verifies end-to-end flows and edge cases.',
      instructions: 'Check edge cases carefully.',
      avatar_key: 'operator',
    });
    const createdAgentId = z
      .object({ id: z.string() })
      .parse(await createdAgentRes.clone().json()).id;
    await expectCase('create-agent', 201, createdAgentRes);
    await expectCase(
      'create-agent',
      409,
      await call('POST', '/api/v1/agents', {
        handle: 'qa-specialist',
        name: 'Duplicate',
        role: 'Duplicate handle test',
      }),
    );
    await expectCase(
      'create-agent',
      404,
      await call('POST', '/api/v1/agents', {
        handle: 'ghost-skill-agent',
        name: 'Ghost Skill',
        role: 'Missing skill test',
        skill_ids: [missingId],
      }),
    );
    await expectCase(
      'create-agent',
      422,
      await call('POST', '/api/v1/agents', {
        handle: 'Bad Handle!',
        name: '',
        role: '',
      }),
    );
    await expectCase(
      'update-agent',
      200,
      await call('PATCH', `/api/v1/agents/${createdAgentId}`, {
        name: 'Principal QA Specialist',
      }),
    );
    await expectCase(
      'update-agent',
      409,
      await call('PATCH', `/api/v1/agents/${createdAgentId}`, {
        handle: 'lead',
      }),
    );
    await expectCase(
      'update-agent',
      404,
      await call('PATCH', `/api/v1/agents/${missingId}`, {
        name: 'Missing',
      }),
    );

    const skillsListRes = await call('GET', '/api/v1/skills');
    const seededSkills = z
      .object({ items: z.array(z.object({ id: z.string(), handle: z.string() })) })
      .parse(await skillsListRes.clone().json()).items;
    await expectCase('list-skills', 200, skillsListRes);

    const starterSkillId = seededSkills[0]?.id ?? missingId;
    const createdSkillRes = await call('POST', '/api/v1/skills', {
      skill_md: [
        '---',
        'handle: release-checklist',
        'name: Release Checklist',
        'description: Validates migrations and OpenAPI parity before shipping.',
        'allowedConnectors: [c3-workspace]',
        'allowedTools: [list_notes, get_note]',
        '---',
        '',
        '# Release Checklist',
        '',
        '1. Check forward-only SQL migrations.',
      ].join('\n'),
    });
    const createdSkillId = z
      .object({ id: z.string() })
      .parse(await createdSkillRes.clone().json()).id;
    await expectCase('create-skill', 201, createdSkillRes);
    await expectCase(
      'create-skill',
      409,
      await call('POST', '/api/v1/skills', {
        handle: 'release-checklist',
        name: 'Duplicate Skill',
        description: 'Duplicate handle check',
        instructions: '# Duplicate',
      }),
    );
    await expectCase(
      'create-skill',
      422,
      await call('POST', '/api/v1/skills', {
        skill_md: 'missing frontmatter',
      }),
    );
    await expectCase('get-skill', 200, await call('GET', `/api/v1/skills/${createdSkillId}`));
    await expectCase('get-skill', 404, await call('GET', `/api/v1/skills/${missingId}`));
    await expectCase(
      'update-skill',
      200,
      await call('PATCH', `/api/v1/skills/${createdSkillId}`, {
        name: 'Release Readiness Checklist',
      }),
    );
    await expectCase(
      'update-skill',
      409,
      await call('PATCH', `/api/v1/skills/${createdSkillId}`, {
        handle: 'deep-research',
      }),
    );
    await expectCase(
      'update-skill',
      404,
      await call('PATCH', `/api/v1/skills/${missingId}`, {
        name: 'Missing Skill',
      }),
    );
    await expectCase(
      'update-skill',
      422,
      await call('PATCH', `/api/v1/skills/${createdSkillId}`, {}),
    );
    await expectCase(
      'reset-skill',
      200,
      await call('POST', `/api/v1/skills/${starterSkillId}/reset`),
    );
    await expectCase('reset-skill', 404, await call('POST', `/api/v1/skills/${missingId}/reset`));
    await expectCase(
      'reset-skill',
      422,
      await call('POST', `/api/v1/skills/${createdSkillId}/reset`),
    );

    await expectCase(
      'set-agent-skills',
      200,
      await call('PUT', `/api/v1/agents/${createdAgentId}/skills`, {
        skill_ids: [createdSkillId],
      }),
    );
    await expectCase(
      'set-agent-skills',
      404,
      await call('PUT', `/api/v1/agents/${createdAgentId}/skills`, {
        skill_ids: [missingId],
      }),
    );
    await expectCase(
      'equip-agent-skill',
      200,
      await call('POST', `/api/v1/agents/${createdAgentId}/skills/${starterSkillId}`),
    );
    await expectCase(
      'equip-agent-skill',
      404,
      await call('POST', `/api/v1/agents/${createdAgentId}/skills/${missingId}`),
    );
    await expectCase(
      'unequip-agent-skill',
      200,
      await call('DELETE', `/api/v1/agents/${createdAgentId}/skills/${starterSkillId}`),
    );
    await expectCase(
      'unequip-agent-skill',
      404,
      await call('DELETE', `/api/v1/agents/${createdAgentId}/skills/${missingId}`),
    );

    await expectCase('delete-skill', 409, await call('DELETE', `/api/v1/skills/${starterSkillId}`));
    await expectCase('delete-skill', 204, await call('DELETE', `/api/v1/skills/${createdSkillId}`));
    await expectCase('delete-skill', 404, await call('DELETE', `/api/v1/skills/${createdSkillId}`));

    await expectCase('delete-agent', 204, await call('DELETE', `/api/v1/agents/${createdAgentId}`));
    await expectCase('delete-agent', 404, await call('DELETE', `/api/v1/agents/${createdAgentId}`));

    const listConnectorsRes = await call('GET', '/api/v1/connectors');
    const seededConnectors = z
      .object({ items: z.array(z.object({ id: z.string(), slug: z.string() })) })
      .parse(await listConnectorsRes.clone().json()).items;
    await expectCase('list-connectors', 200, listConnectorsRes);

    const createdConnectorRes = await call('POST', '/api/v1/connectors', {
      slug: 'status-webhook',
      name: 'Status Webhook',
      kind: 'http_webhook',
      description: 'Outbound webhook for OpenAPI contract verification',
      config: { url: 'https://hooks.example.com/status', method: 'POST' },
      headers: { Authorization: 'Bearer secret-token' },
      approval_policy: 'require_approval',
    });
    const createdConnectorId = z
      .object({ id: z.string() })
      .parse(await createdConnectorRes.clone().json()).id;
    await expectCase('create-connector', 201, createdConnectorRes);
    await expectCase(
      'create-connector',
      409,
      await call('POST', '/api/v1/connectors', {
        slug: 'status-webhook',
        name: 'Duplicate Webhook',
        kind: 'http_webhook',
        config: { url: 'https://hooks.example.com/status', method: 'POST' },
      }),
    );
    await expectCase(
      'create-connector',
      422,
      await call('POST', '/api/v1/connectors', {
        slug: 'bad-ssrf',
        name: 'Blocked Metadata',
        kind: 'http_webhook',
        config: { url: 'http://169.254.169.254/latest/meta-data' },
      }),
    );
    await expectCase(
      'update-connector',
      200,
      await call('PATCH', `/api/v1/connectors/${createdConnectorId}`, {
        approval_policy: 'auto',
      }),
    );
    await expectCase(
      'update-connector',
      404,
      await call('PATCH', `/api/v1/connectors/${missingId}`, {
        enabled: false,
      }),
    );
    const c3ConnectorId = seededConnectors.find((c) => c.slug === 'c3-workspace')?.id ?? missingId;
    await expectCase(
      'test-connector',
      200,
      await call('POST', `/api/v1/connectors/${c3ConnectorId}/test`),
    );
    await expectCase(
      'test-connector',
      404,
      await call('POST', `/api/v1/connectors/${missingId}/test`),
    );
    await expectCase(
      'delete-connector',
      409,
      await call('DELETE', `/api/v1/connectors/${c3ConnectorId}`),
    );
    await expectCase(
      'delete-connector',
      204,
      await call('DELETE', `/api/v1/connectors/${createdConnectorId}`),
    );
    await expectCase(
      'delete-connector',
      404,
      await call('DELETE', `/api/v1/connectors/${createdConnectorId}`),
    );

    // HITL Tool Approval operations (C3 TS Extension)
    await expectCase('list-tool-approvals', 200, await call('GET', '/api/v1/tool-approvals'));
    const approvalThreadRes = await call('POST', '/api/v1/agent-threads', {
      title: 'Approval OpenAPI thread',
    });
    const approvalThreadId = z.object({ id: z.string() }).parse(await approvalThreadRes.json()).id;
    const approvalRunRes = await call('POST', `/api/v1/agent-threads/${approvalThreadId}/runs`, {
      content: '@builder create a note titled "OpenAPI Approval Note" with body "Verified"',
    });
    const approvalRunId = z
      .object({ run: z.object({ id: z.string() }) })
      .parse(await approvalRunRes.json()).run.id;
    // Wait briefly for the mock run to reach awaiting_approval and create the pending ToolApproval.
    let pendingApprovalId = '';
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const listRes = await call(
        'GET',
        `/api/v1/tool-approvals?run_id=${approvalRunId}&status=pending`,
      );
      const parsed = z
        .object({ items: z.array(z.object({ id: z.string() })) })
        .parse(await listRes.json());
      if (parsed.items[0] !== undefined) {
        pendingApprovalId = parsed.items[0].id;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(pendingApprovalId).not.toBe('');

    await expectCase(
      'approve-tool-approval',
      400,
      await call('POST', `/api/v1/tool-approvals/${pendingApprovalId}/approve`, {}),
    );
    await expectCase(
      'approve-tool-approval',
      404,
      await call(
        'POST',
        `/api/v1/tool-approvals/${missingId}/approve`,
        {},
        { 'Idempotency-Key': 'approve-missing-1' },
      ),
    );
    await expectCase(
      'approve-tool-approval',
      200,
      await call(
        'POST',
        `/api/v1/tool-approvals/${pendingApprovalId}/approve`,
        { note: 'Approved in contract test' },
        { 'Idempotency-Key': 'approve-openapi-1' },
      ),
    );
    await expectCase(
      'approve-tool-approval',
      409,
      await call(
        'POST',
        `/api/v1/tool-approvals/${pendingApprovalId}/approve`,
        { note: 'Already decided' },
        { 'Idempotency-Key': 'approve-openapi-2' },
      ),
    );

    const rejectRunRes = await call('POST', `/api/v1/agent-threads/${approvalThreadId}/runs`, {
      content: '@builder create a note titled "Reject OpenAPI Note"',
    });
    const rejectRunId = z
      .object({ run: z.object({ id: z.string() }) })
      .parse(await rejectRunRes.json()).run.id;
    let rejectApprovalId = '';
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const listRes = await call(
        'GET',
        `/api/v1/tool-approvals?run_id=${rejectRunId}&status=pending`,
      );
      const parsed = z
        .object({ items: z.array(z.object({ id: z.string() })) })
        .parse(await listRes.json());
      if (parsed.items[0] !== undefined) {
        rejectApprovalId = parsed.items[0].id;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(rejectApprovalId).not.toBe('');
    await expectCase(
      'reject-tool-approval',
      400,
      await call('POST', `/api/v1/tool-approvals/${rejectApprovalId}/reject`, {}),
    );
    await expectCase(
      'reject-tool-approval',
      404,
      await call(
        'POST',
        `/api/v1/tool-approvals/${missingId}/reject`,
        {},
        { 'Idempotency-Key': 'reject-missing-1' },
      ),
    );
    await expectCase(
      'reject-tool-approval',
      200,
      await call(
        'POST',
        `/api/v1/tool-approvals/${rejectApprovalId}/reject`,
        { note: 'Declined in contract test' },
        { 'Idempotency-Key': 'reject-openapi-1' },
      ),
    );
    await expectCase(
      'reject-tool-approval',
      409,
      await call(
        'POST',
        `/api/v1/tool-approvals/${rejectApprovalId}/reject`,
        { note: 'Already rejected' },
        { 'Idempotency-Key': 'reject-openapi-2' },
      ),
    );
    await call('DELETE', `/api/v1/agent-threads/${approvalThreadId}`);
    await expectCase(
      'get-owner-llm-settings',
      200,
      await call('GET', '/api/v1/agent-settings/llm'),
    );
    await expectCase(
      'update-owner-llm-settings',
      200,
      await call('PUT', '/api/v1/agent-settings/llm', {
        provider: 'openai_compatible',
        base_url: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        api_key: 'sk-test-secret-key-9876',
      }),
    );
    await expectCase(
      'update-owner-llm-settings',
      422,
      await call('PUT', '/api/v1/agent-settings/llm', {
        provider: 'unknown',
        model: '',
      }),
    );

    // Agent HQ Orchestration & SSE operations (C3 TS Extension)
    await expectCase('list-agent-threads', 200, await call('GET', '/api/v1/agent-threads'));
    const createdThreadRes = await call('POST', '/api/v1/agent-threads', {
      title: 'OpenAPI contract thread',
    });
    const createdThreadId = z
      .object({ id: z.string() })
      .parse(await createdThreadRes.clone().json()).id;
    await expectCase('create-agent-thread', 201, createdThreadRes);
    await expectCase(
      'create-agent-thread',
      422,
      await call('POST', '/api/v1/agent-threads', { title: 'x'.repeat(200) }),
    );
    await expectCase(
      'get-agent-thread',
      200,
      await call('GET', `/api/v1/agent-threads/${createdThreadId}`),
    );
    await expectCase(
      'get-agent-thread',
      404,
      await call('GET', `/api/v1/agent-threads/${missingId}`),
    );

    const startedRunRes = await call('POST', `/api/v1/agent-threads/${createdThreadId}/runs`, {
      content: '@builder draft a quick verification summary',
    });
    const startedRunId = z
      .object({ run: z.object({ id: z.string() }) })
      .parse(await startedRunRes.clone().json()).run.id;
    await expectCase('start-agent-run', 201, startedRunRes);
    await expectCase(
      'start-agent-run',
      404,
      await call('POST', `/api/v1/agent-threads/${missingId}/runs`, {
        content: '@lead hello',
      }),
    );
    await expectCase(
      'start-agent-run',
      422,
      await call('POST', `/api/v1/agent-threads/${createdThreadId}/runs`, {
        content: '',
      }),
    );

    const runStreamRes = await call('GET', `/api/v1/agent-runs/${startedRunId}/events`, undefined, {
      Accept: 'text/event-stream',
    });
    await expectCase('stream-agent-run-events', 200, runStreamRes);
    await runStreamRes.body?.cancel();
    await expectCase(
      'stream-agent-run-events',
      404,
      await call('GET', `/api/v1/agent-runs/${missingId}/events`, undefined, {
        Accept: 'text/event-stream',
      }),
    );

    await expectCase('get-agent-run', 200, await call('GET', `/api/v1/agent-runs/${startedRunId}`));
    await expectCase('get-agent-run', 404, await call('GET', `/api/v1/agent-runs/${missingId}`));
    await expectCase(
      'cancel-agent-run',
      200,
      await call('POST', `/api/v1/agent-runs/${startedRunId}/cancel`),
    );
    await expectCase(
      'cancel-agent-run',
      404,
      await call('POST', `/api/v1/agent-runs/${missingId}/cancel`),
    );
    await expectCase(
      'delete-agent-thread',
      204,
      await call('DELETE', `/api/v1/agent-threads/${createdThreadId}`),
    );
    await expectCase(
      'delete-agent-thread',
      404,
      await call('DELETE', `/api/v1/agent-threads/${createdThreadId}`),
    );

    await expectCase('auth-me', 200, await call('GET', '/api/v1/auth/me'));
    await expectCase('auth-me', 401, await fetch(`${server.baseUrl}/api/v1/auth/me`));
    await expectCase(
      'issue-token',
      401,
      await call('POST', '/api/v1/auth/token', { username: 'demo', password: 'wrong' }),
    );
    await expectCase('health-check', 200, await fetch(`${server.baseUrl}/healthz`));
  });

  test('rate limits', async () => {
    await start({ cfg: createTestConfig({ rateLimitRps: 0.2, rateLimitBurst: 1 }) });
    await call('GET', '/api/v1/notes');
    await expectCase('list-notes', 429, await call('GET', '/api/v1/notes'));
  });

  test('disabled feature flags', async () => {
    await start({ cfg: createTestConfig({ featureFlags: { 'note-import': false } }) });
    await expectCase(
      'enqueue-note-import',
      404,
      await call('POST', '/api/v1/notes/imports', { items: [{ title: 'Disabled' }] }),
    );
    await expectCase(
      'get-note-import-job',
      404,
      await call('GET', `/api/v1/notes/imports/${missingId}`),
    );
  });

  test('server failures and timeouts', async () => {
    class BrokenNoteRepository extends MemoryNoteRepository {
      override async list(): Promise<never> {
        throw new Error('boom');
      }
      override async getById(): Promise<never> {
        return new Promise<never>(() => {});
      }
    }
    await start({
      cfg: createTestConfig({ requestTimeoutMs: 100 }),
      noteRepository: new BrokenNoteRepository(),
      noteExporter: {
        exportCsv: async () => {
          throw new ExportEngineUnavailableError();
        },
      },
      objectStorage: new UnconfiguredObjectStorage(),
    });
    await expectCase('list-notes', 500, await call('GET', '/api/v1/notes'));
    await expectCase('export-notes-csv', 502, await call('GET', '/api/v1/notes/export.csv'));
    await expectCase('get-note', 503, await call('GET', `/api/v1/notes/${missingId}`));
  });

  test('attachment storage failures return 502', async () => {
    await start({ objectStorage: new UnconfiguredObjectStorage() });
    const created = await call('POST', '/api/v1/notes', { title: 'Attachment 502' });
    const noteId = z.object({ id: z.string() }).parse(await created.json()).id;
    await expectCase(
      'presign-note-attachment',
      502,
      await call('POST', `/api/v1/notes/${noteId}/attachments/presign`, {
        filename: 'a.txt',
        content_type: 'text/plain',
        size_bytes: 5,
      }),
    );
  });
});
