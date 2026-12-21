import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { resolve as resolvePath } from 'node:path';

import { SignJWT } from 'jose';
import { Pool } from 'pg';
import { z } from 'zod';

import { C3_CORE_API_TAG } from '../src/platform/httpserver/api-surface';
import { decodeCursor } from '../src/platform/pagination/pagination';

// This script lives in apps/api/scripts; Go C3 is checked out next to the repository root.
const API_PROJECT_DIR = resolvePath(import.meta.dir, '..');
const GO_C3_DIR =
  process.env['PARITY_GO_C3_DIR'] ?? resolvePath(API_PROJECT_DIR, '..', '..', '..', 'C3');
const PG_ADMIN_URL =
  process.env['PARITY_PG_ADMIN_URL'] ?? 'postgres://postgres:postgres@localhost:55432/postgres';
const PG_BASE_URL =
  process.env['PARITY_PG_BASE_URL'] ?? 'postgres://postgres:postgres@localhost:55432';
const SHARED_JWT_SECRET = 'shared-parity-jwt-secret-32bytes!';
const SHARED_JWT_ISSUER = 'c3-api';

const healthSchema = z.object({ status: z.string() });
const problemStatusSchema = z.object({ status: z.number() });
const tokenResponseSchema = z.object({
  access_token: z.string(),
  token_type: z.string(),
  expires_in: z.number(),
});
const principalSchema = z.object({ user_id: z.string(), role: z.string() });
const openApiSchema = z.object({
  openapi: z.string(),
  paths: z.record(
    z.string(),
    z.record(
      z.string(),
      z.object({
        operationId: z.string(),
        tags: z.array(z.string()).default([]),
        security: z.array(z.unknown()).optional(),
      }),
    ),
  ),
  components: z.object({
    securitySchemes: z.record(z.string(), z.record(z.string(), z.string())),
  }),
});
const noteObjectSchema = z.record(z.string(), z.unknown());
const noteIdOnlySchema = z.object({ id: z.string() });
const notePatchResultSchema = z.object({ body: z.string(), version: z.number() });
const cursorPageSchema = z.object({
  items: z.array(z.object({ id: z.string() })),
  next_cursor: z.string().optional(),
  has_more: z.boolean(),
  limit: z.number(),
});

async function parseJson<T extends z.ZodType>(res: Response, schema: T): Promise<z.infer<T>> {
  const raw: unknown = await res.json();
  return schema.parse(raw);
}

interface ParityCheckResult {
  readonly id: number;
  readonly category: string;
  readonly name: string;
  readonly goResult: string;
  readonly nestResult: string;
  readonly passed: boolean;
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('failed to acquire ephemeral port')));
        return;
      }
      const { port } = addr;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

async function hitUntil429(url: string): Promise<Response> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'demo', password: 'wrong' }),
    });
    if (response.status === 429) return response;
  }
  throw new Error(`expected 429 from ${url}`);
}

async function waitForHealth(baseUrl: string, name: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/healthz`);
      if (res.status === 200) {
        return;
      }
    } catch {
      // Server still booting
    }
    await Bun.sleep(100);
  }
  throw new Error(`${name} did not become healthy at ${baseUrl}/healthz within ${timeoutMs}ms`);
}

function assertEqual<T>(actual: T, expected: T, label: string): void {
  if (actual !== expected) {
    throw new Error(
      `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

function assertTrue(condition: boolean, label: string): void {
  if (!condition) {
    throw new Error(`assertion failed: ${label}`);
  }
}

async function issueBobJwt(): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  return new SignJWT({ role: 'member' })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setJti(randomUUID())
    .setIssuer(SHARED_JWT_ISSUER)
    .setSubject('bob')
    .setIssuedAt(nowSec)
    .setNotBefore(nowSec)
    .setExpirationTime(nowSec + 3600)
    .sign(new TextEncoder().encode(SHARED_JWT_SECRET));
}

