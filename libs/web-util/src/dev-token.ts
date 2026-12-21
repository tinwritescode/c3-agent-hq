import { decodeJwt, jwtVerify, SignJWT } from 'jose';

/** Holds the dev token, readable by the browser because the browser calls the API itself. */
export const DEV_TOKEN_COOKIE = 'c3_dev_token';

interface DevTokenOptions {
  /** The API's `JWT_SECRET`. */
  readonly secret: string;
  /** The API's `JWT_ISSUER`. */
  readonly issuer: string;
  /** Any string: the API takes the subject as the Owner's id. */
  readonly ownerId: string;
  readonly ttlSeconds: number;
}

interface VerifyDevTokenOptions {
  readonly token: string;
  readonly secret: string;
  readonly issuer: string;
}

/** Signs what the API's `local` auth provider accepts, so no Clerk account is needed. */
export function signDevToken({
  secret,
  issuer,
  ownerId,
  ttlSeconds,
}: DevTokenOptions): Promise<string> {
  return new SignJWT()
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(ownerId)
    .setIssuer(issuer)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(new TextEncoder().encode(secret));
}

/** Verifies the HS256 signature, issuer and expiry; returns the Owner's id, or `undefined`. */
export async function verifyDevToken({
  token,
  secret,
  issuer,
}: VerifyDevTokenOptions): Promise<string | undefined> {
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      algorithms: ['HS256'],
      issuer,
    });
    return typeof payload.sub === 'string' && payload.sub.trim() !== '' ? payload.sub : undefined;
  } catch {
    return undefined;
  }
}

/** When the token stops working, in epoch milliseconds; 0 for something that is not a token. */
export function devTokenExpiresAt(token: string): number {
  try {
    return (decodeJwt(token).exp ?? 0) * 1000;
  } catch {
    return 0;
  }
}
