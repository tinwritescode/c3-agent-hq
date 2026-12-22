import { formatRfc3339Utc } from '../../../platform/pagination/pagination';
import { countCodePoints, isUuid, type OwnerId } from '../../note/domain/note.model';

import { AgentHqDomainError, type ConnectorKind, InvalidAgentFieldError } from './agent-hq.model';

export const DEFAULT_MAX_HOPS = 3;
export const DEFAULT_MAX_STEPS = 12;
export const MIN_MAX_HOPS = 1;
export const MAX_ALLOWED_HOPS = 10;
export const MIN_MAX_STEPS = 1;
export const MAX_ALLOWED_STEPS = 50;
export const MAX_THREAD_TITLE_RUNES = 120;
export const MAX_MESSAGE_CONTENT_RUNES = 16_000;

export const AGENT_RUN_STATUSES = [
  'queued',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'cancelled',
] as const;

export type AgentRunStatus = (typeof AGENT_RUN_STATUSES)[number];

export const AGENT_MESSAGE_ROLES = ['owner', 'agent', 'system', 'tool'] as const;
export type AgentMessageRole = (typeof AGENT_MESSAGE_ROLES)[number];

export const SUB_AGENT_SPAN_STATUSES = [
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
] as const;

export type SubAgentSpanStatus = (typeof SUB_AGENT_SPAN_STATUSES)[number];

export const AGENT_STEP_TYPES = [
  'agent_turn',
  'handoff',
  'sub_agent_fanout',
  'tool_call',
  'approval_gate',
  'guardrail',
  'error',
] as const;

export type AgentStepType = (typeof AGENT_STEP_TYPES)[number];

export const AGENT_STEP_STATUSES = [
  'running',
  'completed',
  'failed',
  'cancelled',
  'awaiting_approval',
] as const;

export type AgentStepStatus = (typeof AGENT_STEP_STATUSES)[number];

export const AGENT_LIVE_STATES = [
  'idle',
  'thinking',
  'responding',
  'handoff',
  'delegating',
  'using_tool',
  'awaiting_approval',
  'done',
  'error',
] as const;

export type AgentLiveState = (typeof AGENT_LIVE_STATES)[number];

export const TOOL_APPROVAL_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type ToolApprovalStatus = (typeof TOOL_APPROVAL_STATUSES)[number];

export type AgentThreadId = string & { readonly __brand: 'AgentThreadId' };
export type AgentRunId = string & { readonly __brand: 'AgentRunId' };
export type AgentMessageId = string & { readonly __brand: 'AgentMessageId' };
export type AgentRunStepId = string & { readonly __brand: 'AgentRunStepId' };
export type SubAgentSpanId = string & { readonly __brand: 'SubAgentSpanId' };
export type ToolApprovalId = string & { readonly __brand: 'ToolApprovalId' };

export function isAgentThreadId(value: string): value is AgentThreadId {
  return isUuid(value);
}

export function isAgentRunId(value: string): value is AgentRunId {
  return isUuid(value);
}

export function isAgentMessageId(value: string): value is AgentMessageId {
  return isUuid(value);
}

export function isAgentRunStepId(value: string): value is AgentRunStepId {
  return isUuid(value);
}

export function isSubAgentSpanId(value: string): value is SubAgentSpanId {
  return isUuid(value);
}

export function isToolApprovalId(value: string): value is ToolApprovalId {
  return isUuid(value);
}

export function isAgentRunStatus(value: string): value is AgentRunStatus {
  return AGENT_RUN_STATUSES.some((s) => s === value);
}

export function isTerminalRunStatus(status: AgentRunStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}

export function isAgentMessageRole(value: string): value is AgentMessageRole {
  return AGENT_MESSAGE_ROLES.some((r) => r === value);
}

export function isSubAgentSpanStatus(value: string): value is SubAgentSpanStatus {
  return SUB_AGENT_SPAN_STATUSES.some((s) => s === value);
}

export function isAgentStepType(value: string): value is AgentStepType {
  return AGENT_STEP_TYPES.some((t) => t === value);
}

export function isAgentStepStatus(value: string): value is AgentStepStatus {
  return AGENT_STEP_STATUSES.some((s) => s === value);
}

export function isToolApprovalStatus(value: string): value is ToolApprovalStatus {
  return TOOL_APPROVAL_STATUSES.some((s) => s === value);
}

