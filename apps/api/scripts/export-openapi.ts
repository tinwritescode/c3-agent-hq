import { resolve } from 'node:path';

import { createOpenApiDocument } from '../src/openapi-document';

const [outFile] = process.argv.slice(2);
if (!outFile) {
  throw new Error('usage: bun scripts/export-openapi.ts <output file>');
}
const path = resolve(outFile);
await Bun.write(path, `${JSON.stringify(await createOpenApiDocument(), null, 2)}\n`);
process.stdout.write(`OpenAPI document written to ${path}\n`);
