import pino, { type Logger } from 'pino';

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

  return pino({
    level: options.level ?? 'debug',
    transport: {
      target: 'pino-pretty',
      options: {
        colorize: true,
        translateTime: 'SYS:standard',
        ignore: 'pid,hostname',
      },
    },
  });
}

/**
 * Returns a silent Pino logger suitable for unit and HTTP tests.
 */
export function createSilentLogger(): AppLogger {
  return pino({ enabled: false });
}
