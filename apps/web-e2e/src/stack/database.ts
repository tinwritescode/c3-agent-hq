import { randomBytes } from 'node:crypto';

import { Client } from 'pg';

export interface Database {
  readonly url: string;
  readonly drop: () => Promise<void>;
}

/** An empty database of its own on the given server. The API migrates it when it starts. */
export async function createDatabase(serverUrl: string): Promise<Database> {
  const name = `c3_e2e_${randomBytes(6).toString('hex')}`;
  await runOn(serverUrl, `CREATE DATABASE ${name}`);
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    drop: () => runOn(serverUrl, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`),
  };
}

async function runOn(serverUrl: string, statement: string): Promise<void> {
  const client = new Client({ connectionString: serverUrl, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}
