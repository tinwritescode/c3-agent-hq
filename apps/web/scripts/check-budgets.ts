import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  bundleReportSchema,
  checkBudgets,
  kb,
  routeManifestSchema,
} from '@c3/web-util/bundle-budget';
import { z } from 'zod';

import budgets from '../bundle-budgets.ts';

/** Compares what each route of the last build downloads with `bundle-budgets.ts`. */
const project = resolve(import.meta.dirname, '..');

const report = bundleReportSchema.parse(
  JSON.parse(await readFile(resolve(project, 'dist/bundle-report.json'), 'utf8')),
);
const { sizes, failures } = checkBudgets({ manifest: await readManifest(), report, budgets });

const table = Object.entries(sizes).map(([route, size]) => `${kb(size).padStart(10)}  ${route}\n`);
process.stdout.write(`Scripts and styles of a first visit, after gzip:\n${table.join('')}`);
if (failures.length > 0) {
  process.stderr.write(
    `\n${failures.join('\n\n')}\n\n` +
      'Import a heavy package with import() where it is used, or replace it. If the route needs it,' +
      ' raise its budget in apps/web/bundle-budgets.ts. See docs/rules/web-performance.md.\n',
  );
  process.exitCode = 1;
}

/** The manifest the server reads to tell the browser what to preload. Its file name has a hash. */
async function readManifest() {
  const server = resolve(project, '.output/server');
  const files = (await readdir(server)).filter((file) =>
    file.startsWith('_tanstack-start-manifest'),
  );
  const [file] = files;
  if (file === undefined || files.length > 1) {
    throw new Error(`Expected one route manifest in ${server}, found ${files.length}`);
  }
  const module = z
    .object({ tsrStartManifest: z.function({ input: [], output: z.unknown() }) })
    .parse(await import(pathToFileURL(resolve(server, file)).href));
  return z.object({ routes: routeManifestSchema }).parse(module.tsrStartManifest()).routes;
}