export function parseAgentThreadId(raw: string): AgentThreadId {
  const trimmed = raw.trim();
  if (!isAgentThreadId(trimmed)) {
    throw new InvalidAgentFieldError('agent thread id must be a valid UUID');
  }
  return trimmed;
}

export function parseAgentRunId(raw: string): AgentRunId {
  const trimmed = raw.trim();
  if (!isAgentRunId(trimmed)) {
    throw new InvalidAgentFieldError('agent run id must be a valid UUID');
  }
  return trimmed;
}

export function parseAgentMessageId(raw: string): AgentMessageId {
  const trimmed = raw.trim();
  if (!isAgentMessageId(trimmed)) {
    throw new InvalidAgentFieldError('agent message id must be a valid UUID');
  }
  return trimmed;
}

export function parseAgentRunStepId(raw: string): AgentRunStepId {
  const trimmed = raw.trim();
  if (!isAgentRunStepId(trimmed)) {
    throw new InvalidAgentFieldError('agent run step id must be a valid UUID');
  }
  return trimmed;
}

export function parseSubAgentSpanId(raw: string): SubAgentSpanId {
  const trimmed = raw.trim();
  if (!isSubAgentSpanId(trimmed)) {
    throw new InvalidAgentFieldError('sub-agent span id must be a valid UUID');
  }
  return trimmed;
}

export function parseToolApprovalId(raw: string): ToolApprovalId {
  const trimmed = raw.trim();
  if (!isToolApprovalId(trimmed)) {
    throw new InvalidAgentFieldError('tool approval id must be a valid UUID');
  }
  return trimmed;
}

export function validateThreadTitle(raw: string): string {
  const trimmed = raw.trim();
  if (countCodePoints(trimmed) > MAX_THREAD_TITLE_RUNES) {
    throw new InvalidAgentFieldError(
      `thread title must be at most ${MAX_THREAD_TITLE_RUNES} characters`,
    );
  }
  return trimmed;
}

export function deriveThreadTitleFromMessage(content: string): string {
  const singleLine = content.replace(/\s+/g, ' ').trim();
  const chars = Array.from(singleLine);
  if (chars.length <= 64) {
    return singleLine;
  }
  return `${chars.slice(0, 61).join('').trimEnd()}…`;
}

export function validateMessageContent(raw: string): string {
  const trimmed = raw.trim();
  const len = countCodePoints(trimmed);
  if (len < 1 || len > MAX_MESSAGE_CONTENT_RUNES) {
    throw new InvalidAgentFieldError(
      `message content must be between 1 and ${MAX_MESSAGE_CONTENT_RUNES} characters`,
    );
  }
  return trimmed;
}

export function validateMaxHops(value: number | undefined): number {
  const resolved = value ?? DEFAULT_MAX_HOPS;
  if (!Number.isInteger(resolved) || resolved < MIN_MAX_HOPS || resolved > MAX_ALLOWED_HOPS) {
    throw new InvalidAgentFieldError(
      `max_hops must be an integer between ${MIN_MAX_HOPS} and ${MAX_ALLOWED_HOPS}`,
    );
  }
  return resolved;
}

export function validateMaxSteps(value: number | undefined): number {
  const resolved = value ?? DEFAULT_MAX_STEPS;
  if (!Number.isInteger(resolved) || resolved < MIN_MAX_STEPS || resolved > MAX_ALLOWED_STEPS) {
    throw new InvalidAgentFieldError(
      `max_steps must be an integer between ${MIN_MAX_STEPS} and ${MAX_ALLOWED_STEPS}`,
    );
  }
  return resolved;
}

export class AgentThreadNotFoundError extends AgentHqDomainError {
  readonly kind = 'not_found' as const;
  constructor() {
    super('agent thread not found');
    this.name = 'AgentThreadNotFoundError';
  }
}

export class AgentRunNotFoundError extends AgentHqDomainError {
  readonly kind = 'not_found' as const;
  constructor() {
    super('agent run not found');
    this.name = 'AgentRunNotFoundError';
  }
}

export interface AgentThreadRecord {
  readonly id: AgentThreadId;
  readonly ownerId: OwnerId;
  readonly title: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly createdAtIso?: string | undefined;
  readonly updatedAtIso?: string | undefined;
}

