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
  Post,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiExtraModels,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';

import type { Principal } from '../../../platform/auth/auth.types';
import { CurrentPrincipal, RequireBearerAuth } from '../../../platform/auth/bearer-auth.guard';
import { TsExtension } from '../../../platform/httpserver/api-surface';
import { ApiProblemResponses } from '../../../platform/httpserver/problem-responses';
import {
  disableRequestWriteTimeout,
  getRequestCancellation,
} from '../../../platform/httpserver/request-context';
import { APP_LOGGER_TOKEN, type AppLogger } from '../../../platform/logger/logger';
import { formatRfc3339Utc } from '../../../platform/pagination/pagination';
import { type OwnerId, parseOwnerId } from '../../note/domain/note.model';
import {
  type AgentMessageJson,
  type AgentRunDetailJson,
  type AgentRunEvent,
  type AgentRunJson,
  type AgentThreadDetailJson,
  type AgentThreadJson,
  isTerminalAgentRunEvent,
  isTerminalRunStatus,
  toAgentMessageJson,
  toAgentRunDetailJson,
  toAgentRunJson,
  toAgentThreadDetailJson,
  toAgentThreadJson,
} from '../domain/agent-orchestration.model';
import { AgentOrchestrationService } from '../domain/agent-orchestration.service';

import { mapAgentHqDomainError } from './agent-hq.controllers';
import {
  AgentRunDetailResponseDto,
  AgentRunEventDto,
  AgentRunIdParamDto,
  AgentRunResponseDto,
  AgentThreadDetailResponseDto,
  AgentThreadIdParamDto,
  AgentThreadListResponseDto,
  AgentThreadResponseDto,
  CreateAgentThreadDto,
  StartAgentRunDto,
  StartAgentRunResponseDto,
} from './agent-orchestration.dto';

const SSE_HEARTBEAT_INTERVAL_MS = 25_000;

