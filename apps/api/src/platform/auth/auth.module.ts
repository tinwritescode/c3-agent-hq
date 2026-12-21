import { type DynamicModule, Global, Module, type Provider } from '@nestjs/common';

import { type AppConfig, AUTH_PROVIDER_CLERK } from '../../config/config';
import {
  PRINCIPAL_RATE_LIMIT_OPTIONS_TOKEN,
  PRINCIPAL_RATE_LIMIT_STORE_TOKEN,
  PrincipalRateLimitGuard,
  PrincipalRateLimitStore,
} from '../httpserver/rate-limiter';

import { AuthMeController, LocalAuthController } from './auth.controller';
import {
  AUTH_VERIFIER_TOKEN,
  type AuthVerifier,
  DEMO_CREDENTIALS_TOKEN,
  type DemoCredentials,
  LOCAL_TOKEN_MANAGER_TOKEN,
} from './auth.types';
import { BearerAuthGuard } from './bearer-auth.guard';
import { ClerkVerifier } from './clerk-verifier';
import { LocalTokenManager } from './local-token-manager';

export interface AuthModuleOptions {
  readonly cfg: AppConfig;
  readonly verifier?: AuthVerifier | undefined;
  readonly tokenManager?: LocalTokenManager | undefined;
  readonly demoCredentials?: DemoCredentials | undefined;
  readonly mountLocalTokenRoute?: boolean | undefined;
}

function resolveLocalTokenManager(options: AuthModuleOptions): LocalTokenManager {
  return (
    options.tokenManager ??
    new LocalTokenManager({
      secret: options.cfg.jwtSecret,
      issuer: options.cfg.jwtIssuer,
      ttlMs: options.cfg.jwtTtlMs,
    })
  );
}

@Global()
@Module({})
export class AuthModule {
  static forRoot(options: AuthModuleOptions): DynamicModule {
    const isClerk = options.cfg.authProvider === AUTH_PROVIDER_CLERK;
    const mountLocalTokenRoute = options.mountLocalTokenRoute ?? !isClerk;

    const providers: Provider[] = [
      BearerAuthGuard,
      PrincipalRateLimitGuard,
      {
        provide: PRINCIPAL_RATE_LIMIT_OPTIONS_TOKEN,
        useValue: {
          rps: options.cfg.rateLimitRps,
          burst: options.cfg.rateLimitBurst,
        },
      },
      {
        provide: PRINCIPAL_RATE_LIMIT_STORE_TOKEN,
        useClass: PrincipalRateLimitStore,
      },
    ];

    let registeredTokenManager: LocalTokenManager | undefined;
    if (options.verifier) {
      providers.push({
        provide: AUTH_VERIFIER_TOKEN,
        useValue: options.verifier,
      });
    } else if (isClerk) {
      providers.push({
        provide: AUTH_VERIFIER_TOKEN,
        useFactory: () =>
          ClerkVerifier.create({
            secretKey: options.cfg.clerkSecretKey,
            jwtKey: options.cfg.clerkJwtKey,
            authorizedParties: options.cfg.clerkAuthorizedParties,
            proxyUrl: options.cfg.clerkProxyUrl,
          }),
      });
    } else {
      registeredTokenManager = resolveLocalTokenManager(options);
      providers.push(
        { provide: LOCAL_TOKEN_MANAGER_TOKEN, useValue: registeredTokenManager },
        { provide: AUTH_VERIFIER_TOKEN, useValue: registeredTokenManager },
      );
    }

    if (mountLocalTokenRoute && !registeredTokenManager) {
      providers.push({
        provide: LOCAL_TOKEN_MANAGER_TOKEN,
        useValue: resolveLocalTokenManager(options),
      });
    }

    const demoCreds: DemoCredentials =
      options.demoCredentials ??
      (options.cfg.authDemoEnabled
        ? {
            username: options.cfg.authDemoUsername,
            password: options.cfg.authDemoPassword,
          }
        : { username: '', password: '' });

    providers.push({
      provide: DEMO_CREDENTIALS_TOKEN,
      useValue: demoCreds,
    });

    const controllers = mountLocalTokenRoute
      ? [LocalAuthController, AuthMeController]
      : [AuthMeController];

    return {
      module: AuthModule,
      controllers,
      providers,
      exports: [
        AUTH_VERIFIER_TOKEN,
        PRINCIPAL_RATE_LIMIT_OPTIONS_TOKEN,
        PRINCIPAL_RATE_LIMIT_STORE_TOKEN,
        BearerAuthGuard,
        PrincipalRateLimitGuard,
      ],
    };
  }
}
