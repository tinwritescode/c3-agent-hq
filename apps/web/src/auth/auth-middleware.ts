import { clerkMiddleware } from '@clerk/tanstack-react-start/server';
import { createMiddleware } from '@tanstack/react-start';

import { publicEnvOnServer, serverEnv } from '../env/env.server';

/** Runs Clerk's request middleware when `AUTH_MODE=clerk`; transparent in `dev-token` mode. */
export const authMiddleware = createMiddleware().server(
  async (ctx): Promise<Awaited<ReturnType<typeof ctx.next>> | Response> => {
    const env = serverEnv();
    if (env.AUTH_MODE !== 'clerk') {
      return ctx.next();
    }
    const middleware = clerkMiddleware({
      publishableKey: publicEnvOnServer().PUBLIC_CLERK_PUBLISHABLE_KEY,
      secretKey: env.CLERK_SECRET_KEY,
    });
    const run = middleware.options.server;
    if (run === undefined) {
      return ctx.next();
    }
    return (await run(ctx)) as Awaited<ReturnType<typeof ctx.next>> | Response;
  },
);
