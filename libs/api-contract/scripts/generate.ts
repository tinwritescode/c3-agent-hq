import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { createClient } from '@hey-api/openapi-ts';

import { emitInfiniteQueries, emitProblems, emitResponseHeaders } from './emit-from-document';

/**
 * Generates the contract library from the OpenAPI document exported by `nx run api:openapi`.
 *
 *   bun scripts/generate.ts           rewrites src/generated
 *   bun scripts/generate.ts --check   fails when src/generated is not what the document produces
 */
const PROJECT_DIR = resolve(import.meta.dir, '..');
const DOCUMENT_FILE = resolve(PROJECT_DIR, '..', '..', 'dist', 'openapi', 'api.json');
const GENERATED_DIR = join(PROJECT_DIR, 'src', 'generated');

async function generate(outputDir: string): Promise<void> {
  const document: unknown = await Bun.file(DOCUMENT_FILE).json();

  await createClient({
    input: DOCUMENT_FILE,
    output: { path: outputDir, clean: true, module: { extension: null } },
    logs: { level: 'error', file: false },
    plugins: [
      '@hey-api/client-fetch',
      '@hey-api/typescript',
      '@hey-api/sdk',
      { name: '@tanstack/react-query', infiniteQueryOptions: false },
      'msw',
      {
        name: 'zod',
        $resolvers: {
          string: (ctx) => {
            ctx.nodes.maxLength = ({ chain, plugin, schema }) => {
              if (schema.maxLength === undefined) {
                return undefined;
              }
              const maxCodePoints = plugin.symbol('maxCodePoints', {
                external: '../max-code-points',
              });
              return chain.current
                .attr('check')
                .call(ctx.$(maxCodePoints).call(ctx.$.literal(schema.maxLength)));
            };
            return undefined;
          },
        },
      },
    ],
  });

  // hey-api's bundled runtime and its MSW handlers do not compile under `exactOptionalPropertyTypes`, and projects that
  // import this library typecheck its source. Types stay exported; only its bodies go unchecked.
  for (const file of await listFiles(outputDir)) {
    if (file.startsWith('client/') || file.startsWith('core/') || file === 'msw.gen.ts') {
      const path = join(outputDir, file);
      await Bun.write(path, `// @ts-nocheck\n${await Bun.file(path).text()}`);
    }
  }

  // Committed so a contract change is reviewable as a diff, and so lint rules can read it.
  await Bun.write(join(outputDir, 'openapi.json'), Bun.file(DOCUMENT_FILE));
  await Bun.write(join(outputDir, 'response-headers.gen.ts'), emitResponseHeaders(document));
  await Bun.write(
    join(outputDir, '@tanstack', 'infinite-query.gen.ts'),
    emitInfiniteQueries(document),
  );
  await Bun.write(join(outputDir, 'problems.gen.ts'), emitProblems(document));
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1));
}

async function findDrift(expectedDir: string, actualDir: string): Promise<string[]> {
  const files = new Set([...(await listFiles(expectedDir)), ...(await listFiles(actualDir))]);
  const drifted: string[] = [];
  for (const file of [...files].toSorted()) {
    const [expected, actual] = await Promise.all(
      [expectedDir, actualDir].map((dir) =>
        Bun.file(join(dir, file))
          .text()
          .catch(() => undefined),
      ),
    );
    if (expected !== actual) {
      drifted.push(file);
    }
  }
  return drifted;
}

async function check(): Promise<void> {
  const tempDir = await mkdtemp(join(tmpdir(), 'c3-api-contract-'));
  try {
    await generate(tempDir);
    const drifted = await findDrift(tempDir, GENERATED_DIR);
    if (drifted.length > 0) {
      process.stderr.write(
        `The committed API contract is out of date:\n${drifted.map((file) => `  src/generated/${file}\n`).join('')}` +
          'Run `bunx nx run api-contract:generate` and commit the result.\n',
      );
      process.exitCode = 1;
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

if (process.argv.includes('--check')) {
  await check();
} else {
  await generate(GENERATED_DIR);
}
