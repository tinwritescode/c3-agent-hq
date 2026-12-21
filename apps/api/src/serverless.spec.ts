import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

import { Pool } from 'pg';
import { z } from 'zod';

// Vercel runs the function from the repository root (where vercel.json and `api/` live),
// so this spawns the root `api/index.ts` entrypoint with the repo root as its working directory.
const REPO_ROOT = resolve(import.meta.dir, '..', '..', '..');

const SERVE_ENTRYPOINT = `
import { createServer } from 'node:http';
import handler from './api/index.ts';
// Vercel's own contract for work that outlives the response, reduced to what the handler uses.
const keptAlive = [];
globalThis[Symbol.for('@vercel/request-context')] = {
  get: () => ({ waitUntil: (promise) => { keptAlive.push(promise); } }),
};
const server = createServer((req, res) => {
  if (req.url === '/kept-alive-work') {
    void Promise.all(keptAlive).then(() => res.end());
    return;
  }
  void handler(req, res);
});
server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address === 'object') console.log('LISTENING ' + address.port);
});
`;

const tokenSchema = z.object({ access_token: z.string() });
const notesPageSchema = z.object({ items: z.array(z.unknown()) });

async function waitForPort(proc: ReturnType<typeof Bun.spawn>): Promise<number> {
  const stdout = proc.stdout;
  if (!(stdout instanceof ReadableStream)) {
    throw new Error('expected piped stdout');
  }
  const decoder = new TextDecoder();
  let seen = '';
  for await (const chunk of stdout) {
    seen += decoder.decode(chunk);
    const match = /LISTENING (\d+)/.exec(seen);
    if (match?.[1]) {
      return Number(match[1]);
    }
  }
  throw new Error(`serverless entrypoint exited before listening: ${seen}`);
}

describe('Vercel serverless entrypoint (api/index.ts)', () => {
  test('serves the API from the repo root and applies migrations on a fresh database', async () => {
    const testDbUrl = process.env['TEST_DATABASE_URL']?.trim();
    if (!testDbUrl) {
      return;
    }

    const dbName = `c3_serverless_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString: testDbUrl, max: 1 });
    await admin.query(`CREATE DATABASE ${dbName}`);
    const freshUrl = new URL(testDbUrl);
    freshUrl.pathname = `/${dbName}`;

    const received: string[] = [];
    const fakeSentry = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async (req) => {
        received.push(await req.text());
        return Response.json({});
      },
    });

    const proc = Bun.spawn(['bun', '--eval', SERVE_ENTRYPOINT], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        APP_ENV: 'development',
        DATABASE_URL: freshUrl.toString(),
        DB_AUTO_MIGRATE: 'true',
        AUTH_PROVIDER: 'local',
        AUTH_DEMO_ENABLED: 'true',
        GO_ENGINE_URL: '',
        SENTRY_DSN: `http://public@127.0.0.1:${fakeSentry.port}/1`,
        SENTRY_TRACES_SAMPLE_RATE: '1',
      },
      stdout: 'pipe',
      stderr: 'inherit',
    });

    try {
      const port = await waitForPort(proc);
      const base = `http://127.0.0.1:${port}`;

      const health = await fetch(`${base}/healthz`);
      expect(health.status).toBe(200);

      const tokenRes = await fetch(`${base}/api/v1/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'demo', password: 'demo1234' }),
      });
      expect(tokenRes.status).toBe(200);
      const { access_token: token } = tokenSchema.parse(await tokenRes.json());

      const notesRes = await fetch(`${base}/api/v1/notes`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(notesRes.status).toBe(200);
      expect(notesPageSchema.parse(await notesRes.json()).items).toEqual([]);

      // Vercel freezes the function after the response, so the trace has to leave before that.
      await fetch(`${base}/kept-alive-work`);
      expect(received.join('\n')).toContain('"name":"GET /api/v1/notes"');
    } finally {
      proc.kill();
      await proc.exited;
      await fakeSentry.stop(true);
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);
});
