import type { AgentRecord, SkillRecord } from './agent-hq.model';
import type {
  LlmHandoffDirective,
  LlmProviderPort,
  LlmStreamTurnRequest,
  LlmStreamTurnResult,
  LlmSubAgentSpec,
  LlmSubAgentTaskRequest,
  LlmSubAgentTaskResult,
} from './llm-provider.port';
import { parseAgentMentions, parseSkillInvocations } from './mention-parser';
import { extractSkillMarkdownBody, resolveEffectiveSkillScope } from './skill-document';

export interface MockLlmProviderOptions {
  readonly chunkDelayMs?: number | undefined;
  readonly subAgentDelayMs?: number | undefined;
}

function createAbortError(): Error {
  const err = new Error('operation aborted');
  err.name = 'AbortError';
  return err;
}

async function waitAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw createAbortError();
  }
  if (ms <= 0) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function estimateTokens(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(8, Math.ceil(words * 1.35));
}

function splitIntoStreamChunks(text: string): string[] {
  const words = text.split(/(\s+)/).filter((part) => part.length > 0);
  const chunks: string[] = [];
  let buffer = '';
  for (const part of words) {
    buffer += part;
    if (buffer.length >= 18) {
      chunks.push(buffer);
      buffer = '';
    }
  }
  if (buffer.length > 0) {
    chunks.push(buffer);
  }
  return chunks;
}

function findLatestOwnerPrompt(req: LlmStreamTurnRequest): string {
  for (let i = req.conversation.length - 1; i >= 0; i -= 1) {
    const msg = req.conversation[i];
    if (msg?.role === 'user') {
      return msg.content;
    }
  }
  return '';
}

function hasAgent(agents: readonly AgentRecord[], handle: string): boolean {
  return agents.some((a) => String(a.handle) === handle);
}

function shouldTriggerParallelSubAgents(req: LlmStreamTurnRequest, prompt: string): boolean {
  if (!req.allowSubAgents || req.subAgentFindings !== undefined) {
    return false;
  }
  const alreadyRanFanout = req.conversation.some(
    (msg) => msg.role === 'assistant' && msg.content.includes('isolated Sub-Agent'),
  );
  if (alreadyRanFanout) {
    return false;
  }
  const lower = prompt.toLowerCase();
  const invokedSkills = parseSkillInvocations(prompt);
  const hasParallelCue =
    /\b(parallel|sub-?agents?|fan-?out|audit|architecture\s+audit|architecture\s+review|deep\s+research|investigate)\b/i.test(
      lower,
    );
  const invokedArchReview = invokedSkills.includes('architecture-review');
  const invokedDeepResearch = invokedSkills.includes('deep-research');
  if (!hasParallelCue && !invokedArchReview && !invokedDeepResearch) {
    return false;
  }
  // Trigger fan-out on the specialist or lead that owns analysis/audit.
  const current = String(req.agent.handle);
  if (
    invokedArchReview &&
    (current === 'lead' || current === 'reviewer' || current === 'researcher')
  ) {
    return true;
  }
  if (current === 'researcher' || current === 'reviewer') {
    return true;
  }
  if (current === 'lead' && /\b(parallel|sub-?agents?|fan-?out|audit)\b/i.test(lower)) {
    return true;
  }
  return false;
}

