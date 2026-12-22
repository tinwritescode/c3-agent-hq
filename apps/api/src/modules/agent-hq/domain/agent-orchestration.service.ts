import { randomUUID } from 'node:crypto';

import type { AppLogger } from '../../../platform/logger/logger';
import { formatRfc3339Utc } from '../../../platform/pagination/pagination';
import type { OwnerId } from '../../note/domain/note.model';

import {
  type AgentHqCancellation,
  type AgentRecord,
  type ConnectorKind,
  normalizeAgentHandle,
  type SkillRecord,
} from './agent-hq.model';
import type { AgentHqRepository } from './agent-hq.repository';
import { SEED_AGENTS, SEED_CONNECTORS, SEED_SKILLS } from './agent-hq.seed';
import type { DefaultLlmConfig } from './agent-hq.service';
import {
  type AgentMessageRecord,
  type AgentRunDetailRecord,
  type AgentRunEvent,
  type AgentRunEventPayload,
  type AgentRunId,
  type AgentRunRecord,
  type AgentRunStepRecord,
  type AgentThreadDetailRecord,
  type AgentThreadId,
  type AgentThreadRecord,
  deriveThreadTitleFromMessage,
  isTerminalRunStatus,
  parseAgentMessageId,
  parseAgentRunId,
  parseAgentRunStepId,
  parseAgentThreadId,
  parseSubAgentSpanId,
  type SubAgentSpanRecord,
  toAgentMessageJson,
  toAgentRunJson,
  toAgentRunStepJson,
  toSubAgentSpanJson,
  toToolApprovalJson,
  type ToolApprovalId,
  type ToolApprovalRecord,
  type ToolApprovalStatus,
  validateMaxHops,
  validateMaxSteps,
  validateMessageContent,
  validateThreadTitle,
} from './agent-orchestration.model';
import type { AgentRunEventBus } from './agent-run-event.bus';
import type {
  LlmChatMessage,
  LlmProviderPort,
  LlmResolvedConfig,
  LlmSubAgentFinding,
  LlmToolCallRequest,
  LlmToolDefinition,
  LlmToolResultSummary,
} from './llm-provider.port';
import { detectImplicitHandoff, parseAgentMentions, parseSkillInvocations } from './mention-parser';
import type { SecretVault } from './secret-vault';
import {
  filterToolsBySkillScope,
  isToolAllowedBySkillScope,
  resolveEffectiveSkillScope,
} from './skill-document';

/**
 * Extension seam for Skill context & tool-scope injection (#4).
 */
export interface SkillContextResolver {
  resolveActiveSkills(params: {
    readonly agent: AgentRecord;
    readonly allSkills: readonly SkillRecord[];
    readonly invokedSkillHandles: readonly string[];
  }): readonly SkillRecord[];
}

export const defaultSkillContextResolver: SkillContextResolver = {
  resolveActiveSkills({ agent, allSkills, invokedSkillHandles }) {
    const wanted = new Set<string>([
      ...agent.skillHandles.map((h) => h.toLowerCase()),
      ...invokedSkillHandles.map((h) => h.toLowerCase()),
    ]);
    return allSkills.filter((skill) => wanted.has(String(skill.handle).toLowerCase()));
  },
};

/**
 * Extension seam for Connector tool execution & HITL Tool Approval pause/resume (#5).
 */
export interface ToolExecutionContext {
  readonly ownerId: OwnerId;
  readonly runId: AgentRunId;
  readonly agent: AgentRecord;
  readonly activeSkills: readonly SkillRecord[];
  readonly toolCall: LlmToolCallRequest;
  readonly signal: AbortSignal;
}

export type ToolExecutionOutcome =
  | {
      readonly status: 'completed';
      readonly connectorSlug: string;
      readonly connectorKind?: ConnectorKind | undefined;
      readonly connectorId: string | null;
      readonly output: Readonly<Record<string, unknown>>;
      readonly summary: string;
    }
  | {
      readonly status: 'awaiting_approval';
      readonly connectorSlug: string;
      readonly connectorKind?: ConnectorKind | undefined;
      readonly connectorId: string | null;
      readonly approval: ToolApprovalRecord;
      readonly summary: string;
    }
  | {
      readonly status: 'failed';
      readonly connectorSlug: string;
      readonly connectorKind?: ConnectorKind | undefined;
      readonly connectorId: string | null;
      readonly errorMessage: string;
    };

export interface ApprovedToolExecutionResult {
  readonly ok: boolean;
  readonly output: Readonly<Record<string, unknown>>;
  readonly summary: string;
  readonly errorMessage?: string | undefined;
}

export interface ToolExecutionPort {
  listAvailableTools(params: {
    readonly ownerId: OwnerId;
    readonly agent: AgentRecord;
    readonly activeSkills: readonly SkillRecord[];
  }): Promise<readonly LlmToolDefinition[]>;
  executeToolCall(ctx: ToolExecutionContext): Promise<ToolExecutionOutcome>;
  executeApprovedToolCall(params: {
    readonly ownerId: OwnerId;
    readonly approval: ToolApprovalRecord;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ApprovedToolExecutionResult>;
}

export interface AgentOrchestrationServiceDeps {
  readonly repo: AgentHqRepository;
  readonly vault: SecretVault;
  readonly defaultLlm: DefaultLlmConfig;
  readonly llmProvider: LlmProviderPort;
  readonly eventBus: AgentRunEventBus;
  readonly log: AppLogger;
  readonly skillResolver?: SkillContextResolver | undefined;
  readonly toolExecutor?: ToolExecutionPort | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface CreateThreadCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly title?: string | undefined;
}

export interface GetThreadCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly threadId: AgentThreadId;
}

export interface DeleteThreadCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly threadId: AgentThreadId;
}

export interface StartAgentRunCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly threadId: AgentThreadId;
  readonly content: string;
  readonly targetAgentHandle?: string | undefined;
  readonly skillHandles?: readonly string[] | undefined;
  readonly maxHops?: number | undefined;
  readonly maxSteps?: number | undefined;
}

export interface StartAgentRunResult {
  readonly run: AgentRunRecord;
  readonly ownerMessage: AgentMessageRecord;
}

export interface GetAgentRunCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly runId: AgentRunId;
}

export interface CancelAgentRunCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly runId: AgentRunId;
  readonly reason?: string | undefined;
}

export interface ListToolApprovalsCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly runId?: AgentRunId | undefined;
  readonly status?: ToolApprovalStatus | undefined;
}

export interface DecideToolApprovalCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly approvalId: ToolApprovalId;
  readonly note?: string | undefined;
}

interface ActiveRunState {
  readonly ownerId: OwnerId;
  readonly threadId: AgentThreadId;
  readonly controller: AbortController;
  cancelReason: string | undefined;
  readonly completion: Promise<void>;
}

function isAbortError(err: unknown): boolean {
  if (err instanceof Error) {
    return err.name === 'AbortError' || err.message.toLowerCase().includes('abort');
  }
  return false;
}

/**
 * Domain-owned multi-agent orchestration engine driving Agent Threads, Agent Runs,
 * Owner-to-Agent and Agent-to-Agent `@mention` Agent Handoffs, parallel ephemeral
 * Sub-Agent fan-out, deterministic guardrails, and live SSE streaming.
 */
export class AgentOrchestrationService {
  private readonly repo: AgentHqRepository;
  private readonly vault: SecretVault;
  private readonly defaultLlm: DefaultLlmConfig;
  private readonly llmProvider: LlmProviderPort;
  private readonly eventBus: AgentRunEventBus;
  private readonly log: AppLogger;
  private readonly skillResolver: SkillContextResolver;
  private readonly toolExecutor: ToolExecutionPort | undefined;
  private readonly now: () => Date;
  private readonly activeRuns = new Map<AgentRunId, ActiveRunState>();

  constructor(deps: AgentOrchestrationServiceDeps) {
    this.repo = deps.repo;
    this.vault = deps.vault;
    this.defaultLlm = deps.defaultLlm;
    this.llmProvider = deps.llmProvider;
    this.eventBus = deps.eventBus;
    this.log = deps.log;
    this.skillResolver = deps.skillResolver ?? defaultSkillContextResolver;
    this.toolExecutor = deps.toolExecutor;
    this.now = deps.now ?? (() => new Date());
  }

  getEventBus(): AgentRunEventBus {
    return this.eventBus;
  }

