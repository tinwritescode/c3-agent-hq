import pino, { type Logger } from 'pino';
import pretty from 'pino-pretty';

export type AppLogger = Logger;

export const APP_LOGGER_TOKEN = Symbol('APP_LOGGER');

/**
 * Returns a structured JSON logger in production, or a human-friendly logger
 * in development. Never writes unstructured console.log lines.
 */
export function createLogger(options: { isProd: boolean; level?: string }): AppLogger {
  if (options.isProd) {
    return pino({
      level: options.level ?? 'info',
      timestamp: pino.stdTimeFunctions.isoTime,
    });
  }

  // A stream, not a `transport`: that one starts a worker from node_modules, which the bundle in the
  // Docker image does not have.
  return pino(
    { level: options.level ?? 'debug' },
    pretty({ colorize: true, translateTime: 'SYS:standard', ignore: 'pid,hostname' }),
  );
}

/**
 * Returns a silent Pino logger suitable for unit and HTTP tests.
 */
export function createSilentLogger(): AppLogger {
  return pino({ enabled: false });
}
