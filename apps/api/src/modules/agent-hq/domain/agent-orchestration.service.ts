import { randomUUID } from 'node:crypto';

import type { AppLogger } from '../../../platform/logger/logger';
import { formatRfc3339Utc } from '../../../platform/pagination/pagination';
import type { OwnerId } from '../../note/domain/note.model';

import {
  type AgentHqCancellation,
  type AgentRecord,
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
  type ToolApprovalRecord,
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
      readonly connectorId: string | null;
      readonly output: Readonly<Record<string, unknown>>;
      readonly summary: string;
    }
  | {
      readonly status: 'awaiting_approval';
      readonly connectorSlug: string;
      readonly connectorId: string | null;
      readonly approval: ToolApprovalRecord;
      readonly summary: string;
    }
  | {
      readonly status: 'failed';
      readonly connectorSlug: string;
      readonly connectorId: string | null;
      readonly errorMessage: string;
    };

export interface ToolExecutionPort {
  listAvailableTools(params: {
    readonly ownerId: OwnerId;
    readonly agent: AgentRecord;
    readonly activeSkills: readonly SkillRecord[];
  }): Promise<readonly LlmToolDefinition[]>;
  executeToolCall(ctx: ToolExecutionContext): Promise<ToolExecutionOutcome>;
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

    // No active in-memory controller (e.g. run survived a restart): persist cancellation directly.
    const now = this.now();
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
    this.eventBus.publish(cmd.ownerId, existing.id, {
      seq: 1,
      run_id: existing.id,
      thread_id: existing.threadId,
      timestamp: formatRfc3339Utc(now),
      type: 'run_cancelled',
      run: toAgentRunJson(cancelled),
      reason,
    });
    return cancelled;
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
        for (const toolDef of rawExternalTools) {
          if (toolDef.connectorSlug !== undefined) {
            connectorSlugByTool.set(toolDef.name, toolDef.connectorSlug);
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
              continue;
            }

            emit({
              type: 'agent_state',
              agent_handle: String(currentAgent.handle),
              state: 'using_tool',
              detail: `Calling ${toolCall.toolName}`,
            });
            const outcome = await this.toolExecutor.executeToolCall({
              ownerId,
              runId: currentRun.id,
              agent: currentAgent,
              activeSkills,
              toolCall,
              signal,
            });
            if (outcome.status === 'awaiting_approval') {
              currentRun = await this.repo.updateRun({
                ownerId,
                runId: currentRun.id,
                status: 'awaiting_approval',
                now: this.now(),
              });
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
            emit({
              type: 'tool_call',
              agent_handle: String(currentAgent.handle),
              connector_slug: outcome.connectorSlug,
              tool_name: toolCall.toolName,
              status: outcome.status === 'completed' ? 'completed' : 'failed',
              summary: outcome.status === 'completed' ? outcome.summary : outcome.errorMessage,
            });
          }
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