  private async ensureSeeded(ownerId: OwnerId, cancellation?: AgentHqCancellation): Promise<void> {
    await this.repo.ensureOwnerSeeded({
      ownerId,
      agents: SEED_AGENTS,
      skills: SEED_SKILLS,
      connectors: SEED_CONNECTORS,
      signal: cancellation?.signal,
      timeoutMs: cancellation?.timeoutMs,
    });
  }

  async listThreads(
    params: { ownerId: OwnerId } & AgentHqCancellation,
  ): Promise<AgentThreadRecord[]> {
    await this.ensureSeeded(params.ownerId, params);
    return this.repo.listThreads(params);
  }

  async createThread(cmd: CreateThreadCommand): Promise<AgentThreadRecord> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const title = validateThreadTitle(cmd.title ?? '');
    const thread = await this.repo.createThread({
      ownerId: cmd.ownerId,
      id: parseAgentThreadId(randomUUID()),
      title,
      now: this.now(),
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    this.log.info({ ownerId: cmd.ownerId, threadId: thread.id }, 'agent thread created');
    return thread;
  }

  async getThreadDetail(cmd: GetThreadCommand): Promise<AgentThreadDetailRecord> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const thread = await this.repo.getThreadById({
      ownerId: cmd.ownerId,
      threadId: cmd.threadId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    const [messages, runs] = await Promise.all([
      this.repo.listMessagesByThread({
        ownerId: cmd.ownerId,
        threadId: thread.id,
        signal: cmd.signal,
        timeoutMs: cmd.timeoutMs,
      }),
      this.repo.listRunsByThread({
        ownerId: cmd.ownerId,
        threadId: thread.id,
        signal: cmd.signal,
        timeoutMs: cmd.timeoutMs,
      }),
    ]);

    const latestRun = runs[0];
    if (latestRun === undefined) {
      return {
        thread,
        messages,
        runs,
        steps: [],
        subAgentSpans: [],
        toolApprovals: [],
      };
    }

    const [steps, subAgentSpans, toolApprovals] = await Promise.all([
      this.repo.listRunStepsByRun({
        ownerId: cmd.ownerId,
        runId: latestRun.id,
        signal: cmd.signal,
        timeoutMs: cmd.timeoutMs,
      }),
      this.repo.listSubAgentSpansByRun({
        ownerId: cmd.ownerId,
        runId: latestRun.id,
        signal: cmd.signal,
        timeoutMs: cmd.timeoutMs,
      }),
      this.repo.listToolApprovalsByRun({
        ownerId: cmd.ownerId,
        runId: latestRun.id,
        signal: cmd.signal,
        timeoutMs: cmd.timeoutMs,
      }),
    ]);

    return {
      thread,
      messages,
      runs,
      steps,
      subAgentSpans,
      toolApprovals,
    };
  }

  async deleteThread(cmd: DeleteThreadCommand): Promise<void> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    // Cancel any active run executing inside this thread before deleting it.
    const toCancel: ActiveRunState[] = [];
    for (const active of this.activeRuns.values()) {
      if (active.ownerId === cmd.ownerId && active.threadId === cmd.threadId) {
        active.cancelReason = 'Thread deleted by Owner';
        active.controller.abort();
        toCancel.push(active);
      }
    }
    if (toCancel.length > 0) {
      await Promise.allSettled(toCancel.map((active) => active.completion));
    }

    await this.repo.deleteThread({
      ownerId: cmd.ownerId,
      threadId: cmd.threadId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    this.log.info({ ownerId: cmd.ownerId, threadId: cmd.threadId }, 'agent thread deleted');
  }

  async startRun(cmd: StartAgentRunCommand): Promise<StartAgentRunResult> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const thread = await this.repo.getThreadById({
      ownerId: cmd.ownerId,
      threadId: cmd.threadId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    const content = validateMessageContent(cmd.content);
    const maxHops = validateMaxHops(cmd.maxHops);
    const maxSteps = validateMaxSteps(cmd.maxSteps);

    const [agents, allSkills] = await Promise.all([
      this.repo.listAgents({
        ownerId: cmd.ownerId,
        signal: cmd.signal,
        timeoutMs: cmd.timeoutMs,
      }),
      this.repo.listSkills({
        ownerId: cmd.ownerId,
        signal: cmd.signal,
        timeoutMs: cmd.timeoutMs,
      }),
    ]);

    const explicitHandle =
      cmd.targetAgentHandle !== undefined && cmd.targetAgentHandle.trim() !== ''
        ? normalizeAgentHandle(cmd.targetAgentHandle)
        : undefined;
    const parsedMentions = parseAgentMentions(content);
    const rootAgent = this.resolveRootAgent(agents, explicitHandle, parsedMentions);

    const parsedSkills = parseSkillInvocations(content);
    const mergedSkills = [
      ...new Set([
        ...(cmd.skillHandles ?? []).map((h) => h.trim().replace(/^\/+/, '').toLowerCase()),
        ...parsedSkills,
      ]),
    ].filter((handle) => allSkills.some((skill) => String(skill.handle) === handle));

    const now = this.now();
    const runId = parseAgentRunId(randomUUID());
    const run = await this.repo.createRun({
      ownerId: cmd.ownerId,
      id: runId,
      threadId: thread.id,
      rootAgentId: rootAgent?.id ?? null,
      status: 'queued',
      activeSkillHandles: mergedSkills,
      maxHops,
      maxSteps,
      now,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    const ownerMessage = await this.repo.createMessage({
      ownerId: cmd.ownerId,
      id: parseAgentMessageId(randomUUID()),
      threadId: thread.id,
      runId: run.id,
      role: 'owner',
      agentId: null,
      targetAgentId: rootAgent?.id ?? null,
      agentHandle: null,
      targetAgentHandle: rootAgent ? String(rootAgent.handle) : null,
      content,
      metadataJson: {
        mentions: parsedMentions,
        skills: mergedSkills,
      },
      now,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    const nextTitle =
      thread.title.trim() === '' ? deriveThreadTitleFromMessage(content) : undefined;
    await this.repo.updateThread({
      ownerId: cmd.ownerId,
      threadId: thread.id,
      title: nextTitle,
      now,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    const controller = new AbortController();
    let completionPromise: Promise<void> = Promise.resolve();
    const activeState: ActiveRunState = {
      ownerId: cmd.ownerId,
      threadId: thread.id,
      controller,
      cancelReason: undefined,
      get completion() {
        return completionPromise;
      },
    };
    this.activeRuns.set(run.id, activeState);

    completionPromise = this.executeRun({
      ownerId: cmd.ownerId,
      threadId: thread.id,
      run,
      rootAgent,
      agents,
      allSkills,
      invokedSkillHandles: mergedSkills,
      activeState,
    }).finally(() => {
      this.activeRuns.delete(run.id);
    });

    return { run, ownerMessage };
  }

  async getRunDetail(cmd: GetAgentRunCommand): Promise<AgentRunDetailRecord> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const run = await this.repo.getRunById({
      ownerId: cmd.ownerId,
      runId: cmd.runId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    const [messages, steps, subAgentSpans, toolApprovals] = await Promise.all([
      this.repo.listMessagesByRun({
        ownerId: cmd.ownerId,
        runId: run.id,
        signal: cmd.signal,
        timeoutMs: cmd.timeoutMs,
      }),
      this.repo.listRunStepsByRun({
        ownerId: cmd.ownerId,
        runId: run.id,
        signal: cmd.signal,
        timeoutMs: cmd.timeoutMs,
      }),
      this.repo.listSubAgentSpansByRun({
        ownerId: cmd.ownerId,
        runId: run.id,
        signal: cmd.signal,
        timeoutMs: cmd.timeoutMs,
      }),
      this.repo.listToolApprovalsByRun({
        ownerId: cmd.ownerId,
        runId: run.id,
        signal: cmd.signal,
        timeoutMs: cmd.timeoutMs,
      }),
    ]);

    return {
      run,
      messages,
      steps,
      subAgentSpans,
      toolApprovals,
    };
  }

  async cancelRun(cmd: CancelAgentRunCommand): Promise<AgentRunRecord> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const existing = await this.repo.getRunById({
      ownerId: cmd.ownerId,
      runId: cmd.runId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    if (isTerminalRunStatus(existing.status)) {
      return existing;
    }

    const trimmedReason = cmd.reason?.trim();
    const reason =
      trimmedReason !== undefined && trimmedReason !== '' ? trimmedReason : 'Cancelled by Owner';
    const active = this.activeRuns.get(existing.id);
    if (active !== undefined) {
      active.cancelReason = reason;
      active.controller.abort();
      await active.completion.catch(() => {});
      return this.repo.getRunById({
        ownerId: cmd.ownerId,
        runId: existing.id,
        signal: cmd.signal,
        timeoutMs: cmd.timeoutMs,
      });
    }

    // No active in-memory controller (e.g. run paused for approval or survived a restart):
    // reject any pending Tool Approvals and persist cancellation directly.
    const now = this.now();
    const rejectedApprovals = await this.repo.rejectPendingToolApprovalsByRun({
      ownerId: cmd.ownerId,
      runId: existing.id,
      decisionNote: 'Run cancelled',
      resultJson: { declined: true, reason },
      decidedAt: now,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    const cancelled = await this.repo.updateRun({
      ownerId: cmd.ownerId,
      runId: existing.id,
      status: 'cancelled',
      errorMessage: reason,
      completedAt: now,
      now,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    let eventSeq = this.nextEventSeq(cmd.ownerId, existing.id);
    for (const rejected of rejectedApprovals) {
      eventSeq += 1;
      this.eventBus.publish(cmd.ownerId, existing.id, {
        seq: eventSeq,
        run_id: existing.id,
        thread_id: existing.threadId,
        timestamp: formatRfc3339Utc(now),
        type: 'approval_resolved',
        approval: toToolApprovalJson(rejected),
      });
    }
    eventSeq += 1;
    this.eventBus.publish(cmd.ownerId, existing.id, {
      seq: eventSeq,
      run_id: existing.id,
      thread_id: existing.threadId,
      timestamp: formatRfc3339Utc(now),
      type: 'run_cancelled',
      run: toAgentRunJson(cancelled),
      reason,
    });
    return cancelled;
  }

  async listToolApprovals(cmd: ListToolApprovalsCommand): Promise<ToolApprovalRecord[]> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    return this.repo.listToolApprovalsByOwner({
      ownerId: cmd.ownerId,
      runId: cmd.runId,
      status: cmd.status,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
  }

  async approveToolApproval(cmd: DecideToolApprovalCommand): Promise<ToolApprovalRecord> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const claimNow = this.now();
    const decisionNote = cmd.note?.trim() ?? '';
    // Atomically claim the pending approval while verifying the parent run is awaiting_approval
    // BEFORE invoking any Connector side effects, eliminating concurrent double-execution races.
    const approval = await this.repo.claimPendingToolApproval({
      ownerId: cmd.ownerId,
      approvalId: cmd.approvalId,
      status: 'approved',
      decisionNote,
      resultJson: {},
      decidedAt: claimNow,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    const run = await this.repo.getRunById({
      ownerId: cmd.ownerId,
      runId: approval.runId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    const startMs = Date.now();
    const execution =
      this.toolExecutor !== undefined
        ? await this.toolExecutor.executeApprovedToolCall({
            ownerId: cmd.ownerId,
            approval,
            signal: cmd.signal,
          })
        : {
            ok: false,
            output: { error: 'Connector runtime is not configured' },
            summary: 'Connector runtime unavailable',
            errorMessage: 'Connector runtime is not configured',
          };
    const latencyMs = Math.max(1, Date.now() - startMs);

    const now = this.now();
    const updatedApproval = await this.repo.updateToolApproval({
      ownerId: cmd.ownerId,
      approvalId: approval.id,
      status: 'approved',
      decisionNote,
      resultJson: execution.output,
      decidedAt: now,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    const existingSteps = await this.repo.listRunStepsByRun({
      ownerId: cmd.ownerId,
      runId: run.id,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    let nextStepSeq =
      existingSteps.length > 0 ? Math.max(...existingSteps.map((s) => s.sequence)) + 1 : 0;

    let eventSeq = this.nextEventSeq(cmd.ownerId, run.id);
    const publishEvent = (payload: AgentRunEventPayload): void => {
      eventSeq += 1;
      this.eventBus.publish(cmd.ownerId, run.id, {
        ...payload,
        seq: eventSeq,
        run_id: run.id,
        thread_id: run.threadId,
        timestamp: formatRfc3339Utc(this.now()),
      });
    };

    const connectorSlug = updatedApproval.connectorSlug ?? 'connector';
    const agentHandle = updatedApproval.agentHandle ?? 'lead';

    const gateStep = await this.repo.createRunStep({
      ownerId: cmd.ownerId,
      id: parseAgentRunStepId(randomUUID()),
      runId: run.id,
      sequence: nextStepSeq,
      stepType: 'approval_gate',
      agentId: updatedApproval.agentId,
      targetAgentId: null,
      agentHandle: updatedApproval.agentHandle,
      targetAgentHandle: null,
      connectorId: updatedApproval.connectorId,
      toolName: updatedApproval.toolName,
      inputJson: {
        approval_id: updatedApproval.id,
        decision: 'approved',
        decision_note: decisionNote,
      },
      outputJson: { status: 'approved' },
      latencyMs: 1,
      tokenCount: 0,
      status: 'completed',
      now,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    nextStepSeq += 1;
    publishEvent({ type: 'step_recorded', step: toAgentRunStepJson(gateStep) });

    publishEvent({
      type: 'approval_resolved',
      approval: toToolApprovalJson(updatedApproval),
    });

    const toolStep = await this.repo.createRunStep({
      ownerId: cmd.ownerId,
      id: parseAgentRunStepId(randomUUID()),
      runId: run.id,
      sequence: nextStepSeq,
      stepType: 'tool_call',
      agentId: updatedApproval.agentId,
      targetAgentId: null,
      agentHandle: updatedApproval.agentHandle,
      targetAgentHandle: null,
      connectorId: updatedApproval.connectorId,
      toolName: updatedApproval.toolName,
      inputJson: {
        connector_slug: connectorSlug,
        arguments: updatedApproval.argumentsJson,
      },
      outputJson: execution.output,
      latencyMs,
      tokenCount: 0,
      status: execution.ok ? 'completed' : 'failed',
      now,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    publishEvent({ type: 'step_recorded', step: toAgentRunStepJson(toolStep) });

    publishEvent({
      type: 'tool_call',
      agent_handle: agentHandle,
      connector_slug: connectorSlug,
      tool_name: updatedApproval.toolName,
      status: execution.ok ? 'completed' : 'failed',
      summary: execution.ok ? execution.summary : (execution.errorMessage ?? execution.summary),
    });

    if (run.status === 'awaiting_approval') {
      const toolSummary: LlmToolResultSummary = {
        toolName: updatedApproval.toolName,
        connectorSlug,
        status: execution.ok ? 'completed' : 'failed',
        summary: execution.ok ? execution.summary : (execution.errorMessage ?? execution.summary),
        output: execution.output,
      };
      this.scheduleResumeAfterApproval({
        ownerId: cmd.ownerId,
        run,
        approval: updatedApproval,
        toolResult: toolSummary,
      });
    }

    return updatedApproval;
  }

  async rejectToolApproval(cmd: DecideToolApprovalCommand): Promise<ToolApprovalRecord> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const now = this.now();
    const decisionNote = cmd.note?.trim() ?? '';
    const reason =
      decisionNote !== ''
        ? `Owner rejected tool call: ${decisionNote}`
        : 'Owner rejected tool call';

    const updatedApproval = await this.repo.claimPendingToolApproval({
      ownerId: cmd.ownerId,
      approvalId: cmd.approvalId,
      status: 'rejected',
      decisionNote,
      resultJson: { declined: true, reason },
      decidedAt: now,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    const run = await this.repo.getRunById({
      ownerId: cmd.ownerId,
      runId: updatedApproval.runId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    const existingSteps = await this.repo.listRunStepsByRun({
      ownerId: cmd.ownerId,
      runId: run.id,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    const nextStepSeq =
      existingSteps.length > 0 ? Math.max(...existingSteps.map((s) => s.sequence)) + 1 : 0;

    let eventSeq = this.nextEventSeq(cmd.ownerId, run.id);
    const publishEvent = (payload: AgentRunEventPayload): void => {
      eventSeq += 1;
      this.eventBus.publish(cmd.ownerId, run.id, {
        ...payload,
        seq: eventSeq,
        run_id: run.id,
        thread_id: run.threadId,
        timestamp: formatRfc3339Utc(this.now()),
      });
    };

    const gateStep = await this.repo.createRunStep({
      ownerId: cmd.ownerId,
      id: parseAgentRunStepId(randomUUID()),
      runId: run.id,
      sequence: nextStepSeq,
      stepType: 'approval_gate',
      agentId: updatedApproval.agentId,
      targetAgentId: null,
      agentHandle: updatedApproval.agentHandle,
      targetAgentHandle: null,
      connectorId: updatedApproval.connectorId,
      toolName: updatedApproval.toolName,
      inputJson: {
        approval_id: updatedApproval.id,
        decision: 'rejected',
        decision_note: decisionNote,
      },
      outputJson: { status: 'rejected', reason },
      latencyMs: 1,
      tokenCount: 0,
      status: 'cancelled',
      now,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    publishEvent({ type: 'step_recorded', step: toAgentRunStepJson(gateStep) });

    publishEvent({
      type: 'approval_resolved',
      approval: toToolApprovalJson(updatedApproval),
    });

    if (run.status === 'awaiting_approval') {
      const toolSummary: LlmToolResultSummary = {
        toolName: updatedApproval.toolName,
        connectorSlug: updatedApproval.connectorSlug ?? 'connector',
        status: 'rejected',
        summary: reason,
        output: { declined: true, reason },
      };
      this.scheduleResumeAfterApproval({
        ownerId: cmd.ownerId,
        run,
        approval: updatedApproval,
        toolResult: toolSummary,
      });
    }

    return updatedApproval;
  }

  private nextEventSeq(ownerId: OwnerId, runId: AgentRunId): number {
    const buffered = this.eventBus.getBufferedEvents(ownerId, runId);
    if (buffered.length === 0) {
      return 0;
    }
    return Math.max(...buffered.map((event) => event.seq));
  }

  private scheduleResumeAfterApproval(params: {
    readonly ownerId: OwnerId;
    readonly run: AgentRunRecord;
    readonly approval: ToolApprovalRecord;
    readonly toolResult: LlmToolResultSummary;
  }): void {
    const controller = new AbortController();
    let completionPromise: Promise<void> = Promise.resolve();
    const activeState: ActiveRunState = {
      ownerId: params.ownerId,
      threadId: params.run.threadId,
      controller,
      cancelReason: undefined,
      get completion() {
        return completionPromise;
      },
    };
    this.activeRuns.set(params.run.id, activeState);

    completionPromise = this.resumeRunAfterApproval({
      ownerId: params.ownerId,
      run: params.run,
      approval: params.approval,
      toolResult: params.toolResult,
      activeState,
    }).finally(() => {
      if (this.activeRuns.get(params.run.id) === activeState) {
        this.activeRuns.delete(params.run.id);
      }
    });
  }

  private async resumeRunAfterApproval(params: {
    readonly ownerId: OwnerId;
    readonly run: AgentRunRecord;
    readonly approval: ToolApprovalRecord;
    readonly toolResult: LlmToolResultSummary;
    readonly activeState: ActiveRunState;
  }): Promise<void> {
    const { ownerId, approval, toolResult, activeState } = params;
    const signal = activeState.controller.signal;
    let currentRun = params.run;
    let eventSeq = this.nextEventSeq(ownerId, currentRun.id);

    const emit = (payload: AgentRunEventPayload): void => {
      eventSeq += 1;
      this.eventBus.publish(ownerId, currentRun.id, {
        ...payload,
        seq: eventSeq,
        run_id: currentRun.id,
        thread_id: currentRun.threadId,
        timestamp: formatRfc3339Utc(this.now()),
      });
    };

    try {
      const [agents, allSkills, existingSteps, existingMessages] = await Promise.all([
        this.repo.listAgents({ ownerId }),
        this.repo.listSkills({ ownerId }),
        this.repo.listRunStepsByRun({ ownerId, runId: currentRun.id }),
        this.repo.listMessagesByThread({ ownerId, threadId: currentRun.threadId }),
      ]);

      let stepSequence =
        existingSteps.length > 0 ? Math.max(...existingSteps.map((s) => s.sequence)) + 1 : 0;

      const currentAgent =
        agents.find((a) => a.id === approval.agentId) ??
        agents.find((a) => String(a.handle) === approval.agentHandle) ??
        agents.find((a) => a.id === currentRun.rootAgentId) ??
        agents[0];

      if (currentAgent === undefined) {
        const now = this.now();
        currentRun = await this.repo.updateRun({
          ownerId,
          runId: currentRun.id,
          status: 'completed',
          completedAt: now,
          now,
        });
        emit({ type: 'run_completed', run: toAgentRunJson(currentRun) });
        return;
      }

      const resumeNow = this.now();
      const nextStepCount = currentRun.stepCount + 1;
      currentRun = await this.repo.updateRun({
        ownerId,
        runId: currentRun.id,
        status: 'running',
        stepCount: nextStepCount,
        now: resumeNow,
      });

      const activeSkills = this.skillResolver.resolveActiveSkills({
        agent: currentAgent,
        allSkills,
        invokedSkillHandles: currentRun.activeSkillHandles,
      });
      const llmConfig = await this.resolveOwnerLlmConfig(ownerId);
      const conversation: LlmChatMessage[] = existingMessages.map((msg) => ({
        role: msg.role === 'owner' ? 'user' : msg.role === 'system' ? 'system' : 'assistant',
        content: msg.content,
        agentHandle: msg.agentHandle ?? undefined,
      }));
      conversation.push({
        role: 'system',
        content:
          toolResult.status === 'rejected'
            ? `Tool call ${toolResult.connectorSlug}.${toolResult.toolName} was declined by the Owner: ${toolResult.summary}`
            : `Tool call ${toolResult.connectorSlug}.${toolResult.toolName} (${toolResult.status}): ${toolResult.summary}`,
      });

      emit({
        type: 'agent_state',
        agent_handle: String(currentAgent.handle),
        state: 'thinking',
        detail:
          toolResult.status === 'rejected'
            ? 'Acknowledging declined Tool Approval'
            : 'Summarizing approved Connector result',
      });

      const finalMessageId = parseAgentMessageId(randomUUID());
      const turnStartMs = Date.now();
      let emittedResponding = false;

      const turnResult = await this.llmProvider.streamAgentTurn({
        config: llmConfig,
        agent: currentAgent,
        availableAgents: agents,
        activeSkills,
        conversation,
        toolResults: [toolResult],
        allowHandoff: false,
        allowSubAgents: false,
        hopCount: currentRun.hopCount,
        stepCount: nextStepCount,
        visitedHandles: [String(currentAgent.handle)],
        signal,
        onTokenDelta: (delta) => {
          if (signal.aborted || delta.length === 0) {
            return;
          }
          if (!emittedResponding) {
            emittedResponding = true;
            emit({
              type: 'agent_state',
              agent_handle: String(currentAgent.handle),
              state: 'responding',
              detail: 'Streaming post-approval response',
            });
          }
          emit({
            type: 'token_delta',
            agent_handle: String(currentAgent.handle),
            message_id: finalMessageId,
            delta,
          });
        },
      });

      if (signal.aborted) {
        const cancelNow = this.now();
        const reason = activeState.cancelReason ?? 'Cancelled by Owner';
        currentRun = await this.repo.updateRun({
          ownerId,
          runId: currentRun.id,
          status: 'cancelled',
          errorMessage: reason,
          completedAt: cancelNow,
          now: cancelNow,
        });
        emit({ type: 'run_cancelled', run: toAgentRunJson(currentRun), reason });
        return;
      }

      const doneNow = this.now();
      const agentMessage = await this.repo.createMessage({
        ownerId,
        id: finalMessageId,
        threadId: currentRun.threadId,
        runId: currentRun.id,
        role: 'agent',
        agentId: currentAgent.id,
        targetAgentId: null,
        agentHandle: String(currentAgent.handle),
        targetAgentHandle: null,
        content: turnResult.text,
        metadataJson: {
          token_count: turnResult.tokenCount,
          approval_id: approval.id,
          approval_status: approval.status,
        },
        now: doneNow,
      });
      emit({ type: 'message_created', message: toAgentMessageJson(agentMessage) });

      const turnStep = await this.repo.createRunStep({
        ownerId,
        id: parseAgentRunStepId(randomUUID()),
        runId: currentRun.id,
        sequence: stepSequence,
        stepType: 'agent_turn',
        agentId: currentAgent.id,
        targetAgentId: null,
        agentHandle: String(currentAgent.handle),
        targetAgentHandle: null,
        connectorId: null,
        toolName: '',
        inputJson: {
          agent_handle: String(currentAgent.handle),
          resumed_from_approval_id: approval.id,
        },
        outputJson: {
          message_id: agentMessage.id,
          preview: turnResult.text.slice(0, 160),
        },
        latencyMs: Math.max(1, Date.now() - turnStartMs),
        tokenCount: turnResult.tokenCount,
        status: 'completed',
        now: doneNow,
      });
      stepSequence += 1;
      emit({ type: 'step_recorded', step: toAgentRunStepJson(turnStep) });

      emit({
        type: 'agent_state',
        agent_handle: String(currentAgent.handle),
        state: 'done',
        detail: 'Turn completed',
      });

      currentRun = await this.repo.updateRun({
        ownerId,
        runId: currentRun.id,
        status: 'completed',
        stepCount: nextStepCount,
        completedAt: doneNow,
        now: doneNow,
      });
      await this.repo.updateThread({ ownerId, threadId: currentRun.threadId, now: doneNow });
      emit({ type: 'run_completed', run: toAgentRunJson(currentRun) });
    } catch (err) {
      const failNow = this.now();
      const message =
        err instanceof Error && err.message.trim().length > 0
          ? err.message
          : 'Failed to resume Agent Run after Tool Approval';
      this.log.error({ err, ownerId, runId: currentRun.id }, 'resume after approval failed');
      currentRun = await this.repo.updateRun({
        ownerId,
        runId: currentRun.id,
        status: 'failed',
        errorMessage: message,
        completedAt: failNow,
        now: failNow,
      });
      emit({
        type: 'run_failed',
        run: toAgentRunJson(currentRun),
        error_message: message,
        guardrail_triggered: false,
      });
    }
  }

  /**
   * Wait for an in-flight run to settle (primarily useful for deterministic unit tests and graceful shutdown).
   */
  async waitForRun(runId: AgentRunId): Promise<void> {
    const active = this.activeRuns.get(runId);
    if (active !== undefined) {
      await active.completion;
    }
  }

  /**
   * Aborts and drains all active in-flight runs during server shutdown.
   */
  async drainActiveRuns(): Promise<void> {
    const activeList = [...this.activeRuns.values()];
    for (const active of activeList) {
      active.cancelReason = 'Server shutting down';
      active.controller.abort();
    }
    await Promise.allSettled(activeList.map((active) => active.completion));
    this.eventBus.closeAll();
  }

  private resolveRootAgent(
    agents: readonly AgentRecord[],
    explicitHandle: string | undefined,
    parsedMentions: readonly string[],
  ): AgentRecord | undefined {
    const findByHandle = (handle: string): AgentRecord | undefined =>
      agents.find((agent) => String(agent.handle) === handle);

    if (explicitHandle !== undefined) {
      const explicit = findByHandle(explicitHandle);
      if (explicit !== undefined) {
        return explicit;
      }
    }

    for (const mention of parsedMentions) {
      const matched = findByHandle(mention);
      if (matched !== undefined) {
        return matched;
      }
    }

    return findByHandle('lead') ?? agents[0];
  }

  private async resolveOwnerLlmConfig(ownerId: OwnerId): Promise<LlmResolvedConfig> {
    const stored = await this.repo.getOwnerLlmSettings({ ownerId });
    if (stored === null) {
      return {
        provider: this.defaultLlm.provider,
        baseUrl: this.defaultLlm.baseUrl,
        model: this.defaultLlm.model,
        apiKey: this.defaultLlm.apiKey,
      };
    }

    let apiKey = this.defaultLlm.apiKey;
    if (stored.encryptedApiKey !== null && stored.encryptedApiKey !== '') {
      try {
        apiKey = this.vault.decrypt(stored.encryptedApiKey, ownerId);
      } catch (err) {
        this.log.warn(
          { err, ownerId },
          'failed to decrypt owner BYOK key; falling back to default',
        );
      }
    }

    return {
      provider: stored.provider,
      baseUrl: stored.baseUrl || this.defaultLlm.baseUrl,
      model: stored.model || this.defaultLlm.model,
      apiKey,
    };
  }

  private async executeRun(params: {
    readonly ownerId: OwnerId;
    readonly threadId: AgentThreadId;
    readonly run: AgentRunRecord;
    readonly rootAgent: AgentRecord | undefined;
    readonly agents: readonly AgentRecord[];
    readonly allSkills: readonly SkillRecord[];
    readonly invokedSkillHandles: readonly string[];
    readonly activeState: ActiveRunState;
  }): Promise<void> {
    const { ownerId, threadId, agents, allSkills, invokedSkillHandles, activeState } = params;
    const signal = activeState.controller.signal;
    let currentRun = params.run;
    let eventSeq = 0;
    let stepSequence = 0;

    const emit = (payload: AgentRunEventPayload): void => {
      eventSeq += 1;
      const event: AgentRunEvent = {
        ...payload,
        seq: eventSeq,
        run_id: currentRun.id,
        thread_id: threadId,
        timestamp: formatRfc3339Utc(this.now()),
      };
      this.eventBus.publish(ownerId, currentRun.id, event);
    };

    const failRun = async (errorMessage: string, guardrailTriggered: boolean): Promise<void> => {
      const now = this.now();
      if (guardrailTriggered) {
        const guardrailStep = await this.repo.createRunStep({
          ownerId,
          id: parseAgentRunStepId(randomUUID()),
          runId: currentRun.id,
          sequence: stepSequence,
          stepType: 'guardrail',
          agentId: null,
          targetAgentId: null,
          agentHandle: null,
          targetAgentHandle: null,
          connectorId: null,
          toolName: '',
          inputJson: {
            hop_count: currentRun.hopCount,
            max_hops: currentRun.maxHops,
            step_count: currentRun.stepCount,
            max_steps: currentRun.maxSteps,
          },
          outputJson: { reason: errorMessage },
          latencyMs: 0,
          tokenCount: 0,
          status: 'failed',
          now,
        });
        stepSequence += 1;
        emit({ type: 'step_recorded', step: toAgentRunStepJson(guardrailStep) });

        const systemMessage = await this.repo.createMessage({
          ownerId,
          id: parseAgentMessageId(randomUUID()),
          threadId,
          runId: currentRun.id,
          role: 'system',
          agentId: null,
          targetAgentId: null,
          agentHandle: null,
          targetAgentHandle: null,
          content: errorMessage,
          metadataJson: { guardrail_triggered: true },
          now,
        });
        emit({ type: 'message_created', message: toAgentMessageJson(systemMessage) });
      }

      currentRun = await this.repo.updateRun({
        ownerId,
        runId: currentRun.id,
        status: 'failed',
        errorMessage,
        completedAt: now,
        now,
      });
      await this.repo.updateThread({ ownerId, threadId, now }).catch(() => {});
      emit({
        type: 'run_failed',
        run: toAgentRunJson(currentRun),
        error_message: errorMessage,
        guardrail_triggered: guardrailTriggered,
      });
    };

    const cancelRunNow = async (): Promise<void> => {
      const now = this.now();
      const reason = activeState.cancelReason ?? 'Cancelled by Owner';
      const rejectedApprovals = await this.repo.rejectPendingToolApprovalsByRun({
        ownerId,
        runId: currentRun.id,
        decisionNote: 'Run cancelled',
        resultJson: { declined: true, reason },
        decidedAt: now,
      });
      for (const rejected of rejectedApprovals) {
        emit({
          type: 'approval_resolved',
          approval: toToolApprovalJson(rejected),
        });
      }
      currentRun = await this.repo.updateRun({
        ownerId,
        runId: currentRun.id,
        status: 'cancelled',
        errorMessage: reason,
        completedAt: now,
        now,
      });
      await this.repo.updateThread({ ownerId, threadId, now }).catch(() => {});
      emit({
        type: 'run_cancelled',
        run: toAgentRunJson(currentRun),
        reason,
      });
    };

    try {
      if (params.rootAgent === undefined) {
        await failRun('No Agents are available in this workspace to handle the mission.', false);
        return;
      }

      const startNow = this.now();
      currentRun = await this.repo.updateRun({
        ownerId,
        runId: currentRun.id,
        status: 'running',
        startedAt: startNow,
        now: startNow,
      });

      let currentAgent: AgentRecord = params.rootAgent;
      emit({
        type: 'run_started',
        root_agent_handle: String(currentAgent.handle),
        active_skill_handles: [...currentRun.activeSkillHandles],
        max_hops: currentRun.maxHops,
        max_steps: currentRun.maxSteps,
      });

      const llmConfig = await this.resolveOwnerLlmConfig(ownerId);
      const existingMessages = await this.repo.listMessagesByThread({ ownerId, threadId });
      const conversation: LlmChatMessage[] = existingMessages.map((msg) => ({
        role: msg.role === 'owner' ? 'user' : msg.role === 'system' ? 'system' : 'assistant',
        content: msg.content,
        agentHandle: msg.agentHandle ?? undefined,
      }));

      const availableByHandle = new Map<string, AgentRecord>(
        agents.map((agent) => [String(agent.handle), agent]),
      );
      const availableHandleSet = new Set<string>(availableByHandle.keys());
      const visitedHandles: string[] = [String(currentAgent.handle)];
      const traversedEdges = new Set<string>();

      let hopCount = 0;
      let stepCount = 0;

      while (true) {
        if (signal.aborted) {
          await cancelRunNow();
          return;
        }

        if (stepCount >= currentRun.maxSteps) {
          await failRun(`Guardrail halted run: max steps (${currentRun.maxSteps}) reached.`, true);
          return;
        }

        const activeSkills = this.skillResolver.resolveActiveSkills({
          agent: currentAgent,
          allSkills,
          invokedSkillHandles,
        });
        const skillScope = resolveEffectiveSkillScope(activeSkills);
        const rawExternalTools = this.toolExecutor
          ? await this.toolExecutor.listAvailableTools({
              ownerId,
              agent: currentAgent,
              activeSkills,
            })
          : [];
        const externalTools = filterToolsBySkillScope(rawExternalTools, skillScope);
        const connectorSlugByTool = new Map<string, string>();
        const connectorKindByTool = new Map<string, ConnectorKind>();
        for (const toolDef of rawExternalTools) {
          if (toolDef.connectorSlug !== undefined) {
            connectorSlugByTool.set(toolDef.name, toolDef.connectorSlug);
          }
          if (toolDef.connectorKind !== undefined) {
            connectorKindByTool.set(toolDef.name, toolDef.connectorKind);
          }
        }

        stepCount += 1;
        currentRun = await this.repo.updateRun({
          ownerId,
          runId: currentRun.id,
          hopCount,
          stepCount,
          now: this.now(),
        });

        emit({
          type: 'agent_state',
          agent_handle: String(currentAgent.handle),
          state: 'thinking',
          detail: `Analyzing mission turn (step ${stepCount}/${currentRun.maxSteps})`,
        });

        const draftMessageId = parseAgentMessageId(randomUUID());
        const turnStartMs = Date.now();
        let emittedResponding = false;

        let turnResult = await this.llmProvider.streamAgentTurn({
          config: llmConfig,
          agent: currentAgent,
          availableAgents: agents,
          activeSkills,
          conversation,
          externalTools,
          allowHandoff: true,
          allowSubAgents: true,
          hopCount,
          stepCount,
          visitedHandles,
          signal,
          onTokenDelta: (delta) => {
            if (signal.aborted || delta.length === 0) {
              return;
            }
            if (!emittedResponding) {
              emittedResponding = true;
              emit({
                type: 'agent_state',
                agent_handle: String(currentAgent.handle),
                state: 'responding',
                detail: 'Streaming response',
              });
            }
            emit({
              type: 'token_delta',
              agent_handle: String(currentAgent.handle),
              message_id: draftMessageId,
              delta,
            });
          },
        });

        if (signal.aborted) {
          await cancelRunNow();
          return;
        }

        let finalMessageId = draftMessageId;
        let turnLatencyMs = Math.max(1, Date.now() - turnStartMs);
        let turnTokenCount = turnResult.tokenCount;

        // Parallel Ephemeral Sub-Agent Fan-Out
        if (turnResult.spawnSubAgents !== undefined && turnResult.spawnSubAgents.length > 0) {
          if (stepCount + 1 > currentRun.maxSteps) {
            await failRun(
              `Guardrail halted run: max steps (${currentRun.maxSteps}) reached before Sub-Agent fan-out.`,
              true,
            );
            return;
          }

          // Persist the parent's planning message so Mission Chat keeps a clean record before Sub-Agents run.
          if (turnResult.text.trim().length > 0) {
            const planMsg = await this.repo.createMessage({
              ownerId,
              id: draftMessageId,
              threadId,
              runId: currentRun.id,
              role: 'agent',
              agentId: currentAgent.id,
              targetAgentId: null,
              agentHandle: String(currentAgent.handle),
              targetAgentHandle: null,
              content: turnResult.text,
              metadataJson: {
                kind: 'sub_agent_plan',
                sub_agent_count: turnResult.spawnSubAgents.length,
              },
              now: this.now(),
            });
            emit({ type: 'message_created', message: toAgentMessageJson(planMsg) });
          }

          emit({
            type: 'agent_state',
            agent_handle: String(currentAgent.handle),
            state: 'delegating',
            detail: `Spawning ${turnResult.spawnSubAgents.length} parallel Sub-Agents`,
          });

          const fanoutStartMs = Date.now();
          const specs = turnResult.spawnSubAgents.slice(0, 3);
          const createdSpans: SubAgentSpanRecord[] = [];
          for (const spec of specs) {
            const span = await this.repo.createSubAgentSpan({
              ownerId,
              id: parseSubAgentSpanId(randomUUID()),
              runId: currentRun.id,
              parentAgentId: currentAgent.id,
              parentAgentHandle: String(currentAgent.handle),
              label: spec.label,
              task: spec.task,
              status: 'queued',
              metadataJson: { parent_agent_handle: String(currentAgent.handle) },
              now: this.now(),
            });
            createdSpans.push(span);
            emit({ type: 'sub_agent_spawned', span: toSubAgentSpanJson(span) });
          }

          const latestUserMessage =
            conversation.findLast((m) => m.role === 'user')?.content.slice(0, 400) ?? '';

          const findings: LlmSubAgentFinding[] = [];
          let totalSubAgentTokens = 0;

          await Promise.all(
            createdSpans.map(async (span) => {
              const spanStart = this.now();
              const runningSpan = await this.repo.updateSubAgentSpan({
                ownerId,
                spanId: span.id,
                status: 'running',
                startedAt: spanStart,
              });
              emit({ type: 'sub_agent_updated', span: toSubAgentSpanJson(runningSpan) });

              try {
                const subResult = await this.llmProvider.runSubAgentTask({
                  config: llmConfig,
                  parentAgent: currentAgent,
                  label: span.label,
                  task: span.task,
                  contextSummary: latestUserMessage,
                  activeSkills,
                  signal,
                });
                totalSubAgentTokens += subResult.tokenCount;
                const completedSpan = await this.repo.updateSubAgentSpan({
                  ownerId,
                  spanId: span.id,
                  status: 'completed',
                  resultText: subResult.resultText,
                  metadataJson: {
                    ...span.metadataJson,
                    ...subResult.metadata,
                    token_count: subResult.tokenCount,
                  },
                  completedAt: this.now(),
                });
                emit({ type: 'sub_agent_updated', span: toSubAgentSpanJson(completedSpan) });
                findings.push({
                  label: span.label,
                  task: span.task,
                  status: 'completed',
                  resultText: subResult.resultText,
                });
              } catch (subErr) {
                const aborted = signal.aborted || isAbortError(subErr);
                const failedSpan = await this.repo.updateSubAgentSpan({
                  ownerId,
                  spanId: span.id,
                  status: aborted ? 'cancelled' : 'failed',
                  resultText: aborted
                    ? 'Cancelled before completion'
                    : subErr instanceof Error
                      ? subErr.message
                      : 'Sub-Agent task failed',
                  completedAt: this.now(),
                });
                emit({ type: 'sub_agent_updated', span: toSubAgentSpanJson(failedSpan) });
                findings.push({
                  label: span.label,
                  task: span.task,
                  status: failedSpan.status,
                  resultText: failedSpan.resultText,
                });
              }
            }),
          );

          const fanoutStep = await this.repo.createRunStep({
            ownerId,
            id: parseAgentRunStepId(randomUUID()),
            runId: currentRun.id,
            sequence: stepSequence,
            stepType: 'sub_agent_fanout',
            agentId: currentAgent.id,
            targetAgentId: null,
            agentHandle: String(currentAgent.handle),
            targetAgentHandle: null,
            connectorId: null,
            toolName: 'spawn_subagents',
            inputJson: {
              tasks: specs.map((s) => ({ label: s.label, task: s.task })),
            },
            outputJson: {
              span_ids: createdSpans.map((s) => s.id),
              completed_count: findings.filter((f) => f.status === 'completed').length,
            },
            latencyMs: Math.max(1, Date.now() - fanoutStartMs),
            tokenCount: totalSubAgentTokens,
            status: signal.aborted ? 'cancelled' : 'completed',
            now: this.now(),
          });
          stepSequence += 1;
          emit({ type: 'step_recorded', step: toAgentRunStepJson(fanoutStep) });

          if (signal.aborted) {
            await cancelRunNow();
            return;
          }

          // Parent synthesis turn rolling up all isolated Sub-Agent findings.
          stepCount += 1;
          currentRun = await this.repo.updateRun({
            ownerId,
            runId: currentRun.id,
            hopCount,
            stepCount,
            now: this.now(),
          });

          const synthesisStartMs = Date.now();
          finalMessageId = parseAgentMessageId(randomUUID());
          emittedResponding = false;

          turnResult = await this.llmProvider.streamAgentTurn({
            config: llmConfig,
            agent: currentAgent,
            availableAgents: agents,
            activeSkills,
            conversation,
            subAgentFindings: findings,
            externalTools,
            allowHandoff: true,
            allowSubAgents: false,
            hopCount,
            stepCount,
            visitedHandles,
            signal,
            onTokenDelta: (delta) => {
              if (signal.aborted || delta.length === 0) {
                return;
              }
              if (!emittedResponding) {
                emittedResponding = true;
                emit({
                  type: 'agent_state',
                  agent_handle: String(currentAgent.handle),
                  state: 'responding',
                  detail: 'Synthesizing Sub-Agent findings',
                });
              }
              emit({
                type: 'token_delta',
                agent_handle: String(currentAgent.handle),
                message_id: finalMessageId,
                delta,
              });
            },
          });

          if (signal.aborted) {
            await cancelRunNow();
            return;
          }

          turnLatencyMs = Math.max(1, Date.now() - synthesisStartMs);
          turnTokenCount = turnResult.tokenCount;
        }

        // External Connector tool calls seam (#5) with strict Skill tool-scoping enforcement (#4)
        if (
          this.toolExecutor !== undefined &&
          turnResult.toolCalls !== undefined &&
          turnResult.toolCalls.length > 0
        ) {
          if (turnResult.text.trim().length > 0) {
            const introMsg = await this.repo.createMessage({
              ownerId,
              id: finalMessageId,
              threadId,
              runId: currentRun.id,
              role: 'agent',
              agentId: currentAgent.id,
              targetAgentId: null,
              agentHandle: String(currentAgent.handle),
              targetAgentHandle: null,
              content: turnResult.text,
              metadataJson: {
                kind: 'tool_invocation',
                tools: turnResult.toolCalls.map((call) => call.toolName),
              },
              now: this.now(),
            });
            emit({ type: 'message_created', message: toAgentMessageJson(introMsg) });
          }

          const collectedToolResults: LlmToolResultSummary[] = [];

          for (const toolCall of turnResult.toolCalls) {
            const targetConnectorSlug = connectorSlugByTool.get(toolCall.toolName);
            if (
              !isToolAllowedBySkillScope(
                { name: toolCall.toolName, connectorSlug: targetConnectorSlug },
                skillScope,
              )
            ) {
              const deniedReason = `Blocked by active Skill scope (${skillScope.activeHandles.map((h) => `/${h}`).join(', ')}): tool "${toolCall.toolName}" is not permitted.`;
              const blockedStep = await this.repo.createRunStep({
                ownerId,
                id: parseAgentRunStepId(randomUUID()),
                runId: currentRun.id,
                sequence: stepSequence,
                stepType: 'tool_call',
                agentId: currentAgent.id,
                targetAgentId: null,
                agentHandle: String(currentAgent.handle),
                targetAgentHandle: null,
                connectorId: null,
                toolName: toolCall.toolName,
                inputJson: {
                  args: toolCall.args,
                  active_skills: [...skillScope.activeHandles],
                  allowed_connectors: skillScope.restrictedConnectors,
                  allowed_tools: skillScope.restrictedTools,
                },
                outputJson: {
                  blocked_by_skill_scope: true,
                  error: deniedReason,
                },
                latencyMs: 0,
                tokenCount: 0,
                status: 'failed',
                now: this.now(),
              });
              stepSequence += 1;
              emit({ type: 'step_recorded', step: toAgentRunStepJson(blockedStep) });
              emit({
                type: 'tool_call',
                agent_handle: String(currentAgent.handle),
                connector_slug: targetConnectorSlug ?? 'skill-scope',
                tool_name: toolCall.toolName,
                status: 'failed',
                summary: deniedReason,
              });
              collectedToolResults.push({
                toolName: toolCall.toolName,
                connectorSlug: targetConnectorSlug ?? 'skill-scope',
                status: 'failed',
                summary: deniedReason,
                output: { blocked_by_skill_scope: true, error: deniedReason },
              });
              continue;
            }

            const targetConnectorKind = connectorKindByTool.get(toolCall.toolName);
            emit({
              type: 'agent_state',
              agent_handle: String(currentAgent.handle),
              state: 'using_tool',
              detail: `Calling ${toolCall.toolName}`,
            });
            emit({
              type: 'tool_call',
              agent_handle: String(currentAgent.handle),
              connector_slug: targetConnectorSlug ?? 'connector',
              ...(targetConnectorKind !== undefined ? { connector_kind: targetConnectorKind } : {}),
              tool_name: toolCall.toolName,
              status: 'running',
              summary: `Calling ${toolCall.toolName}`,
            });
            const toolStartMs = Date.now();
            const outcome = await this.toolExecutor.executeToolCall({
              ownerId,
              runId: currentRun.id,
              agent: currentAgent,
              activeSkills,
              toolCall,
              signal,
            });
            const toolLatencyMs = Math.max(1, Date.now() - toolStartMs);

            if (outcome.status === 'awaiting_approval') {
              currentRun = await this.repo.updateRun({
                ownerId,
                runId: currentRun.id,
                status: 'awaiting_approval',
                hopCount,
                stepCount,
                now: this.now(),
              });
              const gateStep = await this.repo.createRunStep({
                ownerId,
                id: parseAgentRunStepId(randomUUID()),
                runId: currentRun.id,
                sequence: stepSequence,
                stepType: 'approval_gate',
                agentId: currentAgent.id,
                targetAgentId: null,
                agentHandle: String(currentAgent.handle),
                targetAgentHandle: null,
                connectorId: outcome.connectorId,
                toolName: toolCall.toolName,
                inputJson: {
                  approval_id: outcome.approval.id,
                  connector_slug: outcome.connectorSlug,
                  arguments: toolCall.args,
                },
                outputJson: { status: 'pending' },
                latencyMs: toolLatencyMs,
                tokenCount: 0,
                status: 'awaiting_approval',
                now: this.now(),
              });
              stepSequence += 1;
              emit({ type: 'step_recorded', step: toAgentRunStepJson(gateStep) });
              emit({
                type: 'agent_state',
                agent_handle: String(currentAgent.handle),
                state: 'awaiting_approval',
                detail: outcome.summary,
              });
              emit({
                type: 'approval_requested',
                approval: toToolApprovalJson(outcome.approval),
              });
              return;
            }

            const toolStep = await this.repo.createRunStep({
              ownerId,
              id: parseAgentRunStepId(randomUUID()),
              runId: currentRun.id,
              sequence: stepSequence,
              stepType: 'tool_call',
              agentId: currentAgent.id,
              targetAgentId: null,
              agentHandle: String(currentAgent.handle),
              targetAgentHandle: null,
              connectorId: outcome.connectorId,
              toolName: toolCall.toolName,
              inputJson: {
                connector_slug: outcome.connectorSlug,
                arguments: toolCall.args,
              },
              outputJson:
                outcome.status === 'completed' ? outcome.output : { error: outcome.errorMessage },
              latencyMs: toolLatencyMs,
              tokenCount: 0,
              status: outcome.status === 'completed' ? 'completed' : 'failed',
              now: this.now(),
            });
            stepSequence += 1;
            emit({ type: 'step_recorded', step: toAgentRunStepJson(toolStep) });

            const resolvedKind = outcome.connectorKind ?? targetConnectorKind;
            emit({
              type: 'tool_call',
              agent_handle: String(currentAgent.handle),
              connector_slug: outcome.connectorSlug,
              ...(resolvedKind !== undefined ? { connector_kind: resolvedKind } : {}),
              tool_name: toolCall.toolName,
              status: outcome.status === 'completed' ? 'completed' : 'failed',
              summary: outcome.status === 'completed' ? outcome.summary : outcome.errorMessage,
            });

            collectedToolResults.push({
              toolName: toolCall.toolName,
              connectorSlug: outcome.connectorSlug,
              status: outcome.status === 'completed' ? 'completed' : 'failed',
              summary: outcome.status === 'completed' ? outcome.summary : outcome.errorMessage,
              output:
                outcome.status === 'completed' ? outcome.output : { error: outcome.errorMessage },
            });
          }

          if (signal.aborted) {
            await cancelRunNow();
            return;
          }

          // Follow-up Agent synthesis turn using the real Connector tool results.
          stepCount += 1;
          currentRun = await this.repo.updateRun({
            ownerId,
            runId: currentRun.id,
            hopCount,
            stepCount,
            now: this.now(),
          });

          const postToolStartMs = Date.now();
          finalMessageId = parseAgentMessageId(randomUUID());
          emittedResponding = false;

          turnResult = await this.llmProvider.streamAgentTurn({
            config: llmConfig,
            agent: currentAgent,
            availableAgents: agents,
            activeSkills,
            conversation,
            toolResults: collectedToolResults,
            externalTools,
            allowHandoff: true,
            allowSubAgents: false,
            hopCount,
            stepCount,
            visitedHandles,
            signal,
            onTokenDelta: (delta) => {
              if (signal.aborted || delta.length === 0) {
                return;
              }
              if (!emittedResponding) {
                emittedResponding = true;
                emit({
                  type: 'agent_state',
                  agent_handle: String(currentAgent.handle),
                  state: 'responding',
                  detail: 'Synthesizing Connector results',
                });
              }
              emit({
                type: 'token_delta',
                agent_handle: String(currentAgent.handle),
                message_id: finalMessageId,
                delta,
              });
            },
          });

          if (signal.aborted) {
            await cancelRunNow();
            return;
          }

          turnLatencyMs = Math.max(1, Date.now() - postToolStartMs);
          turnTokenCount = turnResult.tokenCount;
        }

        // Determine if this turn delegates via structured handoff tool or implicit @mention.
        const structuredTarget = turnResult.handoff?.targetHandle
          .trim()
          .replace(/^@+/, '')
          .toLowerCase();
        const implicitTarget = detectImplicitHandoff(
          turnResult.text,
          String(currentAgent.handle),
          availableHandleSet,
        );
        const rawTargetHandle =
          structuredTarget !== undefined && availableByHandle.has(structuredTarget)
            ? structuredTarget
            : implicitTarget;
        const targetAgent =
          rawTargetHandle !== undefined && rawTargetHandle !== String(currentAgent.handle)
            ? availableByHandle.get(rawTargetHandle)
            : undefined;

        const agentMessage = await this.repo.createMessage({
          ownerId,
          id: finalMessageId,
          threadId,
          runId: currentRun.id,
          role: 'agent',
          agentId: currentAgent.id,
          targetAgentId: targetAgent?.id ?? null,
          agentHandle: String(currentAgent.handle),
          targetAgentHandle: targetAgent ? String(targetAgent.handle) : null,
          content: turnResult.text,
          metadataJson: {
            token_count: turnTokenCount,
            active_skills: activeSkills.map((s) => String(s.handle)),
            invoked_skills: [...invokedSkillHandles],
            equipped_skills: [...currentAgent.skillHandles],
            ...(turnResult.handoff ? { handoff_reason: turnResult.handoff.reason } : {}),
          },
          now: this.now(),
        });
        emit({ type: 'message_created', message: toAgentMessageJson(agentMessage) });

        const turnStep: AgentRunStepRecord = await this.repo.createRunStep({
          ownerId,
          id: parseAgentRunStepId(randomUUID()),
          runId: currentRun.id,
          sequence: stepSequence,
          stepType: 'agent_turn',
          agentId: currentAgent.id,
          targetAgentId: targetAgent?.id ?? null,
          agentHandle: String(currentAgent.handle),
          targetAgentHandle: targetAgent ? String(targetAgent.handle) : null,
          connectorId: null,
          toolName: '',
          inputJson: {
            agent_handle: String(currentAgent.handle),
            skills: activeSkills.map((s) => String(s.handle)),
            invoked_skills: [...invokedSkillHandles],
            equipped_skills: [...currentAgent.skillHandles],
            allowed_connectors: skillScope.restrictedConnectors,
            allowed_tools: skillScope.restrictedTools,
          },
          outputJson: {
            message_id: agentMessage.id,
            preview: turnResult.text.slice(0, 160),
          },
          latencyMs: turnLatencyMs,
          tokenCount: turnTokenCount,
          status: 'completed',
          now: this.now(),
        });
        stepSequence += 1;
        emit({ type: 'step_recorded', step: toAgentRunStepJson(turnStep) });

        conversation.push({
          role: 'assistant',
          content: `@${currentAgent.handle}: ${turnResult.text}`,
          agentHandle: String(currentAgent.handle),
        });

        emit({
          type: 'agent_state',
          agent_handle: String(currentAgent.handle),
          state: 'done',
          detail: 'Turn completed',
        });

        // No handoff target -> complete run cleanly!
        if (targetAgent === undefined) {
          const doneNow = this.now();
          currentRun = await this.repo.updateRun({
            ownerId,
            runId: currentRun.id,
            status: 'completed',
            hopCount,
            stepCount,
            completedAt: doneNow,
            now: doneNow,
          });
          await this.repo.updateThread({ ownerId, threadId, now: doneNow });
          emit({
            type: 'run_completed',
            run: toAgentRunJson(currentRun),
          });
          return;
        }

        // Guardrail 1: Cycle / ping-pong detection.
        const fromHandle = String(currentAgent.handle);
        const toHandle = String(targetAgent.handle);
        const edge = `${fromHandle}->${toHandle}`;
        if (traversedEdges.has(edge) || visitedHandles.includes(toHandle)) {
          const cyclePath = [...visitedHandles, toHandle].map((h) => `@${h}`).join(' -> ');
          await failRun(`Guardrail halted run: handoff cycle detected (${cyclePath}).`, true);
          return;
        }

        // Guardrail 2: Max hop depth check.
        if (hopCount + 1 > currentRun.maxHops) {
          await failRun(
            `Guardrail halted run: max hop depth (${currentRun.maxHops}) reached before handoff to @${toHandle}.`,
            true,
          );
          return;
        }

        // Perform @mention Agent Handoff.
        hopCount += 1;
        traversedEdges.add(edge);
        visitedHandles.push(toHandle);

        const handoffReason =
          turnResult.handoff?.reason ?? `Mentioned @${toHandle} for next specialist turn`;

        emit({
          type: 'agent_state',
          agent_handle: fromHandle,
          state: 'handoff',
          detail: `Handing off to @${toHandle}`,
        });

        const handoffStep = await this.repo.createRunStep({
          ownerId,
          id: parseAgentRunStepId(randomUUID()),
          runId: currentRun.id,
          sequence: stepSequence,
          stepType: 'handoff',
          agentId: currentAgent.id,
          targetAgentId: targetAgent.id,
          agentHandle: fromHandle,
          targetAgentHandle: toHandle,
          connectorId: null,
          toolName: 'handoff_to_agent',
          inputJson: {
            from_agent_handle: fromHandle,
            to_agent_handle: toHandle,
            reason: handoffReason,
          },
          outputJson: {
            hop_count: hopCount,
          },
          latencyMs: 1,
          tokenCount: 0,
          status: 'completed',
          now: this.now(),
        });
        stepSequence += 1;
        emit({ type: 'step_recorded', step: toAgentRunStepJson(handoffStep) });

        emit({
          type: 'handoff',
          from_agent_handle: fromHandle,
          to_agent_handle: toHandle,
          reason: handoffReason,
          hop_count: hopCount,
        });

        currentRun = await this.repo.updateRun({
          ownerId,
          runId: currentRun.id,
          hopCount,
          stepCount,
          now: this.now(),
        });

        currentAgent = targetAgent;
      }
    } catch (err) {
      if (signal.aborted || isAbortError(err)) {
        await cancelRunNow();
        return;
      }
      this.log.error({ err, ownerId, runId: currentRun.id }, 'agent run failed unexpectedly');
      const message =
        err instanceof Error && err.message.trim().length > 0
          ? err.message
          : 'Agent run failed unexpectedly';
      await failRun(message, false);
    }
  }
}
