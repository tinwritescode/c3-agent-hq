import { withRequestLocale } from '@c3/web-i18n/server';
import { createMiddleware } from '@tanstack/react-start';

/** Answers every request in the language of its URL. */
export const localeMiddleware = createMiddleware().server(({ next, request }) =>
  withRequestLocale(request, next),
);