function buildSubAgentSpecs(
  prompt: string,
  activeSkills: readonly SkillRecord[],
): readonly LlmSubAgentSpec[] {
  const focus = prompt.replace(/\s+/g, ' ').trim().slice(0, 96);
  const handles = new Set(activeSkills.map((s) => String(s.handle)));
  if (handles.has('architecture-review')) {
    return [
      {
        label: 'Security & Isolation Worker',
        task: `Audit Owner isolation, secret encryption, and auth checks for: ${focus}`,
      },
      {
        label: 'Contract & SSE Resilience Worker',
        task: `Audit OpenAPI contract fidelity, idempotency, and SSE resilience for: ${focus}`,
      },
      {
        label: 'Runtime & Budget Worker',
        task: `Audit failure modes, cancellation timeouts, and bundle budgets for: ${focus}`,
      },
    ];
  }
  return [
    {
      label: 'Security & Isolation Worker',
      task: `Verify Owner isolation, secret encryption boundaries, and auth checks for: ${focus}`,
    },
    {
      label: 'Contract & SSE Resilience Worker',
      task: `Check OpenAPI contract fidelity, SSE heartbeats, and reconnect hydration for: ${focus}`,
    },
    {
      label: 'Runtime & Budget Worker',
      task: `Evaluate orchestration guardrails, latency, and web bundle budget impact for: ${focus}`,
    },
  ];
}

function summarizeCustomSkillLine(skill: SkillRecord): string {
  const body = extractSkillMarkdownBody(skill.instructions);
  const firstMeaningful = body
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith('#'));
  return firstMeaningful !== undefined
    ? `Applied /${skill.handle} (${skill.name}): ${firstMeaningful.slice(0, 140)}`
    : `Applied /${skill.handle} (${skill.name}): ${skill.description}`;
}

function buildSkillStructuredLines(
  activeSkills: readonly SkillRecord[],
  invokedHandles: readonly string[],
): string[] {
  if (activeSkills.length === 0) {
    return [];
  }
  const activeSet = new Set(activeSkills.map((s) => String(s.handle)));
  const invokedSet = new Set(invokedHandles);
  const lines: string[] = [];

  if (
    activeSet.has('architecture-review') &&
    (invokedSet.has('architecture-review') || invokedSet.size === 0)
  ) {
    lines.push(
      '- **Architecture & Code Review Checklist**: Verified Owner isolation, RFC 9457 error contracts, cancellation propagation, and failure-mode boundaries.',
    );
  }
  if (
    activeSet.has('deep-research') &&
    (invokedSet.has('deep-research') || invokedSet.size === 0)
  ) {
    lines.push(
      '- **Deep Research Synthesis**: Cross-checked Owner Notes, operational telemetry, key trade-offs, and open questions.',
    );
  }
  if (
    activeSet.has('note-synthesizer') &&
    (invokedSet.has('note-synthesizer') || invokedSet.size === 0)
  ) {
    lines.push(
      '- **Note Synthesizer Draft**: Organized key decisions, next actions, and scannable Markdown ready to save via C3 Workspace.',
    );
  }
  if (
    activeSet.has('incident-triage') &&
    (invokedSet.has('incident-triage') || invokedSet.size === 0)
  ) {
    lines.push(
      '- **Incident Triage Brief**: Classified blast radius, correlated Ops MCP service status, and prepared immediate rollback/mitigation steps.',
    );
  }

  for (const skill of activeSkills) {
    if (!skill.isStarter) {
      lines.push(`- **Custom Skill (/${skill.handle})**: ${summarizeCustomSkillLine(skill)}`);
    }
  }

  const scope = resolveEffectiveSkillScope(activeSkills);
  if (scope.restrictedTools !== null) {
    lines.push(`- **Active Skill Tool Scope**: ${scope.restrictedTools.join(', ')}`);
  }

  return lines;
}

function pickNextUnvisitedHandle(
  candidates: readonly string[],
  currentHandle: string,
  visited: readonly string[],
  available: readonly AgentRecord[],
): string | undefined {
  const visitedSet = new Set(visited);
  return candidates.find(
    (candidate) =>
      candidate !== currentHandle && !visitedSet.has(candidate) && hasAgent(available, candidate),
  );
}

/**
 * Deterministic zero-network LLM provider for CI, E2E, and instant offline interview demos.
 * Exercises the exact same orchestration, `@mention` Agent Handoff, parallel Sub-Agent fan-out,
 * Skill overlay, guardrail, and SSE streaming pipeline as the live OpenAI-compatible adapter.
 */
