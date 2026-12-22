import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Optional,
  Param,
  Post,
  Query,
  Req,
  UseInterceptors,
} from '@nestjs/common';
import { ApiHeader, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

import type { Principal } from '../../../platform/auth/auth.types';
import { CurrentPrincipal, RequireBearerAuth } from '../../../platform/auth/bearer-auth.guard';
import { TsExtension } from '../../../platform/httpserver/api-surface';
import { ApiProblemResponses } from '../../../platform/httpserver/problem-responses';
import { getRequestCancellation } from '../../../platform/httpserver/request-context';
import {
  IdempotencyInterceptor,
  normalizeIdempotencyKey,
} from '../../../platform/idempotency/idempotency.interceptor';
import { IDEMPOTENCY_HEADER_NAME } from '../../../platform/idempotency/idempotency.types';
import { APP_LOGGER_TOKEN, type AppLogger } from '../../../platform/logger/logger';
import { countCodePoints, parseOwnerId } from '../../note/domain/note.model';
import { MissingIdempotencyKeyError } from '../domain/agent-hq.model';
import {
  isAgentRunId,
  isToolApprovalId,
  TOOL_APPROVAL_STATUSES,
  type ToolApprovalJson,
  toToolApprovalJson,
} from '../domain/agent-orchestration.model';
import { AgentOrchestrationService } from '../domain/agent-orchestration.service';

import { mapAgentHqDomainError } from './agent-hq.controllers';
import { ToolApprovalResponseDto, toolApprovalResponseSchema } from './agent-orchestration.dto';

const MAX_DECISION_NOTE_RUNES = 500;

export const toolApprovalIdParamSchema = z.object({
  approvalId: z.uuid().refine(isToolApprovalId, { error: 'Invalid UUID' }).meta({
    description: 'Tool Approval UUID',
    example: '880e8400-e29b-41d4-a716-446655440000',
  }),
});

export class ToolApprovalIdParamDto extends createZodDto(toolApprovalIdParamSchema) {}

export const listToolApprovalsQuerySchema = z.object({
  run_id: z.uuid().refine(isAgentRunId, { error: 'Invalid run_id UUID' }).optional().meta({
    description: 'Optional Agent Run UUID filter',
  }),
  status: z.enum(TOOL_APPROVAL_STATUSES).optional().meta({
    description: 'Optional status filter (pending, approved, or rejected)',
  }),
});

export class ListToolApprovalsQueryDto extends createZodDto(listToolApprovalsQuerySchema) {}

export const decideToolApprovalBodySchema = z.strictObject({
  note: z
    .string()
    .refine((v) => countCodePoints(v.trim()) <= MAX_DECISION_NOTE_RUNES, {
      error: `Decision note must be at most ${MAX_DECISION_NOTE_RUNES} characters`,
    })
    .optional()
    .meta({
      description: 'Optional Owner decision note recorded on the Tool Approval',
      example: 'Approved after verifying target Note title.',
      maxLength: MAX_DECISION_NOTE_RUNES,
    }),
});

export class DecideToolApprovalDto extends createZodDto(decideToolApprovalBodySchema) {}

export const toolApprovalListResponseSchema = z.object({
  items: z.array(toolApprovalResponseSchema).meta({
    description: 'Owner-scoped Tool Approvals ordered newest first',
  }),
});

export class ToolApprovalListResponseDto extends createZodDto(toolApprovalListResponseSchema) {}

/**
 * Owner-scoped HITL Tool Approval endpoints protected by required `Idempotency-Key`
 * deduplication (C3 TS Extension — ADR 0007, ADR 0012).
 */
@ApiTags('Agent HQ')
@RequireBearerAuth()
@UseInterceptors(IdempotencyInterceptor)
@Controller('/api/v1/tool-approvals')
export class ToolApprovalsController {
  constructor(
    private readonly orchestration: AgentOrchestrationService,
    @Optional()
    @Inject(APP_LOGGER_TOKEN)
    private readonly log?: AppLogger,
  ) {}

  @Get()
  @TsExtension()
  @ApiOperation({
    operationId: 'list-tool-approvals',
    summary: 'List Tool Approvals for the authenticated Owner',
    description:
      'Returns Owner-scoped HITL Tool Approvals, optionally filtered by Agent Run or approval status.',
  })
  @ApiOkResponse({ type: ToolApprovalListResponseDto })
  async list(
    @CurrentPrincipal() principal: Principal,
    @Query() query: ListToolApprovalsQueryDto,
    @Req() req: Request,
  ): Promise<{ items: ToolApprovalJson[] }> {
    try {
      const cancellation = getRequestCancellation(req);
      const approvals = await this.orchestration.listToolApprovals({
        ownerId: parseOwnerId(principal.user_id),
        runId: query.run_id,
        status: query.status,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return { items: approvals.map(toToolApprovalJson) };
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Post(':approvalId/approve')
  @TsExtension()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'approve-tool-approval',
    summary: 'Approve a pending Tool Approval and resume the Agent Run',
    description:
      'Requires an Idempotency-Key header. Executes the approved Connector tool call once, replays the exact decision on duplicate Idempotency-Key retries, emits approval_resolved and tool_call SSE events, and resumes the Agent Run to completion.',
  })
  @ApiParam({
    name: 'approvalId',
    description: 'Tool Approval UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '880e8400-e29b-41d4-a716-446655440000',
  })
  @ApiHeader({
    name: IDEMPOTENCY_HEADER_NAME,
    required: true,
    description: 'Required idempotency key preventing duplicate tool execution on retries.',
    schema: { type: 'string', minLength: 1, maxLength: 128 },
  })
  @ApiOkResponse({ type: ToolApprovalResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async approve(
    @CurrentPrincipal() principal: Principal,
    @Param() params: ToolApprovalIdParamDto,
    @Body() body: DecideToolApprovalDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<ToolApprovalJson> {
    try {
      if (normalizeIdempotencyKey(idempotencyKey) === '') {
        throw new MissingIdempotencyKeyError();
      }
      const cancellation = getRequestCancellation(req);
      const resolved = await this.orchestration.approveToolApproval({
        ownerId: parseOwnerId(principal.user_id),
        approvalId: params.approvalId,
        note: body.note,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toToolApprovalJson(resolved);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Post(':approvalId/reject')
  @TsExtension()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'reject-tool-approval',
    summary: 'Reject a pending Tool Approval and resume the Agent Run gracefully',
    description:
      'Requires an Idempotency-Key header. Declines the pending Connector tool call without executing it, replays the exact decision on duplicate Idempotency-Key retries, emits approval_resolved over SSE, and resumes the Agent Run so the Agent responds gracefully.',
  })
  @ApiParam({
    name: 'approvalId',
    description: 'Tool Approval UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '880e8400-e29b-41d4-a716-446655440000',
  })
  @ApiHeader({
    name: IDEMPOTENCY_HEADER_NAME,
    required: true,
    description: 'Required idempotency key preventing duplicate approval decisions on retries.',
    schema: { type: 'string', minLength: 1, maxLength: 128 },
  })
  @ApiOkResponse({ type: ToolApprovalResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async reject(
    @CurrentPrincipal() principal: Principal,
    @Param() params: ToolApprovalIdParamDto,
    @Body() body: DecideToolApprovalDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<ToolApprovalJson> {
    try {
      if (normalizeIdempotencyKey(idempotencyKey) === '') {
        throw new MissingIdempotencyKeyError();
      }
      const cancellation = getRequestCancellation(req);
      const resolved = await this.orchestration.rejectToolApproval({
        ownerId: parseOwnerId(principal.user_id),
        approvalId: params.approvalId,
        note: body.note,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toToolApprovalJson(resolved);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }
}
