import type { AgentRecord, SkillRecord } from './agent-hq.model';
import type {
  LlmHandoffDirective,
  LlmProviderPort,
  LlmStreamTurnRequest,
  LlmStreamTurnResult,
  LlmSubAgentSpec,
  LlmSubAgentTaskRequest,
  LlmSubAgentTaskResult,
  LlmToolCallRequest,
  LlmToolDefinition,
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
  const explicitParallelCue = /\b(parallel|sub-?agents?|fan-?out)\b/i.test(lower);
  const invokedArchReview = invokedSkills.includes('architecture-review');
  const invokedDeepResearch = invokedSkills.includes('deep-research');
  // Do not hijack explicit C3 Workspace / Connector tool pipelines into Sub-Agent fan-out
  // unless the Owner explicitly asked for parallel Sub-Agents or /architecture-review.
  if (
    !explicitParallelCue &&
    !invokedArchReview &&
    (/\b(notes_list|notes_search|notes_create|notes_update|service_health_check|incident-webhook)\b/i.test(
      lower,
    ) ||
      /\b(list|read|inspect|search)\s+(?:(?:my|owner|existing|c3)\s+)*notes?\b/i.test(lower))
  ) {
    return false;
  }
  const hasParallelCue =
    explicitParallelCue ||
    /\b(audit|architecture\s+audit|architecture\s+review|deep\s+research|investigate)\b/i.test(
      lower,
    );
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

function hasExternalTool(tools: readonly LlmToolDefinition[] | undefined, name: string): boolean {
  return tools?.some((tool) => tool.name === name) ?? false;
}

function extractQuotedText(prompt: string, fallback: string): string {
  const match = /["“]([^"”]{1,120})["”]/.exec(prompt);
  if (match?.[1] !== undefined && match[1].trim() !== '') {
    return match[1].trim();
  }
  return fallback;
}

function extractUuid(prompt: string): string | undefined {
  const match = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(prompt);
  return match?.[0];
}

function extractNoteTitlesFromOutput(output: Readonly<Record<string, unknown>>): string[] {
  const rawNotes = output['notes'];
  if (!Array.isArray(rawNotes)) {
    return [];
  }
  const titles: string[] = [];
  for (const item of rawNotes) {
    if (typeof item === 'object' && item !== null) {
      const descriptor = Object.getOwnPropertyDescriptor(item, 'title');
      const title: unknown = descriptor?.value;
      if (typeof title === 'string' && title.trim() !== '') {
        titles.push(title.trim());
      }
    }
  }
  return titles;
}

function detectDeterministicToolCalls(
  req: LlmStreamTurnRequest,
  prompt: string,
): readonly LlmToolCallRequest[] {
  const tools = req.externalTools;
  if (tools === undefined || tools.length === 0) {
    return [];
  }
  const currentHandle = String(req.agent.handle);
  const lower = prompt.toLowerCase();

  // When @lead is coordinating a multi-agent mission that explicitly mentions another
  // specialist (e.g. @researcher or @builder), let @lead delegate first rather than
  // greedily executing downstream specialist tools on turn 1.
  if (currentHandle === 'lead' && req.allowHandoff) {
    const mentioned = parseAgentMentions(prompt);
    const nextSpecialist = pickNextUnvisitedHandle(
      mentioned,
      currentHandle,
      req.visitedHandles,
      req.availableAgents,
    );
    if (nextSpecialist !== undefined) {
      return [];
    }
  }

  // Combined Ops MCP diagnostics + HTTP Webhook escalation (e.g. Incident Triage Scenario 3):
  // execute the read-only MCP diagnostic first, then pause on the Webhook HITL gate.
  const matchingWebhook = tools.find(
    (t) =>
      t.name.startsWith('webhook_') &&
      (lower.includes(t.name.toLowerCase()) ||
        (t.connectorSlug !== undefined && lower.includes(t.connectorSlug.toLowerCase())) ||
        /\b(call|invoke|trigger|send|dispatch)\s+(the\s+|an?\s+)?([\w-]+\s+)?webhook\b/i.test(
          lower,
        )),
  );
  const wantsServiceHealth =
    hasExternalTool(tools, 'service_health_check') &&
    (/\bservice_health_check\b/i.test(lower) ||
      /\b(service\s+health|health\s+check|ops\s+mcp)\b/i.test(lower));
  const wantsIncidentLogs =
    hasExternalTool(tools, 'inspect_incident_logs') &&
    (/\binspect_incident_logs\b/i.test(lower) || /\bincident\s+logs?\b/i.test(lower));

  if (matchingWebhook !== undefined && (wantsServiceHealth || wantsIncidentLogs)) {
    const planned: LlmToolCallRequest[] = [];
    if (wantsServiceHealth) {
      planned.push({ toolName: 'service_health_check', args: { service: 'all' } });
    } else if (wantsIncidentLogs) {
      planned.push({ toolName: 'inspect_incident_logs', args: {} });
    }
    planned.push({
      toolName: matchingWebhook.name,
      args: {
        payload: {
          severity: 'sev2',
          source: 'incident-triage',
          agent: currentHandle,
          summary: prompt.slice(0, 200),
        },
      },
    });
    return planned;
  }

  // Explicit custom or built-in webhook invocation
  if (matchingWebhook !== undefined) {
    return [
      {
        toolName: matchingWebhook.name,
        args: {
          payload: {
            agent: currentHandle,
            prompt: prompt.slice(0, 200),
          },
        },
      },
    ];
  }

  // When @researcher is part of a multi-agent research -> synthesis pipeline, inspect
  // existing C3 Notes first and let @reviewer or @builder perform the mutating notes_create.
  const hasDownstreamWriter =
    currentHandle === 'researcher' &&
    req.allowHandoff &&
    pickNextUnvisitedHandle(
      parseAgentMentions(prompt),
      currentHandle,
      req.visitedHandles,
      req.availableAgents,
    ) !== undefined;

  if (hasDownstreamWriter) {
    if (
      hasExternalTool(tools, 'notes_search') &&
      (/\bnotes_search\b/i.test(lower) ||
        /\b(search|find)\s+(my\s+|owner\s+)?notes?\b/i.test(lower))
    ) {
      return [
        {
          toolName: 'notes_search',
          args: { query: extractQuotedText(prompt, ''), limit: 20 },
        },
      ];
    }
    if (
      hasExternalTool(tools, 'notes_list') &&
      (/\bnotes_list\b/i.test(lower) ||
        /\b(list|read|show|inspect)\s+(?:(?:my|owner|existing|c3)\s+)*notes?\b/i.test(lower))
    ) {
      return [{ toolName: 'notes_list', args: { limit: 20 } }];
    }
  }

  // Tier 1: C3 Workspace Notes & Attachments
  if (
    hasExternalTool(tools, 'notes_create') &&
    (/\bnotes_create\b/i.test(lower) ||
      /\b(create|save|write)\s+(a\s+)?(new\s+|synthesized\s+)?(c3\s+)?note\b/i.test(lower))
  ) {
    const titleMatch = /(?:titled?|title[:=])\s*["“]([^"”]{1,120})["”]/i.exec(prompt);
    const bodyMatch = /(?:with\s+body|body[:=])\s*["“]([^"”]{1,1000})["”]/i.exec(prompt);
    const title =
      titleMatch?.[1]?.trim() ?? extractQuotedText(prompt, `Agent HQ Note by @${currentHandle}`);
    const priorResearchNote = req.conversation
      .toReversed()
      .find(
        (msg) =>
          msg.role === 'assistant' &&
          (msg.agentHandle === 'researcher' || msg.content.includes('Connector Report')),
      );
    const defaultBody =
      priorResearchNote !== undefined
        ? [
            `Synthesized by @${currentHandle} after multi-agent research and audit.`,
            '',
            'Key findings:',
            priorResearchNote.content.slice(0, 420),
          ].join('\n')
        : `Created by @${currentHandle} in C3 Agent HQ for request: ${prompt.slice(0, 300)}`;
    const body = bodyMatch?.[1]?.trim() ?? defaultBody;
    return [
      {
        toolName: 'notes_create',
        args: { title, body },
      },
    ];
  }

  if (
    hasExternalTool(tools, 'notes_update') &&
    (/\bnotes_update\b/i.test(lower) || /\b(update|edit)\s+(the\s+)?note\b/i.test(lower))
  ) {
    const noteId = extractUuid(prompt);
    if (noteId !== undefined) {
      const title = extractQuotedText(prompt, `Updated by @${currentHandle}`);
      return [
        {
          toolName: 'notes_update',
          args: {
            note_id: noteId,
            title,
            body: `Updated by @${currentHandle} via C3 Workspace Connector.`,
          },
        },
      ];
    }
  }

  if (
    hasExternalTool(tools, 'notes_search') &&
    (/\bnotes_search\b/i.test(lower) || /\b(search|find)\s+(my\s+|owner\s+)?notes?\b/i.test(lower))
  ) {
    const query = extractQuotedText(prompt, '');
    return [
      {
        toolName: 'notes_search',
        args: { query, limit: 20 },
      },
    ];
  }

  if (
    hasExternalTool(tools, 'notes_get') &&
    (/\bnotes_get\b/i.test(lower) || /\bget\s+note\b/i.test(lower))
  ) {
    const noteId = extractUuid(prompt);
    if (noteId !== undefined) {
      return [
        {
          toolName: 'notes_get',
          args: { note_id: noteId },
        },
      ];
    }
  }

  if (
    hasExternalTool(tools, 'notes_list') &&
    (/\bnotes_list\b/i.test(lower) ||
      /\b(list|read|show|inspect)\s+(?:(?:my|owner|existing|c3)\s+)*notes?\b/i.test(lower))
  ) {
    return [
      {
        toolName: 'notes_list',
        args: { limit: 20 },
      },
    ];
  }

  if (
    hasExternalTool(tools, 'attachments_list') &&
    (/\battachments_list\b/i.test(lower) ||
      /\b(list|show|inspect)\s+(the\s+)?attachments?\b/i.test(lower))
  ) {
    const noteId = extractUuid(prompt);
    if (noteId !== undefined) {
      return [
        {
          toolName: 'attachments_list',
          args: { note_id: noteId },
        },
      ];
    }
  }

  // Tier 2: Built-in Ops MCP Server tools
  if (
    hasExternalTool(tools, 'trigger_cache_flush') &&
    (/\btrigger_cache_flush\b/i.test(lower) ||
      /\b(flush|evict|clear)\s+(the\s+)?cache\b/i.test(lower))
  ) {
    const region = lower.includes('session-cache')
      ? 'session-cache'
      : lower.includes('mcp-tools')
        ? 'mcp-tools'
        : 'edge-notes';
    return [
      {
        toolName: 'trigger_cache_flush',
        args: { region, reason: `Requested by @${currentHandle}` },
      },
    ];
  }

  if (wantsIncidentLogs) {
    return [
      {
        toolName: 'inspect_incident_logs',
        args: {},
      },
    ];
  }

  if (
    hasExternalTool(tools, 'list_deployment_metrics') &&
    (/\blist_deployment_metrics\b/i.test(lower) || /\bdeployment\s+metrics?\b/i.test(lower))
  ) {
    return [
      {
        toolName: 'list_deployment_metrics',
        args: { window_minutes: 60 },
      },
    ];
  }

  if (wantsServiceHealth) {
    return [
      {
        toolName: 'service_health_check',
        args: { service: 'all' },
      },
    ];
  }

  return [];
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

    // Case 0: Synthesis turn after Connector tool execution or HITL Tool Approval decision.
    if (req.toolResults !== undefined && req.toolResults.length > 0) {
      const resultLines = req.toolResults.map((result) => {
        if (result.status === 'rejected') {
          return `- **${result.connectorSlug}.${result.toolName}** (declined by Owner): ${result.summary}`;
        }
        if (result.status === 'failed') {
          return `- **${result.connectorSlug}.${result.toolName}** (failed): ${result.summary}`;
        }
        const titles = extractNoteTitlesFromOutput(result.output);
        const titleSuffix =
          titles.length > 0 ? ` — Notes reviewed: ${titles.slice(0, 5).join(', ')}` : '';
        return `- **${result.connectorSlug}.${result.toolName}** (completed): ${result.summary}${titleSuffix}`;
      });
      const anyRejected = req.toolResults.some((r) => r.status === 'rejected');
      const allReadOnlyCompleted =
        !anyRejected &&
        req.toolResults.every(
          (r) =>
            r.status === 'completed' &&
            (r.toolName === 'notes_list' ||
              r.toolName === 'notes_search' ||
              r.toolName === 'notes_get' ||
              r.toolName === 'service_health_check' ||
              r.toolName === 'inspect_incident_logs'),
        );

      let handoff: LlmHandoffDirective | undefined;
      if (req.allowHandoff && allReadOnlyCompleted) {
        const nextMentioned = pickNextUnvisitedHandle(
          parseAgentMentions(prompt),
          currentHandle,
          req.visitedHandles,
          req.availableAgents,
        );
        if (nextMentioned !== undefined) {
          handoff = {
            targetHandle: nextMentioned,
            reason: `Pass verified Connector findings to @${nextMentioned} for audit and synthesis`,
            briefing: prompt,
          };
        }
      }

      const closing = anyRejected
        ? 'Respected Owner decision — no declined tool call was executed. Let me know if you want an alternative approach.'
        : handoff !== undefined
          ? `Handing off verified Connector findings to @${handoff.targetHandle} to audit and complete the next step.`
          : 'Connector execution completed and all outputs have been recorded in the Live Trace.';

      const text = [
        `${skillBanner}**@${currentHandle} Connector Report**:`,
        '',
        ...resultLines,
        '',
        closing,
      ].join('\n');

      await this.streamChunks(text, effectiveChunkDelayMs, req.signal, req.onTokenDelta);
      return {
        text,
        tokenCount: estimateTokens(text),
        handoff,
      };
    }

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

    // Case 3.5: Deterministic Connector tool invocation(s) when the prompt requests real tools.
    const plannedToolCalls = detectDeterministicToolCalls(req, prompt);
    if (plannedToolCalls.length > 0) {
      const toolLabel = plannedToolCalls.map((call) => `\`${call.toolName}\``).join(' → ');
      const intro = `${skillBanner}@${currentHandle} is invoking ${toolLabel} via Connector.`;
      await this.streamChunks(intro, effectiveChunkDelayMs, req.signal, req.onTokenDelta);
      return {
        text: intro,
        tokenCount: estimateTokens(intro),
        toolCalls: plannedToolCalls,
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
