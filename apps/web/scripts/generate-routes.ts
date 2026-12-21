import { resolve } from 'node:path';

import { resolveConfig } from 'vite';

/**
 * Writes src/generated/route-tree.gen.ts without building the app. TanStack Start's Vite plugin
 * generates it as soon as Vite resolves the config.
 */
await resolveConfig({ root: resolve(import.meta.dirname, '..') }, 'build');