export class MockLlmProvider implements LlmProviderPort {
  private readonly chunkDelayMs: number;
  private readonly subAgentDelayMs: number;

  constructor(options: MockLlmProviderOptions = {}) {
    this.chunkDelayMs = options.chunkDelayMs ?? 8;
    this.subAgentDelayMs = options.subAgentDelayMs ?? 20;
  }

  async streamAgentTurn(req: LlmStreamTurnRequest): Promise<LlmStreamTurnResult> {
    if (req.signal?.aborted) {
      throw createAbortError();
    }

    const prompt = findLatestOwnerPrompt(req);
    const lowerPrompt = prompt.toLowerCase();
    const currentHandle = String(req.agent.handle);
    const skillBanner =
      req.activeSkills.length > 0
        ? `Applying ${req.activeSkills.map((s) => `/${s.handle}`).join(', ')}. `
        : '';

    const effectiveChunkDelayMs = /\bslow\b/i.test(lowerPrompt)
      ? Math.max(this.chunkDelayMs, 45)
      : this.chunkDelayMs;

    // Case 1: Parent synthesis turn after parallel Sub-Agent fan-out completed.
    if (req.subAgentFindings !== undefined && req.subAgentFindings.length > 0) {
      const bulletLines = req.subAgentFindings.map(
        (finding) => `- **${finding.label}** (${finding.status}): ${finding.resultText}`,
      );
      const wantsReviewerSignoff =
        req.allowHandoff &&
        currentHandle !== 'reviewer' &&
        hasAgent(req.availableAgents, 'reviewer') &&
        !req.visitedHandles.includes('reviewer') &&
        /\b(review|sign-?off|approve|audit)\b/i.test(lowerPrompt);

      const wantsBuilderHandoff =
        req.allowHandoff &&
        currentHandle === 'researcher' &&
        hasAgent(req.availableAgents, 'builder') &&
        !req.visitedHandles.includes('builder') &&
        /\b(build|implement|plan|draft|note|synthesize)\b/i.test(lowerPrompt);

      let handoff: LlmHandoffDirective | undefined;
      let closing =
        'All parallel Sub-Agent checks have been synthesized into a unified recommendation ready for execution.';
      if (wantsBuilderHandoff) {
        handoff = {
          targetHandle: 'builder',
          reason: 'Turn synthesized research findings into an actionable implementation plan',
          briefing: 'Use the consolidated Sub-Agent findings to draft concrete next steps.',
        };
        closing =
          'Handing off to @builder to turn these consolidated findings into a concrete rollout plan.';
      } else if (wantsReviewerSignoff) {
        handoff = {
          targetHandle: 'reviewer',
          reason: 'Independent architecture sign-off on parallel Sub-Agent findings',
          briefing: 'Validate synthesized findings and issue final pass/fail verdict.',
        };
        closing =
          'Handing off to @reviewer for final architecture sign-off on the consolidated findings.';
      }

      const synthesisText = [
        `${skillBanner}**@${currentHandle} Synthesis** — Consolidated ${req.subAgentFindings.length} isolated Sub-Agent reports:`,
        '',
        ...bulletLines,
        '',
        closing,
      ].join('\n');

      await this.streamChunks(synthesisText, effectiveChunkDelayMs, req.signal, req.onTokenDelta);
      return {
        text: synthesisText,
        tokenCount: estimateTokens(synthesisText),
        handoff,
      };
    }

    // Case 2: Intentional cycle / ping-pong trigger for deterministic guardrail testing.
    if (req.allowHandoff && /\b(ping-?pong|infinite\s+loop|bounce\s+loop)\b/i.test(lowerPrompt)) {
      const partner =
        currentHandle === 'lead' && hasAgent(req.availableAgents, 'researcher')
          ? 'researcher'
          : hasAgent(req.availableAgents, 'lead') && currentHandle !== 'lead'
            ? 'lead'
            : undefined;
      if (partner !== undefined) {
        const text = `${skillBanner}@${currentHandle} bouncing task to @${partner} for another round.`;
        await this.streamChunks(text, effectiveChunkDelayMs, req.signal, req.onTokenDelta);
        return {
          text,
          tokenCount: estimateTokens(text),
          handoff: {
            targetHandle: partner,
            reason: 'Ping-pong delegation check',
            briefing: prompt,
          },
        };
      }
    }

    // Case 3: Parallel Sub-Agent fan-out trigger.
    if (shouldTriggerParallelSubAgents(req, prompt)) {
      const specs = buildSubAgentSpecs(prompt, req.activeSkills);
      const text = `${skillBanner}@${currentHandle} is launching ${specs.length} parallel isolated Sub-Agents to inspect security, contracts, and runtime budgets concurrently.`;
      await this.streamChunks(text, effectiveChunkDelayMs, req.signal, req.onTokenDelta);
      return {
        text,
        tokenCount: estimateTokens(text),
        spawnSubAgents: specs,
      };
    }

    // Case 4: Multi-hop chain / explicit multi-@mention sequence.
    if (req.allowHandoff) {
      const mentionedHandles = parseAgentMentions(prompt);
      const nextMentioned = pickNextUnvisitedHandle(
        mentionedHandles,
        currentHandle,
        req.visitedHandles,
        req.availableAgents,
      );
      if (nextMentioned !== undefined) {
        const text = `${skillBanner}@${currentHandle} completed the initial pass on "${prompt.slice(0, 80)}". Handing off to @${nextMentioned} to continue the mission.`;
        await this.streamChunks(text, effectiveChunkDelayMs, req.signal, req.onTokenDelta);
        return {
          text,
          tokenCount: estimateTokens(text),
          handoff: {
            targetHandle: nextMentioned,
            reason: `Owner requested sequential collaboration with @${nextMentioned}`,
            briefing: prompt,
          },
        };
      }

      if (/\b(full\s+pipeline|chain\s+all|all\s+specialists)\b/i.test(lowerPrompt)) {
        const chainOrder = ['lead', 'researcher', 'builder', 'reviewer'];
        const nextInChain = pickNextUnvisitedHandle(
          chainOrder,
          currentHandle,
          req.visitedHandles,
          req.availableAgents,
        );
        if (nextInChain !== undefined) {
          const text = `${skillBanner}@${currentHandle} logged pipeline stage ${req.hopCount + 1}. Handing off to @${nextInChain} for the next stage.`;
          await this.streamChunks(text, effectiveChunkDelayMs, req.signal, req.onTokenDelta);
          return {
            text,
            tokenCount: estimateTokens(text),
            handoff: {
              targetHandle: nextInChain,
              reason: `Full specialist pipeline stage handoff to @${nextInChain}`,
              briefing: prompt,
            },
          };
        }
      }

      // Natural @lead delegation based on mission intent.
      if (currentHandle === 'lead') {
        if (
          /\b(research|analyze|analyse|evidence|telemetry|findings)\b/i.test(lowerPrompt) &&
          hasAgent(req.availableAgents, 'researcher') &&
          !req.visitedHandles.includes('researcher')
        ) {
          const text = `${skillBanner}@lead scoped the mission and is delegating evidence gathering to @researcher.`;
          await this.streamChunks(text, effectiveChunkDelayMs, req.signal, req.onTokenDelta);
          return {
            text,
            tokenCount: estimateTokens(text),
            handoff: {
              targetHandle: 'researcher',
              reason: 'Deep investigation and evidence collection',
              briefing: prompt,
            },
          };
        }

        if (
          /\b(build|implement|plan|draft|note|checklist|design)\b/i.test(lowerPrompt) &&
          hasAgent(req.availableAgents, 'builder') &&
          !req.visitedHandles.includes('builder')
        ) {
          const text = `${skillBanner}@lead outlined the objectives and is handing off implementation planning to @builder.`;
          await this.streamChunks(text, effectiveChunkDelayMs, req.signal, req.onTokenDelta);
          return {
            text,
            tokenCount: estimateTokens(text),
            handoff: {
              targetHandle: 'builder',
              reason: 'Concrete implementation plan and deliverables',
              briefing: prompt,
            },
          };
        }

        if (
          /\b(review|security|risk|threat|compliance)\b/i.test(lowerPrompt) &&
          hasAgent(req.availableAgents, 'reviewer') &&
          !req.visitedHandles.includes('reviewer')
        ) {
          const text = `${skillBanner}@lead triaged the request and is handing off to @reviewer for architectural verification.`;
          await this.streamChunks(text, effectiveChunkDelayMs, req.signal, req.onTokenDelta);
          return {
            text,
            tokenCount: estimateTokens(text),
            handoff: {
              targetHandle: 'reviewer',
              reason: 'Security and contract review',
              briefing: prompt,
            },
          };
        }
      }

      // Researcher naturally hands off to @builder if Owner also asked to build/draft/plan.
      if (
        currentHandle === 'researcher' &&
        /\b(build|implement|plan|draft|note|synthesize)\b/i.test(lowerPrompt) &&
        hasAgent(req.availableAgents, 'builder') &&
        !req.visitedHandles.includes('builder')
      ) {
        const text = `${skillBanner}@researcher gathered key findings and verified workspace context. Handing off to @builder to draft the actionable plan.`;
        await this.streamChunks(text, effectiveChunkDelayMs, req.signal, req.onTokenDelta);
        return {
          text,
          tokenCount: estimateTokens(text),
          handoff: {
            targetHandle: 'builder',
            reason: 'Convert research evidence into concrete implementation steps',
            briefing: prompt,
          },
        };
      }
    }

    // Default specialist response (completes the run cleanly).
    const invokedHandles = parseSkillInvocations(prompt);
    const skillDetails = buildSkillStructuredLines(req.activeSkills, invokedHandles);
    const responseText = [
      `${skillBanner}**@${currentHandle} (${req.agent.name})** completed the mission turn:`,
      '',
      `1. Reviewed objective: "${prompt.replace(/\s+/g, ' ').trim().slice(0, 140)}".`,
      `2. Applied role guidance: ${req.agent.role}`,
      '3. Outcome: Verified Owner-scoped invariants, recorded trace telemetry, and prepared the final summary.',
      ...(skillDetails.length > 0 ? ['', ...skillDetails] : []),
    ].join('\n');

    await this.streamChunks(responseText, effectiveChunkDelayMs, req.signal, req.onTokenDelta);
    return {
      text: responseText,
      tokenCount: estimateTokens(responseText),
    };
  }

  async runSubAgentTask(req: LlmSubAgentTaskRequest): Promise<LlmSubAgentTaskResult> {
    await waitAbortable(this.subAgentDelayMs, req.signal);
    if (req.signal?.aborted) {
      throw createAbortError();
    }
    const skillNote =
      req.activeSkills.length > 0
        ? ` (guided by ${req.activeSkills.map((s) => `/${s.handle}`).join(', ')})`
        : '';
    const resultText = `Completed isolated check "${req.label}" for @${req.parentAgent.handle}${skillNote}: verified task "${req.task.slice(0, 110)}" with zero blocking regressions found.`;
    return {
      resultText,
      tokenCount: estimateTokens(resultText),
      metadata: {
        provider: 'mock',
        model: req.config.model,
        isolated_context: true,
      },
    };
  }

  private async streamChunks(
    text: string,
    delayMs: number,
    signal: AbortSignal | undefined,
    onTokenDelta: (delta: string) => void,
  ): Promise<void> {
    const chunks = splitIntoStreamChunks(text);
    for (const chunk of chunks) {
      if (signal?.aborted) {
        throw createAbortError();
      }
      onTokenDelta(chunk);
      await waitAbortable(delayMs, signal);
    }
  }
}
