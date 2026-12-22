import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Optional,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

import type { Principal } from '../../../platform/auth/auth.types';
import { CurrentPrincipal, RequireBearerAuth } from '../../../platform/auth/bearer-auth.guard';
import { TsExtension } from '../../../platform/httpserver/api-surface';
import { ApiProblemResponses } from '../../../platform/httpserver/problem-responses';
import { getRequestCancellation } from '../../../platform/httpserver/request-context';
import { APP_LOGGER_TOKEN, type AppLogger } from '../../../platform/logger/logger';
import { countCodePoints, parseOwnerId } from '../../note/domain/note.model';
import {
  APPROVAL_POLICIES,
  type ConnectorJson,
  isConnectorId,
  isConnectorSlug,
  MAX_AGENT_HANDLE_LENGTH,
  MAX_CONNECTOR_DESCRIPTION_RUNES,
  MAX_CONNECTOR_HEADER_VALUE_RUNES,
  MAX_CONNECTOR_HEADERS,
  MAX_CONNECTOR_NAME_RUNES,
  MIN_AGENT_HANDLE_LENGTH,
  toConnectorJson,
} from '../domain/agent-hq.model';
import {
  ConnectorService,
  type ConnectorTestResultJson,
  toConnectorTestResultJson,
} from '../domain/connector-runtime.port';

import { mapAgentHqDomainError } from './agent-hq.controllers';
import { ConnectorListResponseDto, ConnectorResponseDto } from './agent-hq.dto';

const CUSTOM_CONNECTOR_KINDS = ['mcp_http', 'http_webhook'] as const;

const headersMapSchema = z
  .record(
    z.string().min(1).max(100),
    z
      .string()
      .refine((v) => countCodePoints(v.trim()) >= 1, { error: 'Header value must not be empty' })
      .refine((v) => countCodePoints(v.trim()) <= MAX_CONNECTOR_HEADER_VALUE_RUNES, {
        error: `Header value must be at most ${MAX_CONNECTOR_HEADER_VALUE_RUNES} characters`,
      }),
  )
  .refine((map) => Object.keys(map).length <= MAX_CONNECTOR_HEADERS, {
    error: `At most ${MAX_CONNECTOR_HEADERS} headers may be configured`,
  });

export const connectorIdParamSchema = z.object({
  connectorId: z.uuid().refine(isConnectorId, { error: 'Invalid UUID' }).meta({
    description: 'Connector UUID',
    example: '770e8400-e29b-41d4-a716-446655440000',
  }),
});

export class ConnectorIdParamDto extends createZodDto(connectorIdParamSchema) {}

export const createConnectorBodySchema = z.strictObject({
  slug: z
    .string()
    .refine((v) => isConnectorSlug(v.trim().toLowerCase()), {
      error: `Slug must be ${MIN_AGENT_HANDLE_LENGTH}–${MAX_AGENT_HANDLE_LENGTH} lowercase letters, numbers, or hyphens starting with a letter`,
    })
    .meta({
      description: 'Unique Connector slug per Owner',
      example: 'pagerduty-webhook',
      minLength: MIN_AGENT_HANDLE_LENGTH,
      maxLength: MAX_AGENT_HANDLE_LENGTH,
    }),
  name: z
    .string()
    .refine((v) => countCodePoints(v.trim()) >= 1, { error: 'Name is required' })
    .refine((v) => countCodePoints(v.trim()) <= MAX_CONNECTOR_NAME_RUNES, {
      error: `Name must be at most ${MAX_CONNECTOR_NAME_RUNES} characters`,
    })
    .meta({
      description: 'Human-readable Connector display name',
      example: 'PagerDuty Webhook',
      minLength: 1,
      maxLength: MAX_CONNECTOR_NAME_RUNES,
    }),
  kind: z.enum(CUSTOM_CONNECTOR_KINDS).meta({
    description: 'Custom Connector transport tier (mcp_http or http_webhook)',
    example: 'http_webhook',
  }),
  description: z
    .string()
    .refine((v) => countCodePoints(v.trim()) <= MAX_CONNECTOR_DESCRIPTION_RUNES, {
      error: `Description must be at most ${MAX_CONNECTOR_DESCRIPTION_RUNES} characters`,
    })
    .optional()
    .meta({
      description: 'Optional description of the Connector capabilities',
      maxLength: MAX_CONNECTOR_DESCRIPTION_RUNES,
    }),
  config: z.record(z.string(), z.unknown()).meta({
    description: 'Non-secret Connector configuration (must include valid public url)',
    example: { url: 'https://hooks.example.com/events', method: 'POST' },
  }),
  headers: headersMapSchema.optional().meta({
    description:
      'Write-only authentication headers encrypted at rest with AES-256-GCM; values are never returned',
  }),
  approval_policy: z.enum(APPROVAL_POLICIES).optional().meta({
    description: 'Tool Approval policy governing tool calls on this Connector',
    example: 'require_approval',
  }),
  enabled: z.boolean().optional().meta({
    description: 'Whether this Connector is enabled (default true)',
    example: true,
  }),
});

