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
  Put,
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

import type { Principal } from '../../../platform/auth/auth.types';
import { CurrentPrincipal, RequireBearerAuth } from '../../../platform/auth/bearer-auth.guard';
import { TsExtension } from '../../../platform/httpserver/api-surface';
import {
  internalServerProblem,
  ProblemDetailsException,
} from '../../../platform/httpserver/problem-details';
import { ApiProblemResponses } from '../../../platform/httpserver/problem-responses';
import { getRequestCancellation } from '../../../platform/httpserver/request-context';
import { APP_LOGGER_TOKEN, type AppLogger } from '../../../platform/logger/logger';
import { NoteDomainError, parseOwnerId } from '../../note/domain/note.model';
import {
  AgentHqDomainError,
  type AgentJson,
  type ConnectorJson,
  type OwnerLlmSettingsJson,
  toAgentJson,
  toConnectorJson,
  toOwnerLlmSettingsJson,
} from '../domain/agent-hq.model';
import { AgentHqService } from '../domain/agent-hq.service';

import {
  AgentIdParamDto,
  AgentListResponseDto,
  AgentResponseDto,
  AgentSkillParamDto,
  ConnectorListResponseDto,
  CreateAgentDto,
  OwnerLlmSettingsResponseDto,
  SetAgentSkillsDto,
  UpdateAgentDto,
  UpdateOwnerLlmSettingsDto,
} from './agent-hq.dto';

export function mapAgentHqDomainError(
  err: unknown,
  log: AppLogger | undefined,
): ProblemDetailsException {
  if (err instanceof ProblemDetailsException) {
    return err;
  }
  if (err instanceof NoteDomainError) {
    switch (err.kind) {
      case 'invalid_owner':
        return new ProblemDetailsException({
          status: HttpStatus.UNAUTHORIZED,
          detail: err.message,
        });
      case 'aborted':
        return new ProblemDetailsException({
          status: HttpStatus.SERVICE_UNAVAILABLE,
          detail: 'request timeout exceeded',
        });
      case 'not_found':
      case 'invalid_title':
      case 'invalid_body':
      case 'empty_update':
      case 'invalid_version':
      case 'invalid_import_batch':
      case 'conflict':
      case 'upstream_error':
        return internalServerProblem(log, err);
      default: {
        const _exhaustive: never = err.kind;
        return internalServerProblem(
          log,
          new Error(`unhandled note domain error: ${String(_exhaustive)}`),
        );
      }
    }
  }
  if (err instanceof AgentHqDomainError) {
    switch (err.kind) {
      case 'not_found':
        return new ProblemDetailsException({
          status: HttpStatus.NOT_FOUND,
          detail: err.message,
        });
      case 'handle_conflict':
      case 'starter_skill_protected':
        return new ProblemDetailsException({
          status: HttpStatus.CONFLICT,
          detail: err.message,
        });
      case 'invalid_handle':
      case 'invalid_field':
      case 'empty_update':
      case 'invalid_llm_settings':
        return new ProblemDetailsException({
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          detail: err.message,
        });
      case 'aborted':
        return new ProblemDetailsException({
          status: HttpStatus.SERVICE_UNAVAILABLE,
          detail: 'request timeout exceeded',
        });
      default: {
        const _exhaustive: never = err.kind;
        return internalServerProblem(
          log,
          new Error(`unhandled agent-hq domain error: ${String(_exhaustive)}`),
        );
      }
    }
  }
  return internalServerProblem(log, err);
}

/**
 * Owner-scoped Agent roster endpoints (C3 TS Extension — ADR 0007, ADR 0012).
 */
@ApiTags('Agent HQ')
@RequireBearerAuth()
@Controller('/api/v1/agents')
export class AgentsController {
  constructor(
    private readonly service: AgentHqService,
    @Optional()
    @Inject(APP_LOGGER_TOKEN)
    private readonly log?: AppLogger,
  ) {}

