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

import type { Principal } from '../../../platform/auth/auth.types';
import { CurrentPrincipal, RequireBearerAuth } from '../../../platform/auth/bearer-auth.guard';
import { TsExtension } from '../../../platform/httpserver/api-surface';
import { ApiProblemResponses } from '../../../platform/httpserver/problem-responses';
import { getRequestCancellation } from '../../../platform/httpserver/request-context';
import { APP_LOGGER_TOKEN, type AppLogger } from '../../../platform/logger/logger';
import { parseOwnerId } from '../../note/domain/note.model';
import type { SkillJson } from '../domain/agent-hq.model';
import { AgentHqService } from '../domain/agent-hq.service';
import { toSkillJson } from '../domain/skill-document';

import { mapAgentHqDomainError } from './agent-hq.controllers';
import {
  CreateSkillDto,
  SkillIdParamDto,
  SkillListResponseDto,
  SkillResponseDto,
  UpdateSkillDto,
} from './skill.dto';

/**
 * Owner-scoped `SKILL.md` Skill Registry endpoints (C3 TS Extension — ADR 0007, ADR 0012).
 */
@ApiTags('Agent HQ')
@RequireBearerAuth()
@Controller('/api/v1/skills')
export class SkillsController {
  constructor(
    private readonly service: AgentHqService,
    @Optional()
    @Inject(APP_LOGGER_TOKEN)
    private readonly log?: AppLogger,
  ) {}

  @Get()
  @TsExtension()
  @ApiOperation({
    operationId: 'list-skills',
    summary: 'List Skills in the Owner workspace',
    description:
      'Idempotently seeds curated starter Skills on first access and returns all SKILL.md bundles belonging to the authenticated Owner.',
  })
  @ApiOkResponse({ type: SkillListResponseDto })
  async list(
    @CurrentPrincipal() principal: Principal,
    @Req() req: Request,
  ): Promise<{ items: SkillJson[] }> {
    try {
      const cancellation = getRequestCancellation(req);
      const skills = await this.service.listSkills({
        ownerId: parseOwnerId(principal.user_id),
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return { items: skills.map(toSkillJson) };
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Post()
  @TsExtension()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    operationId: 'create-skill',
    summary: 'Create a custom SKILL.md Skill',
    description:
      'Validates and stores a new Owner-scoped Skill submitted either as a raw SKILL.md document with YAML frontmatter or as structured fields.',
  })
  @ApiCreatedResponse({ type: SkillResponseDto })
  @ApiProblemResponses(HttpStatus.CONFLICT)
  async create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateSkillDto,
    @Req() req: Request,
  ): Promise<SkillJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const created = await this.service.createSkill({
        ownerId: parseOwnerId(principal.user_id),
        skillMd: body.skill_md,
        handle: body.handle,
        name: body.name,
        description: body.description,
        instructions: body.instructions,
        allowedConnectors: body.allowed_connectors,
        allowedTools: body.allowed_tools,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toSkillJson(created);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Get(':skillId')
  @TsExtension()
  @ApiOperation({
    operationId: 'get-skill',
    summary: 'Get a Skill by UUID',
    description:
      'Returns the full SKILL.md document, structured frontmatter fields, allowed connectors/tools, and equipped Agent IDs for an Owner-scoped Skill.',
  })
  @ApiParam({
    name: 'skillId',
    description: 'Skill UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '660e8400-e29b-41d4-a716-446655440000',
  })
  @ApiOkResponse({ type: SkillResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async getById(
    @CurrentPrincipal() principal: Principal,
    @Param() params: SkillIdParamDto,
    @Req() req: Request,
  ): Promise<SkillJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const skill = await this.service.getSkill({
        ownerId: parseOwnerId(principal.user_id),
        skillId: params.skillId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toSkillJson(skill);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Patch(':skillId')
  @TsExtension()
  @ApiOperation({
    operationId: 'update-skill',
    summary: 'Update a Skill',
    description:
      'Updates a custom or starter Skill from a validated SKILL.md document or structured fields while enforcing unique per-Owner handles.',
  })
  @ApiParam({
    name: 'skillId',
    description: 'Skill UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '660e8400-e29b-41d4-a716-446655440000',
  })
  @ApiOkResponse({ type: SkillResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  async update(
    @CurrentPrincipal() principal: Principal,
    @Param() params: SkillIdParamDto,
    @Body() body: UpdateSkillDto,
    @Req() req: Request,
  ): Promise<SkillJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const updated = await this.service.updateSkill({
        ownerId: parseOwnerId(principal.user_id),
        skillId: params.skillId,
        skillMd: body.skill_md,
        handle: body.handle,
        name: body.name,
        description: body.description,
        instructions: body.instructions,
        allowedConnectors: body.allowed_connectors,
        allowedTools: body.allowed_tools,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toSkillJson(updated);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Delete(':skillId')
  @TsExtension()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'delete-skill',
    summary: 'Delete a custom Skill',
    description:
      'Deletes a custom Skill belonging to the authenticated Owner and unequips it from Agents. Curated starter Skills are protected and return 409 Conflict.',
  })
  @ApiParam({
    name: 'skillId',
    description: 'Skill UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '660e8400-e29b-41d4-a716-446655440000',
  })
  @ApiNoContentResponse({ description: 'Custom Skill deleted successfully' })
  @ApiProblemResponses(HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  async remove(
    @CurrentPrincipal() principal: Principal,
    @Param() params: SkillIdParamDto,
    @Req() req: Request,
  ): Promise<void> {
    try {
      const cancellation = getRequestCancellation(req);
      await this.service.deleteSkill({
        ownerId: parseOwnerId(principal.user_id),
        skillId: params.skillId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Post(':skillId/reset')
  @TsExtension()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'reset-skill',
    summary: 'Reset a curated starter Skill to defaults',
    description:
      'Restores a curated starter Skill (deep-research, architecture-review, note-synthesizer, incident-triage) back to its built-in SKILL.md blueprint.',
  })
  @ApiParam({
    name: 'skillId',
    description: 'Starter Skill UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '660e8400-e29b-41d4-a716-446655440000',
  })
  @ApiOkResponse({ type: SkillResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async reset(
    @CurrentPrincipal() principal: Principal,
    @Param() params: SkillIdParamDto,
    @Req() req: Request,
  ): Promise<SkillJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const restored = await this.service.resetStarterSkill({
        ownerId: parseOwnerId(principal.user_id),
        skillId: params.skillId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toSkillJson(restored);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }
}