async function inspectDbSchema(dbUrl: string): Promise<{
  tables: string[];
  noteColumns: string[];
  idemColumns: string[];
  indexes: string[];
  deprecatedComments: number;
}> {
  const pool = new Pool({ connectionString: dbUrl });
  try {
    const tablesRes = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name NOT IN ('goose_db_version', '_prisma_migrations')
       ORDER BY table_name`,
    );
    const noteColsRes = await pool.query<{ col: string }>(
      `SELECT column_name || ':' || data_type AS col
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'notes'
       ORDER BY column_name`,
    );
    const idemColsRes = await pool.query<{ col: string }>(
      `SELECT column_name || ':' || data_type AS col
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'idempotency_keys'
       ORDER BY column_name`,
    );
    const idxRes = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
       WHERE schemaname = 'public'
         AND tablename IN ('notes', 'idempotency_keys')
       ORDER BY indexname`,
    );
    const depRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM pg_description d
       JOIN pg_class c ON c.oid = d.objoid
       WHERE d.description LIKE 'DEPRECATED(00005)%'`,
    );

    return {
      tables: tablesRes.rows.map((row) => row.table_name),
      noteColumns: noteColsRes.rows.map((row) => row.col),
      idemColumns: idemColsRes.rows.map((row) => row.col),
      indexes: idxRes.rows.map((row) => row.indexname),
      deprecatedComments: Number(depRes.rows[0]?.cnt ?? 0),
    };
  } finally {
    await pool.end();
  }
}

async function run(): Promise<void> {
  const suffix = randomUUID().slice(0, 8);
  const goDb = `c3_parity_go_${suffix}`;
  const nestDb = `c3_parity_nest_${suffix}`;
  const goDbUrl = `${PG_BASE_URL}/${goDb}?sslmode=disable`;
  const nestDbUrl = `${PG_BASE_URL}/${nestDb}?sslmode=disable`;

  const adminPool = new Pool({ connectionString: PG_ADMIN_URL });
  let goProc: ReturnType<typeof Bun.spawn> | null = null;
  let nestProc: ReturnType<typeof Bun.spawn> | null = null;
  let goBinPath: string | null = null;

  try {
    await adminPool.query(`CREATE DATABASE ${goDb}`);
    await adminPool.query(`CREATE DATABASE ${nestDb}`);

    // Build Go C3 binary into /tmp for clean, fast startup.
    goBinPath = `/tmp/c3-go-parity-${suffix}`;
    const buildGo = Bun.spawnSync(['go', 'build', '-o', goBinPath, './cmd/api'], {
      cwd: GO_C3_DIR,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (buildGo.exitCode !== 0) {
      throw new Error(`failed to build Go C3 binary: ${buildGo.stderr.toString()}`);
    }

    const goPort = await getFreePort();
    const nestPort = await getFreePort();
    const goBase = `http://127.0.0.1:${goPort}`;
    const nestBase = `http://127.0.0.1:${nestPort}`;

    const sharedEnv: Record<string, string> = {
      APP_ENV: 'development',
      BODY_LIMIT: '1M',
      CORS_ALLOW_ORIGINS: 'https://app.example.com',
      READ_TIMEOUT: '10s',
      WRITE_TIMEOUT: '30s',
      IDLE_TIMEOUT: '60s',
      REQUEST_TIMEOUT: '15s',
      SHUTDOWN_TIMEOUT: '5s',
      RATE_LIMIT_RPS: '50',
      RATE_LIMIT_BURST: '100',
      AUTH_RATE_LIMIT_RPS: '0.5',
      AUTH_RATE_LIMIT_BURST: '3',
      TRUST_PROXY_HEADERS: 'false',
      IDEMPOTENCY_TTL: '24h',
      AUTH_PROVIDER: 'local',
      JWT_SECRET: SHARED_JWT_SECRET,
      JWT_ISSUER: SHARED_JWT_ISSUER,
      JWT_TTL: '1h',
      AUTH_DEMO_ENABLED: 'true',
      AUTH_DEMO_USERNAME: 'demo',
      AUTH_DEMO_PASSWORD: 'demo1234',
      DB_AUTO_MIGRATE: 'true',
      DB_MAX_CONNS: '5',
      DB_MIN_CONNS: '0',
    };

    goProc = Bun.spawn([goBinPath], {
      cwd: GO_C3_DIR,
      env: {
        ...process.env,
        ...sharedEnv,
        ADDR: `127.0.0.1:${goPort}`,
        DATABASE_URL: goDbUrl,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });

    nestProc = Bun.spawn(['bun', 'src/main.ts'], {
      cwd: API_PROJECT_DIR,
      env: {
        ...process.env,
        ...sharedEnv,
        ADDR: `127.0.0.1:${nestPort}`,
        DATABASE_URL: nestDbUrl,
      },
      stdout: 'pipe',
      stderr: 'inherit',
    });

    await Promise.all([waitForHealth(goBase, 'Go C3'), waitForHealth(nestBase, 'NestJS C3')]);

    const results: ParityCheckResult[] = [];
    const record = async (
      category: string,
      name: string,
      fn: () => Promise<{ goResult: string; nestResult: string }>,
    ): Promise<void> => {
      const { goResult, nestResult } = await fn();
      results.push({
        id: results.length + 1,
        category,
        name,
        goResult,
        nestResult,
        passed: true,
      });
    };

    // 1. Health & Security Headers
    await record('System', 'GET /healthz + Security Headers + X-Request-Id', async () => {
      const [goRes, nestRes] = await Promise.all([
        fetch(`${goBase}/healthz`),
        fetch(`${nestBase}/healthz`),
      ]);
      assertEqual(goRes.status, 200, 'go health status');
      assertEqual(nestRes.status, 200, 'nest health status');
      const [goBody, nestBody] = await Promise.all([
        parseJson(goRes, healthSchema),
        parseJson(nestRes, healthSchema),
      ]);
      assertEqual(goBody.status, 'ok', 'go health body');
      assertEqual(nestBody.status, 'ok', 'nest health body');
      assertEqual(goRes.headers.get('x-content-type-options'), 'nosniff', 'go nosniff');
      assertEqual(nestRes.headers.get('x-content-type-options'), 'nosniff', 'nest nosniff');
      assertEqual(
        goRes.headers.get('referrer-policy'),
        'strict-origin-when-cross-origin',
        'go referrer',
      );
      assertEqual(
        nestRes.headers.get('referrer-policy'),
        'strict-origin-when-cross-origin',
        'nest referrer',
      );
      assertTrue(Boolean(goRes.headers.get('x-request-id')), 'go request id');
      assertTrue(Boolean(nestRes.headers.get('x-request-id')), 'nest request id');
      return { goResult: '200 ok + headers', nestResult: '200 ok + headers' };
    });

    // 2. Interactive OpenAPI UI at /docs (Go: Scalar, Nest: RapiDoc 1-click TRY + persist-auth)
    await record(
      'OpenAPI 3.1',
      'GET /docs serves interactive OpenAPI UI (no Swagger UI)',
      async () => {
        const [goRes, nestRes] = await Promise.all([
          fetch(`${goBase}/docs`),
          fetch(`${nestBase}/docs`),
        ]);
        assertEqual(goRes.status, 200, 'go docs');
        assertEqual(nestRes.status, 200, 'nest docs');
        const [goHtml, nestHtml] = [
          (await goRes.text()).toLowerCase(),
          (await nestRes.text()).toLowerCase(),
        ];
        assertTrue(goHtml.includes('scalar') && !goHtml.includes('swagger-ui'), 'go scalar html');
        assertTrue(
          nestHtml.includes('<rapi-doc') &&
            nestHtml.includes('persist-auth="true"') &&
            !nestHtml.includes('swagger-ui'),
          'nest rapidoc html',
        );
        return { goResult: '200 Scalar HTML', nestResult: '200 RapiDoc HTML (persist-auth)' };
      },
    );

    // 3. OpenAPI 3.1.0 JSON exact paths, operationIds, and bearerAuth scheme
    await record('OpenAPI 3.1', 'GET /openapi.json paths, operationIds & bearerAuth', async () => {
      const [goRes, nestRes] = await Promise.all([
        fetch(`${goBase}/openapi.json`),
        fetch(`${nestBase}/openapi.json`),
      ]);
      const [goSpec, nestSpec] = await Promise.all([
        parseJson(goRes, openApiSchema),
        parseJson(nestRes, openApiSchema),
      ]);
      assertEqual(goSpec.openapi, '3.1.0', 'go openapi version');
      assertEqual(nestSpec.openapi, '3.1.0', 'nest openapi version');

      // All of Go C3 is the Core API; C3 TS tags which of its operations belong to it.
      const operations = (
        spec: z.infer<typeof openApiSchema>,
        isCore: (tags: readonly string[]) => boolean,
      ): string[] =>
        Object.entries(spec.paths)
          .flatMap(([path, methods]) =>
            Object.entries(methods)
              .filter(([, operation]) => isCore(operation.tags))
              .map(([method, operation]) => `${method} ${path} ${operation.operationId}`),
          )
          .toSorted();
      const goOps = operations(goSpec, () => true);
      const nestOps = operations(nestSpec, (tags) => tags.includes(C3_CORE_API_TAG));
      assertEqual(JSON.stringify(nestOps), JSON.stringify(goOps), 'core operations exact match');

      assertEqual(
        goSpec.components.securitySchemes['bearerAuth']?.['scheme'],
        'bearer',
        'go bearer',
      );
      assertEqual(
        nestSpec.components.securitySchemes['bearerAuth']?.['scheme'],
        'bearer',
        'nest bearer',
      );
      assertTrue(
        Boolean(goSpec.paths['/api/v1/notes']?.['get']?.security?.length),
        'go notes security',
      );
      assertTrue(
        Boolean(nestSpec.paths['/api/v1/notes']?.['get']?.security?.length),
        'nest notes security',
      );
      return {
        goResult: `3.1.0 (${goOps.length} ops)`,
        nestResult: `3.1.0 (${nestOps.length} core ops)`,
      };
    });

    // 4. OpenAPI 3.1.0 YAML
    await record('OpenAPI 3.1', 'GET /openapi.yaml serves OpenAPI 3.1.0 YAML', async () => {
      const [goRes, nestRes] = await Promise.all([
        fetch(`${goBase}/openapi.yaml`),
        fetch(`${nestBase}/openapi.yaml`),
      ]);
      assertEqual(goRes.status, 200, 'go yaml');
      assertEqual(nestRes.status, 200, 'nest yaml');
      assertTrue((await goRes.text()).includes('openapi: 3.1.0'), 'go yaml content');
      assertTrue((await nestRes.text()).includes('openapi: 3.1.0'), 'nest yaml content');
      return { goResult: '200 YAML 3.1.0', nestResult: '200 YAML 3.1.0' };
    });

    // 5. CORS preflight
    await record(
      'HTTP / CORS',
      'OPTIONS preflight returns 204 + allow-origin/credentials',
      async () => {
        const opts = { method: 'OPTIONS', headers: { Origin: 'https://app.example.com' } };
        const [goRes, nestRes] = await Promise.all([
          fetch(`${goBase}/healthz`, opts),
          fetch(`${nestBase}/healthz`, opts),
        ]);
        assertEqual(goRes.status, 204, 'go cors');
        assertEqual(nestRes.status, 204, 'nest cors');
        assertEqual(
          goRes.headers.get('access-control-allow-origin'),
          'https://app.example.com',
          'go origin',
        );
        assertEqual(
          nestRes.headers.get('access-control-allow-origin'),
          'https://app.example.com',
          'nest origin',
        );
        return { goResult: '204 + ACAO match', nestResult: '204 + ACAO match' };
      },
    );

    // 6. RFC 9457 unmatched 404
    await record('RFC 9457', 'GET /nonexistent -> 404 application/problem+json', async () => {
      const [goRes, nestRes] = await Promise.all([
        fetch(`${goBase}/nonexistent`),
        fetch(`${nestBase}/nonexistent`),
      ]);
      assertEqual(goRes.status, 404, 'go 404');
      assertEqual(nestRes.status, 404, 'nest 404');
      assertTrue(
        (goRes.headers.get('content-type') ?? '').includes('application/problem+json'),
        'go problem ct',
      );
      assertTrue(
        (nestRes.headers.get('content-type') ?? '').includes('application/problem+json'),
        'nest problem ct',
      );
      const [goBody, nestBody] = await Promise.all([
        parseJson(goRes, problemStatusSchema),
        parseJson(nestRes, problemStatusSchema),
      ]);
      assertEqual(goBody.status, 404, 'go problem status');
      assertEqual(nestBody.status, 404, 'nest problem status');
      return { goResult: '404 problem+json', nestResult: '404 problem+json' };
    });

    // 7. Unauthenticated 401 + WWW-Authenticate
    await record(
      'RFC 6750 Auth',
      'GET /api/v1/auth/me without token -> 401 + WWW-Authenticate',
      async () => {
        const [goRes, nestRes] = await Promise.all([
          fetch(`${goBase}/api/v1/auth/me`),
          fetch(`${nestBase}/api/v1/auth/me`),
        ]);
        assertEqual(goRes.status, 401, 'go 401');
        assertEqual(nestRes.status, 401, 'nest 401');
        assertTrue((goRes.headers.get('www-authenticate') ?? '').includes('Bearer'), 'go www-auth');
        assertTrue(
          (nestRes.headers.get('www-authenticate') ?? '').includes('Bearer'),
          'nest www-auth',
        );
        assertTrue(
          (goRes.headers.get('content-type') ?? '').includes('application/problem+json'),
          'go 401 ct',
        );
        assertTrue(
          (nestRes.headers.get('content-type') ?? '').includes('application/problem+json'),
          'nest 401 ct',
        );
        return { goResult: '401 + Bearer realm', nestResult: '401 + Bearer realm' };
      },
    );

    // 8. Invalid credentials -> 401
    await record(
      'RFC 7519 Auth',
      'POST /api/v1/auth/token wrong password -> 401 problem+json',
      async () => {
        const init = {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'demo', password: 'wrong' }),
        };
        const [goRes, nestRes] = await Promise.all([
          fetch(`${goBase}/api/v1/auth/token`, init),
          fetch(`${nestBase}/api/v1/auth/token`, init),
        ]);
        assertEqual(goRes.status, 401, 'go bad login');
        assertEqual(nestRes.status, 401, 'nest bad login');
        return { goResult: '401 problem+json', nestResult: '401 problem+json' };
      },
    );

    // 9. Valid credentials -> 200 + Cache-Control: no-store + Pragma: no-cache
    let goToken = '';
    let nestToken = '';
    await record(
      'RFC 7519 Auth',
      'POST /api/v1/auth/token valid -> 200 Bearer JWT + no-store',
      async () => {
        const init = {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'demo', password: 'demo1234' }),
        };
        const [goRes, nestRes] = await Promise.all([
          fetch(`${goBase}/api/v1/auth/token`, init),
          fetch(`${nestBase}/api/v1/auth/token`, init),
        ]);
        assertEqual(goRes.status, 200, 'go login');
        assertEqual(nestRes.status, 200, 'nest login');
        assertEqual(goRes.headers.get('cache-control'), 'no-store', 'go cache-control');
        assertEqual(nestRes.headers.get('cache-control'), 'no-store', 'nest cache-control');
        assertEqual(goRes.headers.get('pragma'), 'no-cache', 'go pragma');
        assertEqual(nestRes.headers.get('pragma'), 'no-cache', 'nest pragma');
        const [goBody, nestBody] = await Promise.all([
          parseJson(goRes, tokenResponseSchema),
          parseJson(nestRes, tokenResponseSchema),
        ]);
        assertEqual(goBody.token_type, 'Bearer', 'go token_type');
        assertEqual(nestBody.token_type, 'Bearer', 'nest token_type');
        assertEqual(goBody.expires_in, 3600, 'go expires_in');
        assertEqual(nestBody.expires_in, 3600, 'nest expires_in');
        goToken = goBody.access_token;
        nestToken = nestBody.access_token;
        return { goResult: '200 Bearer (3600s)', nestResult: '200 Bearer (3600s)' };
      },
    );

    // 10. Cross-server JWT Interoperability!
    await record(
      'JWT Interop',
      'Go-issued JWT accepted by NestJS & NestJS-issued JWT accepted by Go',
      async () => {
        const [goAcceptsNestRes, nestAcceptsGoRes] = await Promise.all([
          fetch(`${goBase}/api/v1/auth/me`, { headers: { Authorization: `Bearer ${nestToken}` } }),
          fetch(`${nestBase}/api/v1/auth/me`, { headers: { Authorization: `Bearer ${goToken}` } }),
        ]);
        assertEqual(goAcceptsNestRes.status, 200, 'go accepts nest jwt');
        assertEqual(nestAcceptsGoRes.status, 200, 'nest accepts go jwt');
        const [goPrincipal, nestPrincipal] = await Promise.all([
          parseJson(goAcceptsNestRes, principalSchema),
          parseJson(nestAcceptsGoRes, principalSchema),
        ]);
        assertEqual(nestPrincipal.user_id, goPrincipal.user_id, 'principal user_id exact match');
        assertEqual(nestPrincipal.role, goPrincipal.role, 'principal role exact match');
        return {
          goResult: `200 user_id=${goPrincipal.user_id} role=${goPrincipal.role}`,
          nestResult: `200 user_id=${nestPrincipal.user_id} role=${nestPrincipal.role}`,
        };
      },
    );

    const goAuth = `Bearer ${goToken}`;
    const nestAuth = `Bearer ${nestToken}`;
    const bobAuth = `Bearer ${await issueBobJwt()}`;

    // 11. Validation error -> 422
    await record('RFC 9457', 'POST /api/v1/notes empty title -> 422 problem+json', async () => {
      const [goRes, nestRes] = await Promise.all([
        fetch(`${goBase}/api/v1/notes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: goAuth },
          body: JSON.stringify({ title: '' }),
        }),
        fetch(`${nestBase}/api/v1/notes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: nestAuth },
          body: JSON.stringify({ title: '' }),
        }),
      ]);
      assertEqual(goRes.status, 422, 'go 422');
      assertEqual(nestRes.status, 422, 'nest 422');
      assertTrue(
        (goRes.headers.get('content-type') ?? '').includes('application/problem+json'),
        'go ct',
      );
      assertTrue(
        (nestRes.headers.get('content-type') ?? '').includes('application/problem+json'),
        'nest ct',
      );
      return { goResult: '422 problem+json', nestResult: '422 problem+json' };
    });

    // 11b. Huma v2 strict validation parity: unknown fields (422), text/plain (415), empty JSON body (400),
    //      and auth precedence (401 before 415/400).
    await record(
      'Huma / RFC 9457',
      'Unknown JSON field -> 422, text/plain -> 415, empty JSON body -> 400 (auth 401 first)',
      async () => {
        const [goUnknown, nestUnknown] = await Promise.all([
          fetch(`${goBase}/api/v1/notes`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: goAuth },
            body: JSON.stringify({ title: 'demo', boddy: 'unexpected' }),
          }),
          fetch(`${nestBase}/api/v1/notes`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: nestAuth },
            body: JSON.stringify({ title: 'demo', boddy: 'unexpected' }),
          }),
        ]);
        assertEqual(goUnknown.status, 422, 'go unknown field 422');
        assertEqual(nestUnknown.status, 422, 'nest unknown field 422');

        const [goPlain, nestPlain] = await Promise.all([
          fetch(`${goBase}/api/v1/notes`, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain', Authorization: goAuth },
            body: JSON.stringify({ title: 'demo' }),
          }),
          fetch(`${nestBase}/api/v1/notes`, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain', Authorization: nestAuth },
            body: JSON.stringify({ title: 'demo' }),
          }),
        ]);
        assertEqual(goPlain.status, 415, 'go text/plain 415');
        assertEqual(nestPlain.status, 415, 'nest text/plain 415');

        const [goEmpty, nestEmpty] = await Promise.all([
          fetch(`${goBase}/api/v1/notes`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: goAuth },
            body: '',
          }),
          fetch(`${nestBase}/api/v1/notes`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: nestAuth },
            body: '',
          }),
        ]);
        assertEqual(goEmpty.status, 400, 'go empty body 400');
        assertEqual(nestEmpty.status, 400, 'nest empty body 400');

        const [goUnauthPlain, nestUnauthPlain] = await Promise.all([
          fetch(`${goBase}/api/v1/notes`, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain' },
            body: JSON.stringify({ title: 'demo' }),
          }),
          fetch(`${nestBase}/api/v1/notes`, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain' },
            body: JSON.stringify({ title: 'demo' }),
          }),
        ]);
        assertEqual(goUnauthPlain.status, 401, 'go unauth text/plain 401');
        assertEqual(nestUnauthPlain.status, 401, 'nest unauth text/plain 401');

        return {
          goResult: '422 / 415 / 400 / 401',
          nestResult: '422 / 415 / 400 / 401',
        };
      },
    );

    // 12. Create Note + Idempotency-Key -> 201 + ETag + Location + exact schema keys
    let goNoteId = '';
    let nestNoteId = '';
    const idemKey = `parity-key-${randomUUID()}`;
    await record(
      'Idempotency',
      'POST /api/v1/notes + Idempotency-Key -> 201 + ETag:"1" + Location',
      async () => {
        const payload = JSON.stringify({ title: 'Parity Note', body: 'Original body' });
        const [goRes, nestRes] = await Promise.all([
          fetch(`${goBase}/api/v1/notes`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: goAuth,
              'Idempotency-Key': idemKey,
            },
            body: payload,
          }),
          fetch(`${nestBase}/api/v1/notes`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: nestAuth,
              'Idempotency-Key': idemKey,
            },
            body: payload,
          }),
        ]);
        assertEqual(goRes.status, 201, 'go 201');
        assertEqual(nestRes.status, 201, 'nest 201');
        const [goBody, nestBody] = await Promise.all([
          parseJson(goRes, noteObjectSchema),
          parseJson(nestRes, noteObjectSchema),
        ]);
        const goKeys = Object.keys(goBody)
          .filter((key) => key !== '$schema')
          .toSorted();
        const nestKeys = Object.keys(nestBody).toSorted();
        assertEqual(JSON.stringify(nestKeys), JSON.stringify(goKeys), 'note JSON keys exact match');
        goNoteId = String(goBody['id']);
        nestNoteId = String(nestBody['id']);
        assertEqual(goRes.headers.get('etag'), '"1"', 'go etag');
        assertEqual(nestRes.headers.get('etag'), '"1"', 'nest etag');
        assertEqual(goRes.headers.get('location'), `/api/v1/notes/${goNoteId}`, 'go location');
        assertEqual(
          nestRes.headers.get('location'),
          `/api/v1/notes/${nestNoteId}`,
          'nest location',
        );
        return { goResult: '201 ETag:"1" + Location', nestResult: '201 ETag:"1" + Location' };
      },
    );

    // 13. RFC 9651 Quoted Idempotency-Key Replay
    await record(
      'Idempotency',
      'Replay with RFC 9651 quoted "key" -> 201 + Idempotency-Replayed:true + ETag/Location',
      async () => {
        const payload = JSON.stringify({ title: 'Parity Note', body: 'Original body' });
        const [goRes, nestRes] = await Promise.all([
          fetch(`${goBase}/api/v1/notes`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: goAuth,
              'Idempotency-Key': `"${idemKey}"`,
            },
            body: payload,
          }),
          fetch(`${nestBase}/api/v1/notes`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: nestAuth,
              'Idempotency-Key': `"${idemKey}"`,
            },
            body: payload,
          }),
        ]);
        assertEqual(goRes.status, 201, 'go replay');
        assertEqual(nestRes.status, 201, 'nest replay');
        assertEqual(goRes.headers.get('idempotency-replayed'), 'true', 'go replayed');
        assertEqual(nestRes.headers.get('idempotency-replayed'), 'true', 'nest replayed');
        assertEqual(goRes.headers.get('etag'), '"1"', 'go replayed etag');
        assertEqual(nestRes.headers.get('etag'), '"1"', 'nest replayed etag');
        assertEqual(
          goRes.headers.get('location'),
          `/api/v1/notes/${goNoteId}`,
          'go replayed location',
        );
        assertEqual(
          nestRes.headers.get('location'),
          `/api/v1/notes/${nestNoteId}`,
          'nest replayed location',
        );
        const [goBody, nestBody] = await Promise.all([
          parseJson(goRes, noteIdOnlySchema),
          parseJson(nestRes, noteIdOnlySchema),
        ]);
        assertEqual(goBody.id, goNoteId, 'go same id');
        assertEqual(nestBody.id, nestNoteId, 'nest same id');
        return { goResult: '201 replayed same ID', nestResult: '201 replayed same ID' };
      },
    );

    // 14. Idempotency-Key payload mismatch -> 422
    await record(
      'Idempotency',
      'Same Idempotency-Key + different payload -> 422 problem+json',
      async () => {
        const payload = JSON.stringify({ title: 'Different Payload', body: 'Mismatch' });
        const [goRes, nestRes] = await Promise.all([
          fetch(`${goBase}/api/v1/notes`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: goAuth,
              'Idempotency-Key': idemKey,
            },
            body: payload,
          }),
          fetch(`${nestBase}/api/v1/notes`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: nestAuth,
              'Idempotency-Key': idemKey,
            },
            body: payload,
          }),
        ]);
        assertEqual(goRes.status, 422, 'go mismatch');
        assertEqual(nestRes.status, 422, 'nest mismatch');
        return { goResult: '422 problem+json', nestResult: '422 problem+json' };
      },
    );

    // 15. BOLA/IDOR Isolation
    await record('Security BOLA', 'Bob reading demo note -> 404 (owner isolation)', async () => {
      const [goRes, nestRes] = await Promise.all([
        fetch(`${goBase}/api/v1/notes/${goNoteId}`, { headers: { Authorization: bobAuth } }),
        fetch(`${nestBase}/api/v1/notes/${nestNoteId}`, { headers: { Authorization: bobAuth } }),
      ]);
      assertEqual(goRes.status, 404, 'go bola');
      assertEqual(nestRes.status, 404, 'nest bola');
      return { goResult: '404 Not Found', nestResult: '404 Not Found' };
    });

    // 16. Invalid UUID path param -> 422
    await record('Validation', 'GET /api/v1/notes/not-a-uuid -> 422 problem+json', async () => {
      const [goRes, nestRes] = await Promise.all([
        fetch(`${goBase}/api/v1/notes/not-a-uuid`, { headers: { Authorization: goAuth } }),
        fetch(`${nestBase}/api/v1/notes/not-a-uuid`, { headers: { Authorization: nestAuth } }),
      ]);
      assertEqual(goRes.status, 422, 'go invalid uuid');
      assertEqual(nestRes.status, 422, 'nest invalid uuid');
      return { goResult: '422 problem+json', nestResult: '422 problem+json' };
    });

    // 17. Partial PATCH with If-Match: "1" -> 200, ETag: "2", body preserved
    await record(
      'RFC 9110 ETag',
      'Partial PATCH If-Match:"1" -> 200 ETag:"2" (body preserved)',
      async () => {
        const payload = JSON.stringify({ title: 'Parity Note v2' });
        const [goRes, nestRes] = await Promise.all([
          fetch(`${goBase}/api/v1/notes/${goNoteId}`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              Authorization: goAuth,
              'If-Match': '"1"',
            },
            body: payload,
          }),
          fetch(`${nestBase}/api/v1/notes/${nestNoteId}`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              Authorization: nestAuth,
              'If-Match': '"1"',
            },
            body: payload,
          }),
        ]);
        assertEqual(goRes.status, 200, 'go patch');
        assertEqual(nestRes.status, 200, 'nest patch');
        assertEqual(goRes.headers.get('etag'), '"2"', 'go etag 2');
        assertEqual(nestRes.headers.get('etag'), '"2"', 'nest etag 2');
        const [goBody, nestBody] = await Promise.all([
          parseJson(goRes, notePatchResultSchema),
          parseJson(nestRes, notePatchResultSchema),
        ]);
        assertEqual(goBody.body, 'Original body', 'go preserved body');
        assertEqual(nestBody.body, 'Original body', 'nest preserved body');
        return { goResult: '200 v2 body intact', nestResult: '200 v2 body intact' };
      },
    );

    // 18. Comma-separated If-Match list ("1", "2") -> 200 ETag:"3"
    await record('RFC 9110 ETag', 'PATCH If-Match:"1", "2" -> 200 ETag:"3"', async () => {
      const payload = JSON.stringify({ body: 'Updated body only' });
      const [goRes, nestRes] = await Promise.all([
        fetch(`${goBase}/api/v1/notes/${goNoteId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: goAuth,
            'If-Match': '"1", "2"',
          },
          body: payload,
        }),
        fetch(`${nestBase}/api/v1/notes/${nestNoteId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: nestAuth,
            'If-Match': '"1", "2"',
          },
          body: payload,
        }),
      ]);
      assertEqual(goRes.status, 200, 'go list patch');
      assertEqual(nestRes.status, 200, 'nest list patch');
      assertEqual(goRes.headers.get('etag'), '"3"', 'go etag 3');
      assertEqual(nestRes.headers.get('etag'), '"3"', 'nest etag 3');
      return { goResult: '200 ETag:"3"', nestResult: '200 ETag:"3"' };
    });

    // 19. Wildcard If-Match: * -> 200 ETag:"4"
    await record('RFC 9110 ETag', 'PATCH If-Match:* -> 200 ETag:"4"', async () => {
      const payload = JSON.stringify({ title: 'Wildcard v4' });
      const [goRes, nestRes] = await Promise.all([
        fetch(`${goBase}/api/v1/notes/${goNoteId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: goAuth, 'If-Match': '*' },
          body: payload,
        }),
        fetch(`${nestBase}/api/v1/notes/${nestNoteId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: nestAuth, 'If-Match': '*' },
          body: payload,
        }),
      ]);
      assertEqual(goRes.status, 200, 'go wildcard');
      assertEqual(nestRes.status, 200, 'nest wildcard');
      assertEqual(goRes.headers.get('etag'), '"4"', 'go etag 4');
      assertEqual(nestRes.headers.get('etag'), '"4"', 'nest etag 4');
      return { goResult: '200 ETag:"4"', nestResult: '200 ETag:"4"' };
    });

    // 20. Stale & Weak If-Match -> 412 Precondition Failed
    await record(
      'RFC 9110 ETag',
      'Stale If-Match:"1" & Weak W/"4" -> 412 Precondition Failed',
      async () => {
        for (const hdr of ['"1"', 'W/"4"']) {
          const [goRes, nestRes] = await Promise.all([
            fetch(`${goBase}/api/v1/notes/${goNoteId}`, {
              method: 'PATCH',
              headers: {
                'Content-Type': 'application/json',
                Authorization: goAuth,
                'If-Match': hdr,
              },
              body: JSON.stringify({ title: 'Reject' }),
            }),
            fetch(`${nestBase}/api/v1/notes/${nestNoteId}`, {
              method: 'PATCH',
              headers: {
                'Content-Type': 'application/json',
                Authorization: nestAuth,
                'If-Match': hdr,
              },
              body: JSON.stringify({ title: 'Reject' }),
            }),
          ]);
          assertEqual(goRes.status, 412, `go 412 for ${hdr}`);
          assertEqual(nestRes.status, 412, `nest 412 for ${hdr}`);
        }
        return { goResult: '412 (stale & weak)', nestResult: '412 (stale & weak)' };
      },
    );

    // 21. Missing precondition -> 428 Precondition Required (RFC 6585)
    await record(
      'RFC 6585',
      'PATCH without If-Match or version -> 428 Precondition Required',
      async () => {
        const payload = JSON.stringify({ title: 'No Precond' });
        const [goRes, nestRes] = await Promise.all([
          fetch(`${goBase}/api/v1/notes/${goNoteId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: goAuth },
            body: payload,
          }),
          fetch(`${nestBase}/api/v1/notes/${nestNoteId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: nestAuth },
            body: payload,
          }),
        ]);
        assertEqual(goRes.status, 428, 'go 428');
        assertEqual(nestRes.status, 428, 'nest 428');
        return { goResult: '428 Precondition Required', nestResult: '428 Precondition Required' };
      },
    );

    // 22. Conflicting If-Match + body version -> 400
    await record(
      'RFC 9110 ETag',
      'PATCH mismatched If-Match:"4" + body version:1 -> 400 Bad Request',
      async () => {
        const payload = JSON.stringify({ title: 'Conflict', version: 1 });
        const [goRes, nestRes] = await Promise.all([
          fetch(`${goBase}/api/v1/notes/${goNoteId}`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              Authorization: goAuth,
              'If-Match': '"4"',
            },
            body: payload,
          }),
          fetch(`${nestBase}/api/v1/notes/${nestNoteId}`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              Authorization: nestAuth,
              'If-Match': '"4"',
            },
            body: payload,
          }),
        ]);
        assertEqual(goRes.status, 400, 'go 400');
        assertEqual(nestRes.status, 400, 'nest 400');
        return { goResult: '400 Bad Request', nestResult: '400 Bad Request' };
      },
    );

    // 23. Stale fallback body version -> 409 Conflict
    await record('Concurrency', 'PATCH stale fallback body version:1 -> 409 Conflict', async () => {
      const payload = JSON.stringify({ title: 'Stale Body', version: 1 });
      const [goRes, nestRes] = await Promise.all([
        fetch(`${goBase}/api/v1/notes/${goNoteId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: goAuth },
          body: payload,
        }),
        fetch(`${nestBase}/api/v1/notes/${nestNoteId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: nestAuth },
          body: payload,
        }),
      ]);
      assertEqual(goRes.status, 409, 'go 409');
      assertEqual(nestRes.status, 409, 'nest 409');
      return { goResult: '409 Conflict', nestResult: '409 Conflict' };
    });

    // 24. Empty PATCH body -> 422
    await record('Validation', 'PATCH empty body {} with If-Match:"4" -> 422', async () => {
      const [goRes, nestRes] = await Promise.all([
        fetch(`${goBase}/api/v1/notes/${goNoteId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: goAuth, 'If-Match': '"4"' },
          body: '{}',
        }),
        fetch(`${nestBase}/api/v1/notes/${nestNoteId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: nestAuth,
            'If-Match': '"4"',
          },
          body: '{}',
        }),
      ]);
      assertEqual(goRes.status, 422, 'go empty patch');
      assertEqual(nestRes.status, 422, 'nest empty patch');
      return { goResult: '422 problem+json', nestResult: '422 problem+json' };
    });

    // 25. Keyset Cursor Pagination + RFC 8288 Link header + Go-cursor wire compatibility
    await record(
      'AIP-158 + RFC 8288',
      'Cursor pagination (limit=2), Link rel="next", cross-compatible cursor & invalid cursor 400',
      async () => {
        for (const title of ['PageNote 2', 'PageNote 3']) {
          await Promise.all([
            fetch(`${goBase}/api/v1/notes`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: goAuth },
              body: JSON.stringify({ title }),
            }),
            fetch(`${nestBase}/api/v1/notes`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: nestAuth },
              body: JSON.stringify({ title }),
            }),
          ]);
          await Bun.sleep(10);
        }

        const [goPage1Res, nestPage1Res] = await Promise.all([
          fetch(`${goBase}/api/v1/notes?limit=2`, { headers: { Authorization: goAuth } }),
          fetch(`${nestBase}/api/v1/notes?limit=2`, { headers: { Authorization: nestAuth } }),
        ]);
        const [goPage1, nestPage1] = await Promise.all([
          parseJson(goPage1Res, cursorPageSchema),
          parseJson(nestPage1Res, cursorPageSchema),
        ]);
        assertEqual(goPage1.items.length, 2, 'go p1 len');
        assertEqual(nestPage1.items.length, 2, 'nest p1 len');
        assertEqual(goPage1.has_more, true, 'go has_more');
        assertEqual(nestPage1.has_more, true, 'nest has_more');
        assertTrue((goPage1Res.headers.get('link') ?? '').includes('rel="next"'), 'go Link header');
        assertTrue(
          (nestPage1Res.headers.get('link') ?? '').includes('rel="next"'),
          'nest Link header',
        );

        // Prove Go-generated cursor decodes cleanly in NestJS decoder!
        const decodedGoCursor = decodeCursor(goPage1.next_cursor ?? '');
        assertEqual(decodedGoCursor.id, goPage1.items[1]?.id, 'Go cursor decoded by NestJS');

        const [goPage2Res, nestPage2Res] = await Promise.all([
          fetch(`${goBase}/api/v1/notes?limit=2&cursor=${goPage1.next_cursor ?? ''}`, {
            headers: { Authorization: goAuth },
          }),
          fetch(`${nestBase}/api/v1/notes?limit=2&cursor=${nestPage1.next_cursor ?? ''}`, {
            headers: { Authorization: nestAuth },
          }),
        ]);
        const [goPage2, nestPage2] = await Promise.all([
          parseJson(goPage2Res, cursorPageSchema),
          parseJson(nestPage2Res, cursorPageSchema),
        ]);
        assertEqual(goPage2.items.length, 1, 'go p2 len');
        assertEqual(nestPage2.items.length, 1, 'nest p2 len');
        assertEqual(goPage2.has_more, false, 'go p2 has_more');
        assertEqual(nestPage2.has_more, false, 'nest p2 has_more');
        assertEqual('next_cursor' in goPage2, false, 'go omits next_cursor');
        assertEqual('next_cursor' in nestPage2, false, 'nest omits next_cursor');

        const [goBadCursorRes, nestBadCursorRes] = await Promise.all([
          fetch(`${goBase}/api/v1/notes?cursor=!!!bad!!!`, { headers: { Authorization: goAuth } }),
          fetch(`${nestBase}/api/v1/notes?cursor=!!!bad!!!`, {
            headers: { Authorization: nestAuth },
          }),
        ]);
        assertEqual(goBadCursorRes.status, 400, 'go bad cursor 400');
        assertEqual(nestBadCursorRes.status, 400, 'nest bad cursor 400');

        // Cross-server microsecond cursor interop with limit=1 (same millisecond, distinct microseconds):
        // Seed identical microsecond rows on both DBs, feed Go's cursor directly into NestJS & vice versa!
        const microSql = `INSERT INTO notes (id, owner_id, title, body, version, created_at, updated_at)
          VALUES
            ('11111111-1111-4111-8111-111111111111'::uuid, 'bob', 'Micro A', '', 1, '2026-12-17T10:00:00.123456Z'::timestamptz, '2026-12-17T10:00:00.123456Z'::timestamptz),
            ('22222222-2222-4222-8222-222222222222'::uuid, 'bob', 'Micro B', '', 1, '2026-12-17T10:00:00.123789Z'::timestamptz, '2026-12-17T10:00:00.123789Z'::timestamptz)`;
        const goPg = new Pool({ connectionString: goDbUrl });
        const nestPg = new Pool({ connectionString: nestDbUrl });
        try {
          await Promise.all([goPg.query(microSql), nestPg.query(microSql)]);
          const [goMicro1Res, nestMicro1Res] = await Promise.all([
            fetch(`${goBase}/api/v1/notes?limit=1`, { headers: { Authorization: bobAuth } }),
            fetch(`${nestBase}/api/v1/notes?limit=1`, { headers: { Authorization: bobAuth } }),
          ]);
          const [goMicro1, nestMicro1] = await Promise.all([
            parseJson(goMicro1Res, cursorPageSchema),
            parseJson(nestMicro1Res, cursorPageSchema),
          ]);
          assertEqual(goMicro1.items[0]?.id, '11111111-1111-4111-8111-111111111111', 'go micro p1');
          assertEqual(
            nestMicro1.items[0]?.id,
            '11111111-1111-4111-8111-111111111111',
            'nest micro p1',
          );

          const [goWithNestCursorRes, nestWithGoCursorRes] = await Promise.all([
            fetch(`${goBase}/api/v1/notes?limit=1&cursor=${nestMicro1.next_cursor ?? ''}`, {
              headers: { Authorization: bobAuth },
            }),
            fetch(`${nestBase}/api/v1/notes?limit=1&cursor=${goMicro1.next_cursor ?? ''}`, {
              headers: { Authorization: bobAuth },
            }),
          ]);
          const [goMicro2, nestMicro2] = await Promise.all([
            parseJson(goWithNestCursorRes, cursorPageSchema),
            parseJson(nestWithGoCursorRes, cursorPageSchema),
          ]);
          assertEqual(
            goMicro2.items[0]?.id,
            '22222222-2222-4222-8222-222222222222',
            'go micro p2 via nest cursor',
          );
          assertEqual(
            nestMicro2.items[0]?.id,
            '22222222-2222-4222-8222-222222222222',
            'nest micro p2 via go cursor',
          );
          assertEqual(goMicro2.has_more, false, 'go micro end');
          assertEqual(nestMicro2.has_more, false, 'nest micro end');
        } finally {
          await Promise.all([goPg.end(), nestPg.end()]);
        }

        return {
          goResult: '2+1 & micro limit=1 interop',
          nestResult: '2+1 & micro limit=1 interop',
        };
      },
    );

    // 26. Delete -> 204 & subsequent GET -> 404
    await record('CRUD', 'DELETE /api/v1/notes/{id} -> 204, then GET -> 404', async () => {
      const [goDeleteRes, nestDeleteRes] = await Promise.all([
        fetch(`${goBase}/api/v1/notes/${goNoteId}`, {
          method: 'DELETE',
          headers: { Authorization: goAuth },
        }),
        fetch(`${nestBase}/api/v1/notes/${nestNoteId}`, {
          method: 'DELETE',
          headers: { Authorization: nestAuth },
        }),
      ]);
      assertEqual(goDeleteRes.status, 204, 'go delete');
      assertEqual(nestDeleteRes.status, 204, 'nest delete');

      const [goAfterDeleteRes, nestAfterDeleteRes] = await Promise.all([
        fetch(`${goBase}/api/v1/notes/${goNoteId}`, { headers: { Authorization: goAuth } }),
        fetch(`${nestBase}/api/v1/notes/${nestNoteId}`, { headers: { Authorization: nestAuth } }),
      ]);
      assertEqual(goAfterDeleteRes.status, 404, 'go after delete');
      assertEqual(nestAfterDeleteRes.status, 404, 'nest after delete');
      return { goResult: '204 -> 404', nestResult: '204 -> 404' };
    });

    // 27. Auth Rate Limiting -> 429 + Retry-After (RFC 6585 §4 + RFC 9110 §10.2.3)
    await record(
      'RFC 6585 RateLimit',
      'Auth burst exceeded -> 429 + Retry-After + X-RateLimit-Limit',
      async () => {
        const [go429Res, nest429Res] = await Promise.all([
          hitUntil429(`${goBase}/api/v1/auth/token`),
          hitUntil429(`${nestBase}/api/v1/auth/token`),
        ]);
        assertEqual(go429Res.status, 429, 'go 429');
        assertEqual(nest429Res.status, 429, 'nest 429');
        assertTrue(Boolean(go429Res.headers.get('retry-after')), 'go retry-after');
        assertTrue(Boolean(nest429Res.headers.get('retry-after')), 'nest retry-after');
        assertEqual(go429Res.headers.get('x-ratelimit-limit'), '3', 'go limit header');
        assertEqual(nest429Res.headers.get('x-ratelimit-limit'), '3', 'nest limit header');
        assertTrue(
          (go429Res.headers.get('content-type') ?? '').includes('application/problem+json'),
          'go 429 ct',
        );
        assertTrue(
          (nest429Res.headers.get('content-type') ?? '').includes('application/problem+json'),
          'nest 429 ct',
        );
        return {
          goResult: `429 Retry-After:${go429Res.headers.get('retry-after')}`,
          nestResult: `429 Retry-After:${nest429Res.headers.get('retry-after')}`,
        };
      },
    );

    // 28. PostgreSQL Schema 1:1 Inspection (tables, columns, indexes, deprecation comments)
    await record(
      'PostgreSQL Schema',
      'Go C3 tables present, exact columns, indexes & DEPRECATED comments in Postgres 16',
      async () => {
        const [goSchema, nestSchema] = await Promise.all([
          inspectDbSchema(goDbUrl),
          inspectDbSchema(nestDbUrl),
        ]);
        // C3 TS Extensions may add tables of their own, but every Go C3 table must exist.
        assertEqual(
          JSON.stringify(goSchema.tables.filter((table) => !nestSchema.tables.includes(table))),
          '[]',
          'Go C3 tables missing from C3 TS',
        );
        assertEqual(
          JSON.stringify(nestSchema.noteColumns),
          JSON.stringify(goSchema.noteColumns),
          'notes columns exact match',
        );
        assertEqual(
          JSON.stringify(nestSchema.idemColumns),
          JSON.stringify(goSchema.idemColumns),
          'idempotency_keys columns exact match',
        );
        assertEqual(
          JSON.stringify(nestSchema.indexes),
          JSON.stringify(goSchema.indexes),
          'indexes exact match',
        );
        assertEqual(
          nestSchema.deprecatedComments,
          goSchema.deprecatedComments,
          'DEPRECATED comments count',
        );
        return {
          goResult: `${goSchema.tables.length} tables, ${goSchema.indexes.length} idx, ${goSchema.deprecatedComments} deprecated`,
          nestResult: `${nestSchema.tables.length} tables, ${nestSchema.indexes.length} idx, ${nestSchema.deprecatedComments} deprecated`,
        };
      },
    );

    // Print clean parity proof report.
    process.stdout.write('\n=== LIVE 1:1 PARITY PROOF: Go C3 vs NestJS (Bun + Prisma) ===\n\n');
    for (const check of results) {
      process.stdout.write(
        `[PASS #${String(check.id).padStart(2, '0')}] [${check.category}] ${check.name}\n` +
          `          Go C3:     ${check.goResult}\n` +
          `          NestJS C3: ${check.nestResult}\n`,
      );
    }
    process.stdout.write(
      `\nRESULT: ${results.length}/${results.length} LIVE DIFFERENTIAL PARITY CHECKS PASSED (100% 1:1 MATCH)\n`,
    );
  } finally {
    goProc?.kill('SIGTERM');
    nestProc?.kill('SIGTERM');
    if (goProc) await goProc.exited.catch(() => {});
    if (nestProc) await nestProc.exited.catch(() => {});
    if (goBinPath) {
      await Bun.file(goBinPath)
        .delete()
        .catch(() => {});
    }
    await adminPool.query(`DROP DATABASE IF EXISTS ${goDb} WITH (FORCE)`).catch(() => {});
    await adminPool.query(`DROP DATABASE IF EXISTS ${nestDb} WITH (FORCE)`).catch(() => {});
    await adminPool.end();
  }
}

run().catch((err: unknown) => {
  process.stderr.write(`PARITY PROOF FAILED: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
