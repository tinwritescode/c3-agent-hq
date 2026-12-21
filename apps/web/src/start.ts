import { createCsrfMiddleware, createStart } from '@tanstack/react-start';

import { authMiddleware } from './auth/auth-middleware';
import { apiErrorAdapter } from './errors/api-error-adapter';
import { localeMiddleware } from './i18n/locale-middleware';
import { cspMiddleware } from './security/csp-middleware';

/** Rejects cross-site requests to server functions with HTTP 403. */
export const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === 'serverFn',
});

export const startInstance = createStart(() => ({
  serializationAdapters: [apiErrorAdapter],
  requestMiddleware: [csrfMiddleware, cspMiddleware, localeMiddleware, authMiddleware],
}));