function formatSseFrame(event: AgentRunEvent): string {
  return `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * Owner-scoped Agent Thread endpoints (C3 TS Extension — ADR 0007, ADR 0012).
 */
@ApiTags('Agent HQ')
@RequireBearerAuth()
@Controller('/api/v1/agent-threads')
export class AgentThreadsController {
  constructor(
    private readonly orchestration: AgentOrchestrationService,
    @Optional()
    @Inject(APP_LOGGER_TOKEN)
    private readonly log?: AppLogger,
  ) {}

  @Get()
  @TsExtension()
  @ApiOperation({
    operationId: 'list-agent-threads',
    summary: 'List Agent Threads for the authenticated Owner',
    description:
      'Returns all persistent multi-agent conversation threads belonging to the authenticated Owner, ordered most recently active first.',
  })
  @ApiOkResponse({ type: AgentThreadListResponseDto })
  async list(
    @CurrentPrincipal() principal: Principal,
    @Req() req: Request,
  ): Promise<{ items: AgentThreadJson[] }> {
    try {
      const cancellation = getRequestCancellation(req);
      const threads = await this.orchestration.listThreads({
        ownerId: parseOwnerId(principal.user_id),
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return { items: threads.map(toAgentThreadJson) };
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Post()
  @TsExtension()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    operationId: 'create-agent-thread',
    summary: 'Create a new Agent Thread',
    description: 'Creates a persistent Owner-scoped Agent Thread for multi-agent Mission Chat.',
  })
  @ApiCreatedResponse({ type: AgentThreadResponseDto })
  async create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateAgentThreadDto,
    @Req() req: Request,
  ): Promise<AgentThreadJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const thread = await this.orchestration.createThread({
        ownerId: parseOwnerId(principal.user_id),
        title: body.title,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toAgentThreadJson(thread);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Get(':threadId')
  @TsExtension()
  @ApiOperation({
    operationId: 'get-agent-thread',
    summary: 'Get an Agent Thread with messages and latest run trace',
    description:
      'Hydrates an Agent Thread belonging to the authenticated Owner including all messages, runs, and the latest run steps, Sub-Agent Spans, and Tool Approvals.',
  })
  @ApiParam({
    name: 'threadId',
    description: 'Agent Thread UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiOkResponse({ type: AgentThreadDetailResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async getById(
    @CurrentPrincipal() principal: Principal,
    @Param() params: AgentThreadIdParamDto,
    @Req() req: Request,
  ): Promise<AgentThreadDetailJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const detail = await this.orchestration.getThreadDetail({
        ownerId: parseOwnerId(principal.user_id),
        threadId: params.threadId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toAgentThreadDetailJson(detail);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Delete(':threadId')
  @TsExtension()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'delete-agent-thread',
    summary: 'Delete an Agent Thread',
    description:
      'Cancels any active Agent Run in the thread and deletes the thread with all associated messages, runs, steps, and Sub-Agent Spans.',
  })
  @ApiParam({
    name: 'threadId',
    description: 'Agent Thread UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiNoContentResponse({ description: 'Agent Thread deleted successfully' })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async remove(
    @CurrentPrincipal() principal: Principal,
    @Param() params: AgentThreadIdParamDto,
    @Req() req: Request,
  ): Promise<void> {
    try {
      const cancellation = getRequestCancellation(req);
      await this.orchestration.deleteThread({
        ownerId: parseOwnerId(principal.user_id),
        threadId: params.threadId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Post(':threadId/runs')
  @TsExtension()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    operationId: 'start-agent-run',
    summary: 'Send an Owner message and start an Agent Run',
    description:
      'Persists the Owner message into the Agent Thread and launches an orchestrated multi-agent run supporting @mention Agent Handoffs, parallel Sub-Agents, and configurable guardrails.',
  })
  @ApiParam({
    name: 'threadId',
    description: 'Agent Thread UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiCreatedResponse({ type: StartAgentRunResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async startRun(
    @CurrentPrincipal() principal: Principal,
    @Param() params: AgentThreadIdParamDto,
    @Body() body: StartAgentRunDto,
    @Req() req: Request,
  ): Promise<{ run: AgentRunJson; owner_message: AgentMessageJson }> {
    try {
      const cancellation = getRequestCancellation(req);
      const started = await this.orchestration.startRun({
        ownerId: parseOwnerId(principal.user_id),
        threadId: params.threadId,
        content: body.content,
        targetAgentHandle: body.target_agent_handle,
        skillHandles: body.skill_handles,
        maxHops: body.max_hops,
        maxSteps: body.max_steps,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return {
        run: toAgentRunJson(started.run),
        owner_message: toAgentMessageJson(started.ownerMessage),
      };
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }
}

/**
 * Owner-scoped Agent Run hydration, live cancellation, and SSE streaming endpoints
 * (C3 TS Extension — ADR 0007, ADR 0009, ADR 0012).
 */
@ApiTags('Agent HQ')
@ApiExtraModels(AgentRunEventDto)
@RequireBearerAuth()
@Controller('/api/v1/agent-runs')
export class AgentRunsController {
  constructor(
    private readonly orchestration: AgentOrchestrationService,
    @Optional()
    @Inject(APP_LOGGER_TOKEN)
    private readonly log?: AppLogger,
  ) {}

  @Get(':runId')
  @TsExtension()
  @ApiOperation({
    operationId: 'get-agent-run',
    summary: 'Hydrate full Agent Run state and trace',
    description:
      'Returns the Agent Run along with all messages, ordered steps, Sub-Agent Spans, and Tool Approvals for reload or reconnect hydration.',
  })
  @ApiParam({
    name: 'runId',
    description: 'Agent Run UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '660e8400-e29b-41d4-a716-446655440000',
  })
  @ApiOkResponse({ type: AgentRunDetailResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async getRun(
    @CurrentPrincipal() principal: Principal,
    @Param() params: AgentRunIdParamDto,
    @Req() req: Request,
  ): Promise<AgentRunDetailJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const detail = await this.orchestration.getRunDetail({
        ownerId: parseOwnerId(principal.user_id),
        runId: params.runId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toAgentRunDetailJson(detail);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Post(':runId/cancel')
  @TsExtension()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'cancel-agent-run',
    summary: 'Cancel an active Agent Run',
    description:
      'Cooperatively aborts an active Agent Run and any in-flight Sub-Agents, emitting a terminal run_cancelled SSE event.',
  })
  @ApiParam({
    name: 'runId',
    description: 'Agent Run UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '660e8400-e29b-41d4-a716-446655440000',
  })
  @ApiOkResponse({ type: AgentRunResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async cancelRun(
    @CurrentPrincipal() principal: Principal,
    @Param() params: AgentRunIdParamDto,
    @Req() req: Request,
  ): Promise<AgentRunJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const cancelled = await this.orchestration.cancelRun({
        ownerId: parseOwnerId(principal.user_id),
        runId: params.runId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toAgentRunJson(cancelled);
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }
  }

  @Get(':runId/events')
  @TsExtension()
  @ApiOperation({
    operationId: 'stream-agent-run-events',
    summary: 'Stream live Agent Run events (Server-Sent Events)',
    description:
      'Streams token deltas, agent state updates, @mention Agent Handoffs, Sub-Agent Spans, execution steps, Tool Approvals, and terminal run outcomes over SSE (ADR 0009). Replays buffered events or emits persisted terminal state on reconnect.',
  })
  @ApiParam({
    name: 'runId',
    description: 'Agent Run UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '660e8400-e29b-41d4-a716-446655440000',
  })
  @ApiOkResponse({
    description: 'Server-Sent Events stream for the requested Owner-scoped Agent Run',
    content: {
      'text/event-stream': {
        schema: { $ref: getSchemaPath(AgentRunEventDto) },
      },
    },
  })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async streamEvents(
    @CurrentPrincipal() principal: Principal,
    @Param() params: AgentRunIdParamDto,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const cancellation = getRequestCancellation(req);

    let ownerId: OwnerId;
    let detail;
    try {
      ownerId = parseOwnerId(principal.user_id);
      detail = await this.orchestration.getRunDetail({
        ownerId,
        runId: params.runId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
    } catch (err) {
      throw mapAgentHqDomainError(err, this.log);
    }

    // Long-lived SSE streams must outlive the per-response WRITE_TIMEOUT deadline (ADR 0009).
    disableRequestWriteTimeout(req);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.status(HttpStatus.OK);

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    res.flushHeaders();
    res.write(': connected\n\n');

    const eventBus = this.orchestration.getEventBus();
    const buffered = eventBus.getBufferedEvents(ownerId, params.runId);
    let lastSentSeq = 0;
    let sawTerminal = false;

    for (const event of buffered) {
      if (res.destroyed || res.writableEnded) {
        return;
      }
      res.write(formatSseFrame(event));
      lastSentSeq = Math.max(lastSentSeq, event.seq);
      if (isTerminalAgentRunEvent(event)) {
        sawTerminal = true;
      }
    }

    if (sawTerminal) {
      if (!res.destroyed && !res.writableEnded) {
        res.end();
      }
      return;
    }

    // If no buffered terminal event exists (e.g., server restarted or historical run),
    // synthesize the terminal event from persisted DB state so the stream never hangs.
    if (isTerminalRunStatus(detail.run.status)) {
      const runJson = toAgentRunJson(detail.run);
      const timestamp = formatRfc3339Utc(
        detail.run.completedAtIso ?? detail.run.completedAt ?? detail.run.updatedAt,
      );
      const seq = lastSentSeq + 1;
      let terminalEvent: AgentRunEvent;
      if (detail.run.status === 'completed') {
        terminalEvent = {
          seq,
          run_id: detail.run.id,
          thread_id: detail.run.threadId,
          timestamp,
          type: 'run_completed',
          run: runJson,
        };
      } else if (detail.run.status === 'cancelled') {
        terminalEvent = {
          seq,
          run_id: detail.run.id,
          thread_id: detail.run.threadId,
          timestamp,
          type: 'run_cancelled',
          run: runJson,
          reason: detail.run.errorMessage || 'Cancelled',
        };
      } else {
        terminalEvent = {
          seq,
          run_id: detail.run.id,
          thread_id: detail.run.threadId,
          timestamp,
          type: 'run_failed',
          run: runJson,
          error_message: detail.run.errorMessage || 'Run failed',
          guardrail_triggered: detail.run.errorMessage.startsWith('Guardrail'),
        };
      }
      if (!res.destroyed && !res.writableEnded) {
        res.write(formatSseFrame(terminalEvent));
        res.end();
      }
      return;
    }

    let closed = false;
    let unsubscribe: (() => void) | undefined;

    const cleanup = (): void => {
      if (closed) {
        return;
      }
      closed = true;
      clearInterval(heartbeat);
      unsubscribe?.();
      req.off('close', cleanup);
      res.off('close', cleanup);
      res.off('error', cleanup);
      cancellation.signal?.removeEventListener('abort', cleanup);
      if (!res.destroyed && !res.writableEnded) {
        res.end();
      }
    };

    const heartbeat = setInterval(() => {
      if (closed || res.destroyed || res.writableEnded) {
        cleanup();
        return;
      }
      res.write(': keep-alive\n\n');
    }, SSE_HEARTBEAT_INTERVAL_MS);
    heartbeat.unref?.();

    unsubscribe = eventBus.subscribe(ownerId, params.runId, {
      onEvent: (event) => {
        if (closed || res.destroyed || res.writableEnded) {
          cleanup();
          return;
        }
        if (event.seq <= lastSentSeq) {
          return;
        }
        lastSentSeq = event.seq;
        res.write(formatSseFrame(event));
        if (isTerminalAgentRunEvent(event)) {
          cleanup();
        }
      },
      onClose: cleanup,
    });

    // Catch any events published in the tiny window between initial buffer read and subscribe.
    const caughtUp = eventBus.getBufferedEvents(ownerId, params.runId, lastSentSeq);
    for (const event of caughtUp) {
      if (closed || res.destroyed || res.writableEnded) {
        cleanup();
        return;
      }
      lastSentSeq = event.seq;
      res.write(formatSseFrame(event));
      if (isTerminalAgentRunEvent(event)) {
        cleanup();
        return;
      }
    }

    req.once('close', cleanup);
    res.once('close', cleanup);
    res.once('error', cleanup);
    cancellation.signal?.addEventListener('abort', cleanup, { once: true });

    if (cancellation.signal?.aborted || res.destroyed || res.writableEnded) {
      cleanup();
    }
  }
}
