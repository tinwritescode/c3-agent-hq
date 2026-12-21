import { once } from 'node:events';
import { createServer } from 'node:http';

import type { Server } from './process';

interface FakeSentry extends Server {
  /** For `SENTRY_DSN` and `PUBLIC_SENTRY_DSN`. */
  readonly dsn: string;
  /** Everything received so far, as the browser, the web server and the API sent it. */
  readonly received: () => string;
}

/** Accepts events like Sentry does and keeps them, so no test needs an account. */
export async function startFakeSentry(): Promise<FakeSentry> {
  const envelopes: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      envelopes.push(Buffer.concat(chunks).toString('utf8'));
      response.writeHead(200, {
        'Access-Control-Allow-Origin': '*',
        'Content-Type': 'application/json',
      });
      response.end('{}');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('the system gave no port');
  }
  const host = `127.0.0.1:${address.port}`;
  return {
    address: `http://${host}`,
    dsn: `http://public@${host}/1`,
    received: () => envelopes.join('\n'),
    stop: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
}