export class CreateConnectorDto extends createZodDto(createConnectorBodySchema) {}

export const updateConnectorBodySchema = z
  .strictObject({
    name: z
      .string()
      .refine((v) => countCodePoints(v.trim()) >= 1, { error: 'Name is required' })
      .refine((v) => countCodePoints(v.trim()) <= MAX_CONNECTOR_NAME_RUNES, {
        error: `Name must be at most ${MAX_CONNECTOR_NAME_RUNES} characters`,
      })
      .optional()
      .meta({
        description: 'Updated display name',
        minLength: 1,
        maxLength: MAX_CONNECTOR_NAME_RUNES,
      }),
    description: z
      .string()
      .refine((v) => countCodePoints(v.trim()) <= MAX_CONNECTOR_DESCRIPTION_RUNES, {
        error: `Description must be at most ${MAX_CONNECTOR_DESCRIPTION_RUNES} characters`,
      })
      .optional()
      .meta({
        description: 'Updated description',
        maxLength: MAX_CONNECTOR_DESCRIPTION_RUNES,
      }),
    config: z.record(z.string(), z.unknown()).optional().meta({
      description: 'Updated non-secret configuration fields',
    }),
    headers: headersMapSchema.optional().meta({
      description: 'Write-only replacement authentication headers encrypted at rest',
    }),
    clear_headers: z.boolean().optional().meta({
      description: 'Set true to remove all stored encrypted authentication headers',
    }),
    approval_policy: z.enum(APPROVAL_POLICIES).optional().meta({
      description: 'Updated Tool Approval policy (auto or require_approval)',
      example: 'require_approval',
    }),
    enabled: z.boolean().optional().meta({
      description: 'Enable or disable this Connector',
      example: true,
    }),
  })
  .refine(
    (body) =>
      body.name !== undefined ||
      body.description !== undefined ||
      body.config !== undefined ||
      body.headers !== undefined ||
      body.clear_headers === true ||
      body.approval_policy !== undefined ||
      body.enabled !== undefined,
    { error: 'At least one field must be provided to update' },
  );

export class UpdateConnectorDto extends createZodDto(updateConnectorBodySchema) {}

export const connectorToolDescriptorSchema = z.object({
  name: z.string().meta({
    description: 'Tool identifier exposed to Agents',
    example: 'notes_list',
  }),
  description: z.string().meta({
    description: 'Human-readable description of what the tool does',
  }),
  mutating: z.boolean().meta({
    description: 'Whether the tool performs a write or external side effect',
    example: false,
  }),
  parameters_schema: z.record(z.string(), z.unknown()).meta({
    description: 'JSON Schema describing tool input arguments',
  }),
});

export const connectorTestResponseSchema = z.object({
  ok: z.boolean().meta({
    description: 'Whether the live connection and discovery check succeeded',
    example: true,
  }),
  connector_id: z.uuid().meta({
    description: 'UUID of the tested Connector',
  }),
  status_code: z.number().int().nullable().meta({
    description: 'Observed HTTP status code when applicable, or null on network/SSRF failure',
    example: 200,
  }),
  latency_ms: z.number().int().meta({
    description: 'Measured probe round-trip latency in milliseconds',
    example: 14,
  }),
  message: z.string().meta({
    description: 'Human-readable summary of the connection test outcome',
  }),
  tools: z.array(connectorToolDescriptorSchema).meta({
    description: 'Tools discovered on this Connector during the live probe',
  }),
});

export class ConnectorTestResponseDto extends createZodDto(connectorTestResponseSchema) {}

/**
 * Owner-scoped Connector CRUD and live discovery/test endpoints (C3 TS Extension — ADR 0007, ADR 0012).
 */
@ApiTags('Agent HQ')
@RequireBearerAuth()
@Controller('/api/v1/connectors')
export class ConnectorsController {
  constructor(
    private readonly service: ConnectorService,
    @Optional()
    @Inject(APP_LOGGER_TOKEN)
    private readonly log?: AppLogger,
  ) {}

