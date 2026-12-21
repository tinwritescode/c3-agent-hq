import {
  applyDecorators,
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import type { Request } from 'express';

import { ProblemDetailsException } from '../httpserver/problem-details';
import { PrincipalRateLimitGuard } from '../httpserver/rate-limiter';
import { ensureRequestContext, getRequestContext } from '../httpserver/request-context';

import {
  AUTH_VERIFIER_TOKEN,
  type AuthVerifier,
  BEARER_SCHEME_NAME,
  type Principal,
  UNAUTHORIZED_DETAIL,
  WWW_AUTHENTICATE_HEADER,
} from './auth.types';

export function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }
  const parts = authorizationHeader.trim().split(/\s+/);
  if (parts.length !== 2) {
    return null;
  }
  const [scheme, token] = parts;
  if (scheme?.toLowerCase() !== 'bearer' || !token) {
    return null;
  }
  return token;
}

/**
 * Verifies Authorization: Bearer <token> via the injected AuthVerifier
 * (ClerkVerifier in production or LocalTokenManager in local dev/tests).
 * Emits RFC 6750 `WWW-Authenticate: Bearer realm="c3-api"` + RFC 9457 401 on failure.
 */
@Injectable()
export class BearerAuthGuard implements CanActivate {
  constructor(
    @Inject(AUTH_VERIFIER_TOKEN)
    private readonly verifier: AuthVerifier,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const rawToken = extractBearerToken(req.headers.authorization);
    if (!rawToken) {
      throw new ProblemDetailsException({
        status: HttpStatus.UNAUTHORIZED,
        detail: UNAUTHORIZED_DETAIL,
        headers: { 'WWW-Authenticate': WWW_AUTHENTICATE_HEADER },
      });
    }

    try {
      const principal = await this.verifier.verify(rawToken);
      if (!principal.user_id) {
        throw new Error('verified principal missing user_id');
      }
      ensureRequestContext(req).principal = principal;
      return true;
    } catch {
      throw new ProblemDetailsException({
        status: HttpStatus.UNAUTHORIZED,
        detail: UNAUTHORIZED_DETAIL,
        headers: { 'WWW-Authenticate': WWW_AUTHENTICATE_HEADER },
      });
    }
  }
}

/**
 * SINGLE SOURCE OF TRUTH (DRY) decorator for protected NestJS controllers/handlers:
 *   - Automatically annotates OpenAPI 3.1 `security: [{ bearerAuth: [] }]` for Scalar UI
 *   - Enforces runtime Bearer JWT verification via `BearerAuthGuard`
 *   - Applies post-auth per-principal rate limiting via `PrincipalRateLimitGuard`
 */
export function RequireBearerAuth(): ClassDecorator & MethodDecorator {
  return applyDecorators(
    ApiBearerAuth(BEARER_SCHEME_NAME),
    UseGuards(BearerAuthGuard, PrincipalRateLimitGuard),
  );
}

/**
 * Parameter decorator reading the verified Principal attached by BearerAuthGuard.
 */
export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Principal => {
    const req = ctx.switchToHttp().getRequest<Request>();
    const principal = getRequestContext(req)?.principal;
    if (!principal || principal.user_id.trim() === '') {
      throw new ProblemDetailsException({
        status: HttpStatus.UNAUTHORIZED,
        detail: 'missing authenticated principal',
        headers: { 'WWW-Authenticate': WWW_AUTHENTICATE_HEADER },
      });
    }
    return principal;
  },
);
