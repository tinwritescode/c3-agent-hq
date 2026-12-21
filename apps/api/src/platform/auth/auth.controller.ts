import { timingSafeEqual } from 'node:crypto';

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Optional,
  Post,
  Res,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';

import { CoreApi } from '../httpserver/api-surface';
import {
  internalServerProblem,
  ProblemDetailsException,
  safeSetHeader,
} from '../httpserver/problem-details';
import { ApiProblemResponses } from '../httpserver/problem-responses';
import { APP_LOGGER_TOKEN, type AppLogger } from '../logger/logger';

import { IssueTokenDto, PrincipalResponseDto, TokenResponseDto } from './auth.dto';
import {
  DEFAULT_ROLE,
  DEMO_CREDENTIALS_TOKEN,
  type DemoCredentials,
  LOCAL_TOKEN_MANAGER_TOKEN,
  type Principal,
} from './auth.types';
import { CurrentPrincipal, RequireBearerAuth } from './bearer-auth.guard';
import type { LocalTokenManager } from './local-token-manager';

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Mounted ONLY when AUTH_PROVIDER=local for zero-setup local dev & Scalar testing.
 */
@ApiTags('Auth')
@CoreApi()
@Controller('/api/v1/auth')
export class LocalAuthController {
  constructor(
    @Inject(LOCAL_TOKEN_MANAGER_TOKEN)
    private readonly tokenManager: LocalTokenManager,
    @Inject(DEMO_CREDENTIALS_TOKEN)
    private readonly creds: DemoCredentials,
    @Optional()
    @Inject(APP_LOGGER_TOKEN)
    private readonly log?: AppLogger,
  ) {}

  @Post('/token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'issue-token',
    summary: 'Issue local dev JWT access token',
    description:
      'Authenticates local demo credentials and returns an HS256 Bearer JWT for local development and Scalar testing (not mounted when AUTH_PROVIDER=clerk).',
  })
  @ApiOkResponse({
    type: TokenResponseDto,
    headers: {
      'Cache-Control': {
        required: true,
        description: 'Prevents intermediary caching of issued credentials',
        schema: { type: 'string', example: 'no-store' },
      },
      Pragma: {
        required: true,
        description: 'Legacy HTTP/1.0 no-cache directive',
        schema: { type: 'string', example: 'no-cache' },
      },
    },
  })
  @ApiProblemResponses(HttpStatus.UNAUTHORIZED)
  async issueToken(
    @Body() body: IssueTokenDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TokenResponseDto> {
    if (!this.creds.username || !this.creds.password) {
      throw new ProblemDetailsException({
        status: HttpStatus.UNAUTHORIZED,
        detail: 'token issuance is disabled',
      });
    }

    const userMatch = constantTimeEquals(body.username, this.creds.username);
    const passMatch = constantTimeEquals(body.password, this.creds.password);
    if (!userMatch || !passMatch) {
      throw new ProblemDetailsException({
        status: HttpStatus.UNAUTHORIZED,
        detail: 'invalid username or password',
      });
    }

    try {
      const issued = await this.tokenManager.issue({
        userId: body.username,
        role: DEFAULT_ROLE,
      });
      safeSetHeader({ res, name: 'Cache-Control', value: 'no-store' });
      safeSetHeader({ res, name: 'Pragma', value: 'no-cache' });
      return {
        access_token: issued.accessToken,
        token_type: 'Bearer',
        expires_in: issued.expiresIn,
      };
    } catch (err) {
      throw internalServerProblem(this.log, err);
    }
  }
}

/**
 * Mounted for BOTH AUTH_PROVIDER=clerk and AUTH_PROVIDER=local.
 */
@ApiTags('Auth')
@CoreApi()
@Controller('/api/v1/auth')
export class AuthMeController {
  @Get('/me')
  @RequireBearerAuth()
  @ApiOperation({
    operationId: 'auth-me',
    summary: 'Get current authenticated principal',
    description: 'Returns the user_id and role decoded from the verified Bearer JWT.',
  })
  @ApiOkResponse({ type: PrincipalResponseDto })
  getMe(@CurrentPrincipal() principal: Principal): PrincipalResponseDto {
    return principal;
  }
}
