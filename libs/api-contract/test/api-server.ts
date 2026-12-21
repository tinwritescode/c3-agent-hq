import { resolve } from 'node:path';

const API_DIR = resolve(import.meta.dir, '..', '..', '..', 'apps', 'api');

export interface ApiServer {
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
}

/** Runs the real API in its own process; the library never imports API code. */
export async function startApi(): Promise<ApiServer> {
  const proc = Bun.spawn(['bun', 'scripts/serve-in-memory.ts'], {
    cwd: API_DIR,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const decoder = new TextDecoder();
  let output = '';
  for await (const chunk of proc.stdout) {
    output += decoder.decode(chunk, { stream: true });
    if (output.includes('\n')) {
      break;
    }
  }
  if (!output.includes('\n')) {
    throw new Error(`the API exited with code ${await proc.exited} before it printed its URL`);
  }
  return {
    baseUrl: output.trim(),
    close: async () => {
      await proc.stdin.end();
      await proc.exited;
    },
  };
}
