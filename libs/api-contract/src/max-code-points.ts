import type { z } from 'zod';

/**
 * Zod check for JSON Schema `maxLength`, which counts Unicode code points like the API does.
 * Zod's own `.max()` counts UTF-16 units and would reject an emoji title the API accepts.
 */
export function maxCodePoints(maximum: number): (ctx: z.core.ParsePayload<string>) => void {
  return (ctx) => {
    if (Array.from(ctx.value).length > maximum) {
      ctx.issues.push({
        code: 'too_big',
        origin: 'string',
        maximum,
        inclusive: true,
        input: ctx.value,
      });
    }
  };
}
