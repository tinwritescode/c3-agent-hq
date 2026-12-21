import { randomUUID } from 'node:crypto';

import { createClient, createConfig } from '@c3/api-contract';
import { DEV_TOKEN_COOKIE, signDevToken } from '@c3/web-util/dev-token';
import type { BrowserContext } from '@playwright/test';

import type { StackInfo } from '../env/env';

/** A signed-in Owner nobody else in the run uses, with an API client to arrange data. */
export interface Owner {
  readonly id: string;
  readonly token: string;
  readonly api: ReturnType<typeof createClient>;
}

export async function createOwner({ apiUrl, jwtSecret }: StackInfo): Promise<Owner> {
  const id = `owner-${randomUUID()}`;
  const token = await signDevToken({
    secret: jwtSecret,
    issuer: 'c3-api',
    ownerId: id,
    ttlSeconds: 600,
  });
  return { id, token, api: createClient(createConfig({ baseUrl: apiUrl, auth: token })) };
}

/** Signs the browser in: the web app takes the Owner from this cookie. */
export async function signIn(context: BrowserContext, owner: Owner, webUrl: string): Promise<void> {
  await context.addCookies([{ name: DEV_TOKEN_COOKIE, value: owner.token, url: webUrl }]);
}