  @Get()
  @TsExtension()
  @ApiOperation({
    operationId: 'list-agents',
    summary: 'List Agents in the Owner workspace',
    description:
      'Idempotently seeds the four specialist Agents (@lead, @researcher, @builder, @reviewer), starter Skills, and built-in Connectors on first access, then returns all Agents belonging to the authenticated Owner.',
  })
  @ApiOkResponse({ type: AgentListResponseDto })
  async list(
    @CurrentPrincipal() principal: Principal,
    @Req() req: Request,
  ): Promise<{ items: AgentJson[] }> {
    try {
      const cancellation = getRequestCancellation(req);
      const agents = await this.service.listAgents({
        ownerId: parseOwnerId(principal.user_id),
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return { items: agents.map(toAgentJson) };
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Post()
  @TsExtension()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    operationId: 'create-agent',
    summary: 'Create a custom Agent',
    description:
      'Creates a new Owner-scoped Agent with a unique @handle, role, instructions, pixel avatar, and desk slot.',
  })
  @ApiCreatedResponse({ type: AgentResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  async create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateAgentDto,
    @Req() req: Request,
  ): Promise<AgentJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const created = await this.service.createAgent({
        ownerId: parseOwnerId(principal.user_id),
        handle: body.handle,
        name: body.name,
        role: body.role,
        instructions: body.instructions,
        avatarKey: body.avatar_key,
        deskSlot: body.desk_slot,
        skillIds: body.skill_ids,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toAgentJson(created);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Patch(':agentId')
  @TsExtension()
  @ApiOperation({
    operationId: 'update-agent',
    summary: 'Update an Agent',
    description:
      'Partially updates an Agent belonging to the authenticated Owner while enforcing per-Owner unique @handle constraints and optional persistent Skill equipping.',
  })
  @ApiParam({
    name: 'agentId',
    description: 'Agent UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiOkResponse({ type: AgentResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  async update(
    @CurrentPrincipal() principal: Principal,
    @Param() params: AgentIdParamDto,
    @Body() body: UpdateAgentDto,
    @Req() req: Request,
  ): Promise<AgentJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const updated = await this.service.updateAgent({
        ownerId: parseOwnerId(principal.user_id),
        agentId: params.agentId,
        handle: body.handle,
        name: body.name,
        role: body.role,
        instructions: body.instructions,
        avatarKey: body.avatar_key,
        deskSlot: body.desk_slot,
        skillIds: body.skill_ids,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toAgentJson(updated);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Put(':agentId/skills')
  @TsExtension()
  @ApiOperation({
    operationId: 'set-agent-skills',
    summary: 'Replace Skills equipped on an Agent',
    description:
      'Persistently sets the exact list of Owner-scoped Skills equipped onto an Agent so they augment prompt context and tool scoping in future runs.',
  })
  @ApiParam({
    name: 'agentId',
    description: 'Agent UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiOkResponse({ type: AgentResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async setSkills(
    @CurrentPrincipal() principal: Principal,
    @Param() params: AgentIdParamDto,
    @Body() body: SetAgentSkillsDto,
    @Req() req: Request,
  ): Promise<AgentJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const updated = await this.service.setAgentSkills({
        ownerId: parseOwnerId(principal.user_id),
        agentId: params.agentId,
        skillIds: body.skill_ids,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toAgentJson(updated);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Post(':agentId/skills/:skillId')
  @TsExtension()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'equip-agent-skill',
    summary: 'Equip a Skill onto an Agent',
    description:
      'Idempotently equips an Owner-scoped Skill onto an Agent so it persists across reloads and augments runs.',
  })
  @ApiParam({
    name: 'agentId',
    description: 'Agent UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiParam({
    name: 'skillId',
    description: 'Skill UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '660e8400-e29b-41d4-a716-446655440000',
  })
  @ApiOkResponse({ type: AgentResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async equipSkill(
    @CurrentPrincipal() principal: Principal,
    @Param() params: AgentSkillParamDto,
    @Req() req: Request,
  ): Promise<AgentJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const updated = await this.service.equipAgentSkill({
        ownerId: parseOwnerId(principal.user_id),
        agentId: params.agentId,
        skillId: params.skillId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toAgentJson(updated);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Delete(':agentId/skills/:skillId')
  @TsExtension()
  @ApiOperation({
    operationId: 'unequip-agent-skill',
    summary: 'Unequip a Skill from an Agent',
    description:
      'Idempotently removes an equipped Skill from an Agent and returns the updated Agent.',
  })
  @ApiParam({
    name: 'agentId',
    description: 'Agent UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiParam({
    name: 'skillId',
    description: 'Skill UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '660e8400-e29b-41d4-a716-446655440000',
  })
  @ApiOkResponse({ type: AgentResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async unequipSkill(
    @CurrentPrincipal() principal: Principal,
    @Param() params: AgentSkillParamDto,
    @Req() req: Request,
  ): Promise<AgentJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const updated = await this.service.unequipAgentSkill({
        ownerId: parseOwnerId(principal.user_id),
        agentId: params.agentId,
        skillId: params.skillId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toAgentJson(updated);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Delete(':agentId')
  @TsExtension()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'delete-agent',
    summary: 'Delete an Agent',
    description: 'Deletes an Agent owned by the authenticated principal.',
  })
  @ApiParam({
    name: 'agentId',
    description: 'Agent UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiNoContentResponse({ description: 'Agent deleted successfully' })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async remove(
    @CurrentPrincipal() principal: Principal,
    @Param() params: AgentIdParamDto,
    @Req() req: Request,
  ): Promise<void> {
    try {
      const cancellation = getRequestCancellation(req);
      await this.service.deleteAgent({
        ownerId: parseOwnerId(principal.user_id),
        agentId: params.agentId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }
}

/**
 * Owner-scoped Connector stations endpoints (C3 TS Extension — ADR 0007, ADR 0012).
 */
@ApiTags('Agent HQ')
@RequireBearerAuth()
@Controller('/api/v1/connectors')
export class ConnectorsController {
  constructor(
    private readonly service: AgentHqService,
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
}

/**
 * Owner-scoped LLM provider & BYOK settings endpoints (C3 TS Extension — ADR 0007, ADR 0012).
 */
@ApiTags('Agent HQ')
@RequireBearerAuth()
@Controller('/api/v1/agent-settings')
export class AgentSettingsController {
  constructor(
    private readonly service: AgentHqService,
    @Optional()
    @Inject(APP_LOGGER_TOKEN)
    private readonly log?: AppLogger,
  ) {}

  @Get('llm')
  @TsExtension()
  @ApiOperation({
    operationId: 'get-owner-llm-settings',
    summary: 'Get Owner LLM provider settings',
    description:
      'Returns the active LLM provider, base URL, model, and masked API key summary for the authenticated Owner without ever exposing plaintext secrets.',
  })
  @ApiOkResponse({ type: OwnerLlmSettingsResponseDto })
  async getLlm(
    @CurrentPrincipal() principal: Principal,
    @Req() req: Request,
  ): Promise<OwnerLlmSettingsJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const settings = await this.service.getOwnerLlmSettings({
        ownerId: parseOwnerId(principal.user_id),
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toOwnerLlmSettingsJson(settings);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Put('llm')
  @TsExtension()
  @ApiOperation({
    operationId: 'update-owner-llm-settings',
    summary: 'Update Owner LLM provider settings',
    description:
      'Switches between deterministic mock and OpenAI-compatible models and encrypts any supplied BYOK API key at rest using AES-256-GCM.',
  })
  @ApiOkResponse({ type: OwnerLlmSettingsResponseDto })
  async updateLlm(
    @CurrentPrincipal() principal: Principal,
    @Body() body: UpdateOwnerLlmSettingsDto,
    @Req() req: Request,
  ): Promise<OwnerLlmSettingsJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const saved = await this.service.updateOwnerLlmSettings({
        ownerId: parseOwnerId(principal.user_id),
        provider: body.provider,
        baseUrl: body.base_url,
        model: body.model,
        apiKey: body.api_key,
        clearApiKey: body.clear_api_key,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toOwnerLlmSettingsJson(saved);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }
}