export interface AgentThreadJson {
  readonly id: string;
  readonly owner_id: string;
  readonly title: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export function toAgentThreadJson(thread: AgentThreadRecord): AgentThreadJson {
  return {
    id: thread.id,
    owner_id: thread.ownerId,
    title: thread.title,
    created_at: formatRfc3339Utc(thread.createdAtIso ?? thread.createdAt),
    updated_at: formatRfc3339Utc(thread.updatedAtIso ?? thread.updatedAt),
  };
}

export interface AgentRunRecord {
  readonly id: AgentRunId;
  readonly threadId: AgentThreadId;
  readonly ownerId: OwnerId;
  readonly rootAgentId: string | null;
  readonly status: AgentRunStatus;
  readonly activeSkillHandles: readonly string[];
  readonly maxHops: number;
  readonly maxSteps: number;
  readonly hopCount: number;
  readonly stepCount: number;
  readonly errorMessage: string;
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly startedAtIso?: string | null | undefined;
  readonly completedAtIso?: string | null | undefined;
  readonly createdAtIso?: string | undefined;
  readonly updatedAtIso?: string | undefined;
}

export interface AgentRunJson {
  readonly id: string;
  readonly thread_id: string;
  readonly owner_id: string;
  readonly root_agent_id: string | null;
  readonly status: AgentRunStatus;
  readonly active_skill_handles: string[];
  readonly max_hops: number;
  readonly max_steps: number;
  readonly hop_count: number;
  readonly step_count: number;
  readonly error_message: string;
  readonly started_at: string | null;
  readonly completed_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

function formatOptionalTimestamp(iso: string | null | undefined, date: Date | null): string | null {
  if (iso !== undefined && iso !== null) {
    return formatRfc3339Utc(iso);
  }
  return date !== null ? formatRfc3339Utc(date) : null;
}

export function toAgentRunJson(run: AgentRunRecord): AgentRunJson {
  return {
    id: run.id,
    thread_id: run.threadId,
    owner_id: run.ownerId,
    root_agent_id: run.rootAgentId,
    status: run.status,
    active_skill_handles: [...run.activeSkillHandles],
    max_hops: run.maxHops,
    max_steps: run.maxSteps,
    hop_count: run.hopCount,
    step_count: run.stepCount,
    error_message: run.errorMessage,
    started_at: formatOptionalTimestamp(run.startedAtIso, run.startedAt),
    completed_at: formatOptionalTimestamp(run.completedAtIso, run.completedAt),
    created_at: formatRfc3339Utc(run.createdAtIso ?? run.createdAt),
    updated_at: formatRfc3339Utc(run.updatedAtIso ?? run.updatedAt),
  };
}

export interface AgentMessageRecord {
  readonly id: AgentMessageId;
  readonly threadId: AgentThreadId;
  readonly runId: AgentRunId | null;
  readonly ownerId: OwnerId;
  readonly role: AgentMessageRole;
  readonly agentId: string | null;
  readonly targetAgentId: string | null;
  readonly agentHandle: string | null;
  readonly targetAgentHandle: string | null;
  readonly content: string;
  readonly metadataJson: Readonly<Record<string, unknown>>;
  readonly createdAt: Date;
  readonly createdAtIso?: string | undefined;
}

export interface AgentMessageJson {
  readonly id: string;
  readonly thread_id: string;
  readonly run_id: string | null;
  readonly owner_id: string;
  readonly role: AgentMessageRole;
  readonly agent_id: string | null;
  readonly target_agent_id: string | null;
  readonly agent_handle: string | null;
  readonly target_agent_handle: string | null;
  readonly content: string;
  readonly metadata: Record<string, unknown>;
  readonly created_at: string;
}

export function toAgentMessageJson(message: AgentMessageRecord): AgentMessageJson {
  return {
    id: message.id,
    thread_id: message.threadId,
    run_id: message.runId,
    owner_id: message.ownerId,
    role: message.role,
    agent_id: message.agentId,
    target_agent_id: message.targetAgentId,
    agent_handle: message.agentHandle,
    target_agent_handle: message.targetAgentHandle,
    content: message.content,
    metadata: { ...message.metadataJson },
    created_at: formatRfc3339Utc(message.createdAtIso ?? message.createdAt),
  };
}

export interface AgentRunStepRecord {
  readonly id: AgentRunStepId;
  readonly runId: AgentRunId;
  readonly ownerId: OwnerId;
  readonly sequence: number;
  readonly stepType: AgentStepType;
  readonly agentId: string | null;
  readonly targetAgentId: string | null;
  readonly agentHandle: string | null;
  readonly targetAgentHandle: string | null;
  readonly connectorId: string | null;
  readonly toolName: string;
  readonly inputJson: Readonly<Record<string, unknown>>;
  readonly outputJson: Readonly<Record<string, unknown>>;
  readonly latencyMs: number;
  readonly tokenCount: number;
  readonly status: AgentStepStatus;
  readonly createdAt: Date;
  readonly createdAtIso?: string | undefined;
}

export interface AgentRunStepJson {
  readonly id: string;
  readonly run_id: string;
  readonly owner_id: string;
  readonly sequence: number;
  readonly step_type: AgentStepType;
  readonly agent_id: string | null;
  readonly target_agent_id: string | null;
  readonly agent_handle: string | null;
  readonly target_agent_handle: string | null;
  readonly connector_id: string | null;
  readonly tool_name: string;
  readonly input: Record<string, unknown>;
  readonly output: Record<string, unknown>;
  readonly latency_ms: number;
  readonly token_count: number;
  readonly status: AgentStepStatus;
  readonly created_at: string;
}

export function toAgentRunStepJson(step: AgentRunStepRecord): AgentRunStepJson {
  return {
    id: step.id,
    run_id: step.runId,
    owner_id: step.ownerId,
    sequence: step.sequence,
    step_type: step.stepType,
    agent_id: step.agentId,
    target_agent_id: step.targetAgentId,
    agent_handle: step.agentHandle,
    target_agent_handle: step.targetAgentHandle,
    connector_id: step.connectorId,
    tool_name: step.toolName,
    input: { ...step.inputJson },
    output: { ...step.outputJson },
    latency_ms: step.latencyMs,
    token_count: step.tokenCount,
    status: step.status,
    created_at: formatRfc3339Utc(step.createdAtIso ?? step.createdAt),
  };
}

export interface SubAgentSpanRecord {
  readonly id: SubAgentSpanId;
  readonly runId: AgentRunId;
  readonly ownerId: OwnerId;
  readonly parentAgentId: string | null;
  readonly parentAgentHandle: string | null;
  readonly label: string;
  readonly task: string;
  readonly status: SubAgentSpanStatus;
  readonly resultText: string;
  readonly metadataJson: Readonly<Record<string, unknown>>;
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
  readonly createdAt: Date;
  readonly startedAtIso?: string | null | undefined;
  readonly completedAtIso?: string | null | undefined;
  readonly createdAtIso?: string | undefined;
}

export interface SubAgentSpanJson {
  readonly id: string;
  readonly run_id: string;
  readonly owner_id: string;
  readonly parent_agent_id: string | null;
  readonly parent_agent_handle: string | null;
  readonly label: string;
  readonly task: string;
  readonly status: SubAgentSpanStatus;
  readonly result_text: string;
  readonly metadata: Record<string, unknown>;
  readonly started_at: string | null;
  readonly completed_at: string | null;
  readonly created_at: string;
}

export function toSubAgentSpanJson(span: SubAgentSpanRecord): SubAgentSpanJson {
  return {
    id: span.id,
    run_id: span.runId,
    owner_id: span.ownerId,
    parent_agent_id: span.parentAgentId,
    parent_agent_handle: span.parentAgentHandle,
    label: span.label,
    task: span.task,
    status: span.status,
    result_text: span.resultText,
    metadata: { ...span.metadataJson },
    started_at: formatOptionalTimestamp(span.startedAtIso, span.startedAt),
    completed_at: formatOptionalTimestamp(span.completedAtIso, span.completedAt),
    created_at: formatRfc3339Utc(span.createdAtIso ?? span.createdAt),
  };
}

export interface ToolApprovalRecord {
  readonly id: ToolApprovalId;
  readonly runId: AgentRunId;
  readonly ownerId: OwnerId;
  readonly agentId: string | null;
  readonly agentHandle: string | null;
  readonly connectorId: string | null;
  readonly connectorSlug: string | null;
  readonly connectorName: string | null;
  readonly toolName: string;
  readonly argumentsJson: Readonly<Record<string, unknown>>;
  readonly status: ToolApprovalStatus;
  readonly decisionNote: string;
  readonly resultJson: Readonly<Record<string, unknown>>;
  readonly decidedAt: Date | null;
  readonly createdAt: Date;
  readonly decidedAtIso?: string | null | undefined;
  readonly createdAtIso?: string | undefined;
}

export interface ToolApprovalJson {
  readonly id: string;
  readonly run_id: string;
  readonly owner_id: string;
  readonly agent_id: string | null;
  readonly agent_handle: string | null;
  readonly connector_id: string | null;
  readonly connector_slug: string | null;
  readonly connector_name: string | null;
  readonly tool_name: string;
  readonly arguments: Record<string, unknown>;
  readonly status: ToolApprovalStatus;
  readonly decision_note: string;
  readonly result: Record<string, unknown>;
  readonly decided_at: string | null;
  readonly created_at: string;
}

export function toToolApprovalJson(approval: ToolApprovalRecord): ToolApprovalJson {
  return {
    id: approval.id,
    run_id: approval.runId,
    owner_id: approval.ownerId,
    agent_id: approval.agentId,
    agent_handle: approval.agentHandle,
    connector_id: approval.connectorId,
    connector_slug: approval.connectorSlug,
    connector_name: approval.connectorName,
    tool_name: approval.toolName,
    arguments: { ...approval.argumentsJson },
    status: approval.status,
    decision_note: approval.decisionNote,
    result: { ...approval.resultJson },
    decided_at: formatOptionalTimestamp(approval.decidedAtIso, approval.decidedAt),
    created_at: formatRfc3339Utc(approval.createdAtIso ?? approval.createdAt),
  };
}

export interface AgentThreadDetailRecord {
  readonly thread: AgentThreadRecord;
  readonly messages: readonly AgentMessageRecord[];
  readonly runs: readonly AgentRunRecord[];
  readonly steps: readonly AgentRunStepRecord[];
  readonly subAgentSpans: readonly SubAgentSpanRecord[];
  readonly toolApprovals: readonly ToolApprovalRecord[];
}

export interface AgentThreadDetailJson {
  readonly thread: AgentThreadJson;
  readonly messages: AgentMessageJson[];
  readonly runs: AgentRunJson[];
  readonly steps: AgentRunStepJson[];
  readonly sub_agent_spans: SubAgentSpanJson[];
  readonly tool_approvals: ToolApprovalJson[];
}

export function toAgentThreadDetailJson(detail: AgentThreadDetailRecord): AgentThreadDetailJson {
  return {
    thread: toAgentThreadJson(detail.thread),
    messages: detail.messages.map(toAgentMessageJson),
    runs: detail.runs.map(toAgentRunJson),
    steps: detail.steps.map(toAgentRunStepJson),
    sub_agent_spans: detail.subAgentSpans.map(toSubAgentSpanJson),
    tool_approvals: detail.toolApprovals.map(toToolApprovalJson),
  };
}

export interface AgentRunDetailRecord {
  readonly run: AgentRunRecord;
  readonly messages: readonly AgentMessageRecord[];
  readonly steps: readonly AgentRunStepRecord[];
  readonly subAgentSpans: readonly SubAgentSpanRecord[];
  readonly toolApprovals: readonly ToolApprovalRecord[];
}

export interface AgentRunDetailJson {
  readonly run: AgentRunJson;
  readonly messages: AgentMessageJson[];
  readonly steps: AgentRunStepJson[];
  readonly sub_agent_spans: SubAgentSpanJson[];
  readonly tool_approvals: ToolApprovalJson[];
}

export function toAgentRunDetailJson(detail: AgentRunDetailRecord): AgentRunDetailJson {
  return {
    run: toAgentRunJson(detail.run),
    messages: detail.messages.map(toAgentMessageJson),
    steps: detail.steps.map(toAgentRunStepJson),
    sub_agent_spans: detail.subAgentSpans.map(toSubAgentSpanJson),
    tool_approvals: detail.toolApprovals.map(toToolApprovalJson),
  };
}

interface AgentRunEventBase {
  readonly seq: number;
  readonly run_id: string;
  readonly thread_id: string;
  readonly timestamp: string;
}

export type AgentRunEvent =
  | (AgentRunEventBase & {
      readonly type: 'run_started';
      readonly root_agent_handle: string;
      readonly active_skill_handles: string[];
      readonly max_hops: number;
      readonly max_steps: number;
    })
  | (AgentRunEventBase & {
      readonly type: 'agent_state';
      readonly agent_handle: string;
      readonly state: AgentLiveState;
      readonly detail: string;
    })
  | (AgentRunEventBase & {
      readonly type: 'token_delta';
      readonly agent_handle: string;
      readonly message_id: string;
      readonly delta: string;
    })
  | (AgentRunEventBase & {
      readonly type: 'message_created';
      readonly message: AgentMessageJson;
    })
  | (AgentRunEventBase & {
      readonly type: 'handoff';
      readonly from_agent_handle: string;
      readonly to_agent_handle: string;
      readonly reason: string;
      readonly hop_count: number;
    })
  | (AgentRunEventBase & {
      readonly type: 'sub_agent_spawned';
      readonly span: SubAgentSpanJson;
    })
  | (AgentRunEventBase & {
      readonly type: 'sub_agent_updated';
      readonly span: SubAgentSpanJson;
    })
  | (AgentRunEventBase & {
      readonly type: 'step_recorded';
      readonly step: AgentRunStepJson;
    })
  | (AgentRunEventBase & {
      readonly type: 'tool_call';
      readonly agent_handle: string;
      readonly connector_slug: string;
      readonly connector_kind?: ConnectorKind | undefined;
      readonly tool_name: string;
      readonly status: AgentStepStatus;
      readonly summary: string;
    })
  | (AgentRunEventBase & {
      readonly type: 'approval_requested';
      readonly approval: ToolApprovalJson;
    })
  | (AgentRunEventBase & {
      readonly type: 'approval_resolved';
      readonly approval: ToolApprovalJson;
    })
  | (AgentRunEventBase & {
      readonly type: 'run_completed';
      readonly run: AgentRunJson;
    })
  | (AgentRunEventBase & {
      readonly type: 'run_cancelled';
      readonly run: AgentRunJson;
      readonly reason: string;
    })
  | (AgentRunEventBase & {
      readonly type: 'run_failed';
      readonly run: AgentRunJson;
      readonly error_message: string;
      readonly guardrail_triggered: boolean;
    });

export type AgentRunEventPayload =
  | Omit<Extract<AgentRunEvent, { type: 'run_started' }>, keyof AgentRunEventBase>
  | Omit<Extract<AgentRunEvent, { type: 'agent_state' }>, keyof AgentRunEventBase>
  | Omit<Extract<AgentRunEvent, { type: 'token_delta' }>, keyof AgentRunEventBase>
  | Omit<Extract<AgentRunEvent, { type: 'message_created' }>, keyof AgentRunEventBase>
  | Omit<Extract<AgentRunEvent, { type: 'handoff' }>, keyof AgentRunEventBase>
  | Omit<Extract<AgentRunEvent, { type: 'sub_agent_spawned' }>, keyof AgentRunEventBase>
  | Omit<Extract<AgentRunEvent, { type: 'sub_agent_updated' }>, keyof AgentRunEventBase>
  | Omit<Extract<AgentRunEvent, { type: 'step_recorded' }>, keyof AgentRunEventBase>
  | Omit<Extract<AgentRunEvent, { type: 'tool_call' }>, keyof AgentRunEventBase>
  | Omit<Extract<AgentRunEvent, { type: 'approval_requested' }>, keyof AgentRunEventBase>
  | Omit<Extract<AgentRunEvent, { type: 'approval_resolved' }>, keyof AgentRunEventBase>
  | Omit<Extract<AgentRunEvent, { type: 'run_completed' }>, keyof AgentRunEventBase>
  | Omit<Extract<AgentRunEvent, { type: 'run_cancelled' }>, keyof AgentRunEventBase>
  | Omit<Extract<AgentRunEvent, { type: 'run_failed' }>, keyof AgentRunEventBase>;

export function isTerminalAgentRunEvent(event: AgentRunEvent): boolean {
  return (
    event.type === 'run_completed' || event.type === 'run_cancelled' || event.type === 'run_failed'
  );
}