  @Get()
  @TsExtension()
  @ApiOperation({
    operationId: 'list-connectors',
    summary: 'List Connectors in the Owner workspace',
    description:
      'Idempotently seeds built-in Connectors (C3 Workspace and Ops MCP Server) on first access and returns all Connectors with masked auth header keys only.',
  })
  @ApiOkResponse({ type: ConnectorListResponseDto })
  async list(
    @CurrentPrincipal() principal: Principal,
    @Req() req: Request,
  ): Promise<{ items: ConnectorJson[] }> {
    try {
      const cancellation = getRequestCancellation(req);
      const connectors = await this.service.listConnectors({
        ownerId: parseOwnerId(principal.user_id),
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return { items: connectors.map(toConnectorJson) };
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Post()
  @TsExtension()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    operationId: 'create-connector',
    summary: 'Create a custom MCP or HTTP Webhook Connector',
    description:
      'Creates a custom Owner-scoped Streamable HTTP MCP or HTTP Webhook Connector with SSRF-checked URL, approval policy, and AES-256-GCM encrypted auth headers.',
  })
  @ApiCreatedResponse({ type: ConnectorResponseDto })
  @ApiProblemResponses(HttpStatus.CONFLICT)
  async create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateConnectorDto,
    @Req() req: Request,
  ): Promise<ConnectorJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const created = await this.service.createConnector({
        ownerId: parseOwnerId(principal.user_id),
        slug: body.slug,
        name: body.name,
        kind: body.kind,
        description: body.description,
        config: body.config,
        headers: body.headers,
        approvalPolicy: body.approval_policy,
        enabled: body.enabled,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toConnectorJson(created);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Patch(':connectorId')
  @TsExtension()
  @ApiOperation({
    operationId: 'update-connector',
    summary: 'Update a Connector',
    description:
      'Updates Connector configuration, approval policy (auto vs require_approval), enabled state, or encrypted authentication headers.',
  })
  @ApiParam({
    name: 'connectorId',
    description: 'Connector UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '770e8400-e29b-41d4-a716-446655440000',
  })
  @ApiOkResponse({ type: ConnectorResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async update(
    @CurrentPrincipal() principal: Principal,
    @Param() params: ConnectorIdParamDto,
    @Body() body: UpdateConnectorDto,
    @Req() req: Request,
  ): Promise<ConnectorJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const updated = await this.service.updateConnector({
        ownerId: parseOwnerId(principal.user_id),
        connectorId: params.connectorId,
        name: body.name,
        description: body.description,
        config: body.config,
        headers: body.headers,
        clearHeaders: body.clear_headers,
        approvalPolicy: body.approval_policy,
        enabled: body.enabled,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toConnectorJson(updated);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Delete(':connectorId')
  @TsExtension()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'delete-connector',
    summary: 'Delete a custom Connector',
    description:
      'Deletes a custom Connector owned by the authenticated principal. Built-in Connectors (C3 Workspace, Ops MCP Server) are protected.',
  })
  @ApiParam({
    name: 'connectorId',
    description: 'Connector UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '770e8400-e29b-41d4-a716-446655440000',
  })
  @ApiNoContentResponse({ description: 'Connector deleted successfully' })
  @ApiProblemResponses(HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  async remove(
    @CurrentPrincipal() principal: Principal,
    @Param() params: ConnectorIdParamDto,
    @Req() req: Request,
  ): Promise<void> {
    try {
      const cancellation = getRequestCancellation(req);
      await this.service.deleteConnector({
        ownerId: parseOwnerId(principal.user_id),
        connectorId: params.connectorId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Post(':connectorId/test')
  @TsExtension()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'test-connector',
    summary: 'Test Connector connectivity and discover tools',
    description:
      'Performs a live connection check against the Connector — probing C3 Workspace, discovering MCP tools over Streamable HTTP, or testing an SSRF-checked HTTP Webhook.',
  })
  @ApiParam({
    name: 'connectorId',
    description: 'Connector UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '770e8400-e29b-41d4-a716-446655440000',
  })
  @ApiOkResponse({ type: ConnectorTestResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async test(
    @CurrentPrincipal() principal: Principal,
    @Param() params: ConnectorIdParamDto,
    @Req() req: Request,
  ): Promise<ConnectorTestResultJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const result = await this.service.testConnector({
        ownerId: parseOwnerId(principal.user_id),
        connectorId: params.connectorId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toConnectorTestResultJson(result);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }
}
