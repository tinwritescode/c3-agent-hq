import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { childProcessBasics } from '../env/env';

export const LOG_DIR = join(import.meta.dirname, '../../stack-logs');
const START_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 10_000;

interface ServerOptions {
  /** Names the log file: `stack-logs/<name>.log`. */
  readonly name: string;
  readonly command: readonly [string, ...string[]];
  readonly cwd: string;
  readonly env: Record<string, string>;
  /** Matches the output that says the server listens; its first group is the address. */
  readonly listening: RegExp;
}

export interface Server {
  readonly address: string;
  readonly stop: () => Promise<void>;
}

/** Starts a server on a port the system chose and reads that port from the server's own output. */
export async function startServer(options: ServerOptions): Promise<Server> {
  const { name, cwd, env, listening } = options;
  const [command, ...args] = options.command;
  await mkdir(LOG_DIR, { recursive: true });
  const logFile = join(LOG_DIR, `${name}.log`);
  const log = createWriteStream(logFile);

  const child = spawn(command, args, {
    cwd,
    env: { ...childProcessBasics(), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const killOnExit = () => {
    child.kill('SIGKILL');
  };
  // For a run that ends without its teardown, such as a second Ctrl-C.
  process.once('exit', killOnExit);
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });

  const stop = async () => {
    process.off('exit', killOnExit);
    await stopProcess(child);
    log.end();
  };

  try {
    return { address: await readAddress(child, listening), stop };
  } catch (error) {
    await stop();
    throw new Error(`${name} did not start; see ${logFile}`, { cause: error });
  }
}

function readAddress(
  child: ChildProcess & { readonly stdout: NodeJS.ReadableStream },
  listening: RegExp,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => {
      reject(new Error(`it printed no address within ${START_TIMEOUT_MS} ms:\n${output}`));
    }, START_TIMEOUT_MS);
    child.once('error', reject);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`it exited with code ${code}:\n${output}`));
    });
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      const address = listening.exec(output)?.[1];
      if (address !== undefined) {
        clearTimeout(timer);
        resolve(address);
      }
    });
  });
}

async function stopProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) {
    return;
  }
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), STOP_TIMEOUT_MS);
  await exited;
  clearTimeout(timer);
}
