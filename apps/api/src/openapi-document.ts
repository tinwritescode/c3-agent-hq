import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { OpenAPIObject } from '@nestjs/swagger';

import { AppModule } from './app.module';
import { loadConfig } from './config/config';
import { InMemoryAgentHqRepository } from './modules/agent-hq/domain/agent-hq.repository';
import { MemoryNoteRepository } from './modules/note/domain/note.repository';
import { bootstrapHttpApp } from './platform/httpserver/http-setup';
import { MemoryIdempotencyStore } from './platform/idempotency/idempotency.types';
import { createSilentLogger } from './platform/logger/logger';

/**
 * Builds the OpenAPI document the API serves, without listening and without a database.
 * The config ignores the process environment so the document is the same on every machine;
 * `AUTH_PROVIDER=local` keeps the dev-only token operation in the contract.
 */
export async function createOpenApiDocument(): Promise<OpenAPIObject> {
  const cfg = loadConfig({ AUTH_PROVIDER: 'local' });
  const log = createSilentLogger();
  const app = await NestFactory.create(
    AppModule.forRoot({
      cfg,
      log,
      noteRepository: new MemoryNoteRepository(),
      agentHqRepository: new InMemoryAgentHqRepository(),
      idempotencyStore: new MemoryIdempotencyStore(),
    }),
    { bodyParser: false, logger: false },
  );
  const handle = await bootstrapHttpApp({ app, cfg, log });
  try {
    return handle.openApiDocument;
  } finally {
    handle.dispose();
    await app.close();
  }
}
