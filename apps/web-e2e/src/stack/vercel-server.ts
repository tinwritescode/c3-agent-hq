import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { pathToFileURL } from 'node:url';

import { z } from 'zod';

// Plays Vercel for the output of `web:build:vercel`: a static file when there is one, the function
// for everything else. Node runs this file itself, by stripping its types.

const OUTPUT = resolve(import.meta.dirname, '../../../web/.vercel/output');
const CONTENT_TYPES = new Map([
  ['js', 'text/javascript'],
  ['css', 'text/css'],
  ['svg', 'image/svg+xml'],
  ['png', 'image/png'],
  ['html', 'text/html; charset=utf-8'],
  ['webmanifest', 'application/manifest+json'],
]);

type FetchHandler = (request: Request) => Promise<Response>;
const functionSchema = z.object({
  default: z.object({
    fetch: z.custom<FetchHandler>((value) => typeof value === 'function'),
  }),
});
const entry = pathToFileURL(join(OUTPUT, 'functions/__server.func/index.mjs')).href;
const { default: vercelFunction } = functionSchema.parse(await import(entry));

async function answer(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  const file = await readFile(join(OUTPUT, 'static', pathname)).catch(() => null);
  if (file === null) {
    return vercelFunction.fetch(request);
  }
  const type = CONTENT_TYPES.get(pathname.split('.').at(-1) ?? '') ?? 'application/octet-stream';
  return new Response(new Uint8Array(file), { headers: { 'Content-Type': type } });
}

async function toRequest(incoming: IncomingMessage): Promise<Request> {
  const { url = '/', headers, method = 'GET' } = incoming;
  const body = new Uint8Array(await buffer(incoming));
  return new Request(new URL(url, `http://${headers.host}`), {
    method,
    headers: Object.entries(headers).map(([name, value]): [string, string] => [
      name,
      String(value),
    ]),
    body: body.length > 0 ? body : null,
  });
}

async function handle(incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
  try {
    const response = await answer(await toRequest(incoming));
    const body = await response.arrayBuffer();
    outgoing.writeHead(response.status, [...response.headers].flat()).end(Buffer.from(body));
  } catch (error) {
    process.stderr.write(`${String(error)}\n`);
    outgoing.writeHead(500).end();
  }
}

const server = createServer((incoming, outgoing) => void handle(incoming, outgoing));
server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (address !== null && typeof address === 'object') {
    process.stdout.write(`Listening on: http://127.0.0.1:${address.port}/\n`);
  }
});
