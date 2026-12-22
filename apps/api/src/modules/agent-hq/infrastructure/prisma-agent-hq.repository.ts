import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { z } from 'zod';

import { Prisma } from '../../../generated/prisma/client';
import { type PrismaService, QueryCanceledError } from '../../../platform/database/prisma.service';
import { formatRfc3339Utc } from '../../../platform/pagination/pagination';
import { isOwnerId } from '../../note/domain/note.model';
import {
  AgentHandleConflictError,
  AgentHqAbortedError,
  AgentNotFoundError,
  type AgentRecord,
  BuiltinConnectorProtectedError,
  ConnectorNotFoundError,
  type ConnectorRecord,
  ConnectorSlugConflictError,
  isAgentAvatarKey,
  isAgentHandle,
  isAgentId,
  isApprovalPolicy,
  isConnectorId,
  isConnectorKind,
  isConnectorSlug,
  isLlmProvider,
  isSkillHandle,
  isSkillId,
  type OwnerLlmSettingsRecord,
  SkillHandleConflictError,
  SkillNotFoundError,
  type SkillRecord,
  ToolApprovalAlreadyDecidedError,
  ToolApprovalNotFoundError,
} from '../domain/agent-hq.model';
import type {
  AgentHqRepository,
  AgentSkillLinkParams,
  ClaimPendingToolApprovalParams,
  CreateAgentMessageRecordParams,
  CreateAgentRecordParams,
  CreateAgentRunRecordParams,
  CreateAgentRunStepRecordParams,
  CreateAgentThreadRecordParams,
  CreateConnectorRecordParams,
  CreateSkillRecordParams,
  CreateSubAgentSpanRecordParams,
  CreateToolApprovalRecordParams,
  DeleteAgentParams,
  DeleteAgentThreadParams,
  DeleteConnectorParams,
  DeleteSkillParams,
  EnsureOwnerSeededParams,
  GetAgentByIdParams,
  GetAgentRunParams,
  GetAgentThreadParams,
  GetConnectorByIdParams,
  GetSkillByIdParams,
  GetToolApprovalByIdParams,
  ListRunChildrenParams,
  ListThreadMessagesParams,
  ListThreadRunsParams,
  ListToolApprovalsByOwnerParams,
  OwnerQueryParams,
  RejectPendingToolApprovalsByRunParams,
  SetAgentSkillsParams,
  UpdateAgentRecordParams,
  UpdateAgentRunRecordParams,
  UpdateAgentThreadRecordParams,
  UpdateConnectorRecordParams,
  UpdateSkillRecordParams,
  UpdateSubAgentSpanRecordParams,
  UpdateToolApprovalRecordParams,
  UpsertOwnerLlmSettingsParams,
} from '../domain/agent-hq.repository';
import {
  type AgentMessageRecord,
  AgentRunNotFoundError,
  type AgentRunRecord,
  type AgentRunStepRecord,
  AgentThreadNotFoundError,
  type AgentThreadRecord,
  isAgentMessageId,
  isAgentMessageRole,
  isAgentRunId,
  isAgentRunStatus,
  isAgentRunStepId,
  isAgentStepStatus,
  isAgentStepType,
  isAgentThreadId,
  isSubAgentSpanId,
  isSubAgentSpanStatus,
  isToolApprovalId,
  isToolApprovalStatus,
  type SubAgentSpanRecord,
  type ToolApprovalRecord,
} from '../domain/agent-orchestration.model';

const AGENT_SELECT_COLUMNS = Prisma.sql`
  a.id, a.owner_id, a.handle, a.name, a.role, a.instructions, a.avatar_key,
  a.desk_slot, a.is_seeded, a.created_at, a.updated_at,
  to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
  to_char(a.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at_iso,
  COALESCE(
    (
      SELECT array_agg(s.id::text ORDER BY s.handle ASC)
      FROM agent_skills ags
      INNER JOIN skills s ON s.id = ags.skill_id
      WHERE ags.agent_id = a.id AND s.owner_id = a.owner_id
    ),
    ARRAY[]::text[]
  ) AS skill_ids,
  COALESCE(
    (
      SELECT array_agg(s.handle ORDER BY s.handle ASC)
      FROM agent_skills ags
      INNER JOIN skills s ON s.id = ags.skill_id
      WHERE ags.agent_id = a.id AND s.owner_id = a.owner_id
    ),
    ARRAY[]::text[]
  ) AS skill_handles,
  COALESCE(
    (
      SELECT array_agg(c.slug ORDER BY c.slug ASC)
      FROM agent_connectors agc
      INNER JOIN connectors c ON c.id = agc.connector_id
      WHERE agc.agent_id = a.id AND c.owner_id = a.owner_id
    ),
    ARRAY[]::text[]
  ) AS connector_slugs
`;

const SKILL_SELECT_COLUMNS = Prisma.sql`
  s.id, s.owner_id, s.handle, s.name, s.description, s.instructions, s.allowed_connectors, s.allowed_tools,
  s.is_starter, s.created_at, s.updated_at,
  to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
  to_char(s.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at_iso,
  COALESCE(
    (
      SELECT array_agg(a.id::text ORDER BY a.created_at ASC, a.id ASC)
      FROM agent_skills ags
      INNER JOIN agents a ON a.id = ags.agent_id
      WHERE ags.skill_id = s.id AND a.owner_id = s.owner_id
    ),
    ARRAY[]::text[]
  ) AS equipped_agent_ids
`;

const CONNECTOR_SELECT_COLUMNS = Prisma.sql`
  id, owner_id, slug, name, kind, description, config_json, encrypted_headers,
  approval_policy, enabled, is_builtin, created_at, updated_at,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
  to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at_iso
`;

const LLM_SETTINGS_SELECT_COLUMNS = Prisma.sql`
  owner_id, provider, base_url, model, encrypted_api_key, updated_at,
  to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at_iso
`;

const THREAD_SELECT_COLUMNS = Prisma.sql`
  id, owner_id, title, created_at, updated_at,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
  to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at_iso
`;

const RUN_SELECT_COLUMNS = Prisma.sql`
  id, thread_id, owner_id, root_agent_id, status, active_skill_handles,
  max_hops, max_steps, hop_count, step_count, error_message,
  started_at, completed_at, created_at, updated_at,
  to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS started_at_iso,
  to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at_iso,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
  to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at_iso
`;

const MESSAGE_SELECT_COLUMNS = Prisma.sql`
  m.id, m.thread_id, m.run_id, m.owner_id, m.role, m.agent_id, m.target_agent_id,
  COALESCE(a.handle, m.metadata_json->>'agent_handle') AS agent_handle,
  COALESCE(ta.handle, m.metadata_json->>'target_agent_handle') AS target_agent_handle,
  m.content, m.metadata_json, m.created_at,
  to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso
`;

const RUN_STEP_SELECT_COLUMNS = Prisma.sql`
  s.id, s.run_id, s.owner_id, s.sequence, s.step_type,
  s.agent_id, s.target_agent_id,
  COALESCE(a.handle, s.input_json->>'agent_handle', s.input_json->>'from_agent_handle') AS agent_handle,
  COALESCE(ta.handle, s.input_json->>'target_agent_handle', s.input_json->>'to_agent_handle') AS target_agent_handle,
  s.connector_id, s.tool_name, s.input_json, s.output_json,
  s.latency_ms, s.token_count, s.status, s.created_at,
  to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso
`;

const SUB_AGENT_SPAN_SELECT_COLUMNS = Prisma.sql`
  sp.id, sp.run_id, sp.owner_id, sp.parent_agent_id,
  COALESCE(a.handle, sp.metadata_json->>'parent_agent_handle') AS parent_agent_handle,
  sp.label, sp.task, sp.status, sp.result_text, sp.metadata_json,
  sp.started_at, sp.completed_at, sp.created_at,
  to_char(sp.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS started_at_iso,
  to_char(sp.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at_iso,
  to_char(sp.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso
`;

const TOOL_APPROVAL_SELECT_COLUMNS = Prisma.sql`
  ta.id, ta.run_id, ta.owner_id, ta.agent_id,
  a.handle AS agent_handle,
  ta.connector_id,
  c.slug AS connector_slug,
  c.name AS connector_name,
  ta.tool_name, ta.arguments_json,
  ta.status, ta.decision_note, ta.result_json, ta.decided_at, ta.created_at,
  to_char(ta.decided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS decided_at_iso,
  to_char(ta.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso
`;

const rawAgentRowSchema = z.object({
  id: z.string().refine(isAgentId, { error: 'invalid agent UUID from database' }),
  owner_id: z.string().refine(isOwnerId, { error: 'invalid owner_id from database' }),
  handle: z.string().refine(isAgentHandle, { error: 'invalid agent handle from database' }),
  name: z.string(),
  role: z.string(),
  instructions: z.string(),
  avatar_key: z.string().refine(isAgentAvatarKey, { error: 'invalid avatar_key from database' }),
  desk_slot: z.coerce.number().int(),
  is_seeded: z.boolean(),
  skill_ids: z.array(z.string()),
  skill_handles: z.array(z.string()),
  connector_slugs: z.array(z.string()),
  created_at: z.union([z.date(), z.string()]),
  updated_at: z.union([z.date(), z.string()]),
  created_at_iso: z.string(),
  updated_at_iso: z.string(),
});

const rawSkillRowSchema = z.object({
  id: z.string().refine(isSkillId, { error: 'invalid skill UUID from database' }),
  owner_id: z.string().refine(isOwnerId, { error: 'invalid owner_id from database' }),
  handle: z.string().refine(isSkillHandle, { error: 'invalid skill handle from database' }),
  name: z.string(),
  description: z.string(),
  instructions: z.string(),
  allowed_connectors: z.array(z.string()),
  allowed_tools: z.array(z.string()),
  is_starter: z.boolean(),
  equipped_agent_ids: z.array(z.string()),
  created_at: z.union([z.date(), z.string()]),
  updated_at: z.union([z.date(), z.string()]),
  created_at_iso: z.string(),
  updated_at_iso: z.string(),
});

const rawConnectorRowSchema = z.object({
  id: z.string().refine(isConnectorId, { error: 'invalid connector UUID from database' }),
  owner_id: z.string().refine(isOwnerId, { error: 'invalid owner_id from database' }),
  slug: z.string().refine(isConnectorSlug, { error: 'invalid connector slug from database' }),
  name: z.string(),
  kind: z.string().refine(isConnectorKind, { error: 'invalid connector kind from database' }),
  description: z.string(),
  config_json: z.record(z.string(), z.unknown()),
  encrypted_headers: z.string().nullable(),
  approval_policy: z
    .string()
    .refine(isApprovalPolicy, { error: 'invalid approval policy from database' }),
  enabled: z.boolean(),
  is_builtin: z.boolean(),
  created_at: z.union([z.date(), z.string()]),
  updated_at: z.union([z.date(), z.string()]),
  created_at_iso: z.string(),
  updated_at_iso: z.string(),
});

const rawLlmSettingsRowSchema = z.object({
  owner_id: z.string().refine(isOwnerId, { error: 'invalid owner_id from database' }),
  provider: z.string().refine(isLlmProvider, { error: 'invalid llm provider from database' }),
  base_url: z.string(),
  model: z.string(),
  encrypted_api_key: z.string().nullable(),
  updated_at: z.union([z.date(), z.string()]),
  updated_at_iso: z.string(),
});

const rawThreadRowSchema = z.object({
  id: z.string().refine(isAgentThreadId, { error: 'invalid thread UUID from database' }),
  owner_id: z.string().refine(isOwnerId, { error: 'invalid owner_id from database' }),
  title: z.string(),
  created_at: z.union([z.date(), z.string()]),
  updated_at: z.union([z.date(), z.string()]),
  created_at_iso: z.string(),
  updated_at_iso: z.string(),
});

const rawRunRowSchema = z.object({
  id: z.string().refine(isAgentRunId, { error: 'invalid run UUID from database' }),
  thread_id: z.string().refine(isAgentThreadId, { error: 'invalid thread UUID from database' }),
  owner_id: z.string().refine(isOwnerId, { error: 'invalid owner_id from database' }),
  root_agent_id: z.string().nullable(),
  status: z.string().refine(isAgentRunStatus, { error: 'invalid run status from database' }),
  active_skill_handles: z.array(z.string()),
  max_hops: z.coerce.number().int(),
  max_steps: z.coerce.number().int(),
  hop_count: z.coerce.number().int(),
  step_count: z.coerce.number().int(),
  error_message: z.string(),
  started_at: z.union([z.date(), z.string()]).nullable(),
  completed_at: z.union([z.date(), z.string()]).nullable(),
  created_at: z.union([z.date(), z.string()]),
  updated_at: z.union([z.date(), z.string()]),
  started_at_iso: z.string().nullable(),
  completed_at_iso: z.string().nullable(),
  created_at_iso: z.string(),
  updated_at_iso: z.string(),
});

const rawMessageRowSchema = z.object({
  id: z.string().refine(isAgentMessageId, { error: 'invalid message UUID from database' }),
  thread_id: z.string().refine(isAgentThreadId, { error: 'invalid thread UUID from database' }),
  run_id: z.string().refine(isAgentRunId, { error: 'invalid run UUID from database' }).nullable(),
  owner_id: z.string().refine(isOwnerId, { error: 'invalid owner_id from database' }),
  role: z.string().refine(isAgentMessageRole, { error: 'invalid message role from database' }),
  agent_id: z.string().nullable(),
  target_agent_id: z.string().nullable(),
  agent_handle: z.string().nullable(),
  target_agent_handle: z.string().nullable(),
  content: z.string(),
  metadata_json: z.record(z.string(), z.unknown()),
  created_at: z.union([z.date(), z.string()]),
  created_at_iso: z.string(),
});

const rawRunStepRowSchema = z.object({
  id: z.string().refine(isAgentRunStepId, { error: 'invalid step UUID from database' }),
  run_id: z.string().refine(isAgentRunId, { error: 'invalid run UUID from database' }),
  owner_id: z.string().refine(isOwnerId, { error: 'invalid owner_id from database' }),
  sequence: z.coerce.number().int(),
  step_type: z.string().refine(isAgentStepType, { error: 'invalid step_type from database' }),
  agent_id: z.string().nullable(),
  target_agent_id: z.string().nullable(),
  agent_handle: z.string().nullable(),
  target_agent_handle: z.string().nullable(),
  connector_id: z.string().nullable(),
  tool_name: z.string(),
  input_json: z.record(z.string(), z.unknown()),
  output_json: z.record(z.string(), z.unknown()),
  latency_ms: z.coerce.number().int(),
  token_count: z.coerce.number().int(),
  status: z.string().refine(isAgentStepStatus, { error: 'invalid step status from database' }),
  created_at: z.union([z.date(), z.string()]),
  created_at_iso: z.string(),
});

const rawSubAgentSpanRowSchema = z.object({
  id: z.string().refine(isSubAgentSpanId, { error: 'invalid span UUID from database' }),
  run_id: z.string().refine(isAgentRunId, { error: 'invalid run UUID from database' }),
  owner_id: z.string().refine(isOwnerId, { error: 'invalid owner_id from database' }),
  parent_agent_id: z.string().nullable(),
  parent_agent_handle: z.string().nullable(),
  label: z.string(),
  task: z.string(),
  status: z
    .string()
    .refine(isSubAgentSpanStatus, { error: 'invalid sub_agent span status from database' }),
  result_text: z.string(),
  metadata_json: z.record(z.string(), z.unknown()),
  started_at: z.union([z.date(), z.string()]).nullable(),
  completed_at: z.union([z.date(), z.string()]).nullable(),
  created_at: z.union([z.date(), z.string()]),
  started_at_iso: z.string().nullable(),
  completed_at_iso: z.string().nullable(),
  created_at_iso: z.string(),
});

const rawToolApprovalRowSchema = z.object({
  id: z.string().refine(isToolApprovalId, { error: 'invalid tool approval UUID from database' }),
  run_id: z.string().refine(isAgentRunId, { error: 'invalid run UUID from database' }),
  owner_id: z.string().refine(isOwnerId, { error: 'invalid owner_id from database' }),
  agent_id: z.string().nullable(),
  agent_handle: z.string().nullable(),
  connector_id: z.string().nullable(),
  connector_slug: z.string().nullable(),
  connector_name: z.string().nullable(),
  tool_name: z.string(),
  arguments_json: z.record(z.string(), z.unknown()),
  status: z
    .string()
    .refine(isToolApprovalStatus, { error: 'invalid tool approval status from database' }),
  decision_note: z.string(),
  result_json: z.record(z.string(), z.unknown()),
  decided_at: z.union([z.date(), z.string()]).nullable(),
  created_at: z.union([z.date(), z.string()]),
  decided_at_iso: z.string().nullable(),
  created_at_iso: z.string(),
});

const rawAgentRowsSchema = z.array(rawAgentRowSchema);
const rawSkillRowsSchema = z.array(rawSkillRowSchema);
const rawConnectorRowsSchema = z.array(rawConnectorRowSchema);
const rawLlmSettingsRowsSchema = z.array(rawLlmSettingsRowSchema);
const rawThreadRowsSchema = z.array(rawThreadRowSchema);
const rawRunRowsSchema = z.array(rawRunRowSchema);
const rawMessageRowsSchema = z.array(rawMessageRowSchema);
const rawRunStepRowsSchema = z.array(rawRunStepRowSchema);
const rawSubAgentSpanRowsSchema = z.array(rawSubAgentSpanRowSchema);
const rawToolApprovalRowsSchema = z.array(rawToolApprovalRowSchema);
const seedMarkerRowsSchema = z.array(z.object({ owner_id: z.string() }));
const idRowsSchema = z.array(z.object({ id: z.string() }));

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function rawAgentToDomain(row: z.infer<typeof rawAgentRowSchema>): AgentRecord {
  return {
    id: row.id,
    ownerId: row.owner_id,
    handle: row.handle,
    name: row.name,
    role: row.role,
    instructions: row.instructions,
    avatarKey: row.avatar_key,
    deskSlot: row.desk_slot,
    isSeeded: row.is_seeded,
    skillIds: row.skill_ids,
    skillHandles: row.skill_handles,
    connectorSlugs: row.connector_slugs,
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
    createdAtIso: formatRfc3339Utc(row.created_at_iso),
    updatedAtIso: formatRfc3339Utc(row.updated_at_iso),
  };
}

function rawSkillToDomain(row: z.infer<typeof rawSkillRowSchema>): SkillRecord {
  return {
    id: row.id,
    ownerId: row.owner_id,
    handle: row.handle,
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    allowedConnectors: row.allowed_connectors,
    allowedTools: row.allowed_tools,
    isStarter: row.is_starter,
    equippedAgentIds: row.equipped_agent_ids,
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
    createdAtIso: formatRfc3339Utc(row.created_at_iso),
    updatedAtIso: formatRfc3339Utc(row.updated_at_iso),
  };
}

function rawConnectorToDomain(row: z.infer<typeof rawConnectorRowSchema>): ConnectorRecord {
  return {
    id: row.id,
    ownerId: row.owner_id,
    slug: row.slug,
    name: row.name,
    kind: row.kind,
    description: row.description,
    configJson: row.config_json,
    encryptedHeaders: row.encrypted_headers,
    approvalPolicy: row.approval_policy,
    enabled: row.enabled,
    isBuiltin: row.is_builtin,
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
    createdAtIso: formatRfc3339Utc(row.created_at_iso),
    updatedAtIso: formatRfc3339Utc(row.updated_at_iso),
  };
}

function rawLlmSettingsToDomain(
  row: z.infer<typeof rawLlmSettingsRowSchema>,
): OwnerLlmSettingsRecord {
  return {
    ownerId: row.owner_id,
    provider: row.provider,
    baseUrl: row.base_url,
    model: row.model,
    encryptedApiKey: row.encrypted_api_key,
    updatedAt: toDate(row.updated_at),
    updatedAtIso: formatRfc3339Utc(row.updated_at_iso),
  };
}

function rawThreadToDomain(row: z.infer<typeof rawThreadRowSchema>): AgentThreadRecord {
  return {
    id: row.id,
    ownerId: row.owner_id,
    title: row.title,
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
    createdAtIso: formatRfc3339Utc(row.created_at_iso),
    updatedAtIso: formatRfc3339Utc(row.updated_at_iso),
  };
}

function rawRunToDomain(row: z.infer<typeof rawRunRowSchema>): AgentRunRecord {
  return {
    id: row.id,
    threadId: row.thread_id,
    ownerId: row.owner_id,
    rootAgentId: row.root_agent_id,
    status: row.status,
    activeSkillHandles: row.active_skill_handles,
    maxHops: row.max_hops,
    maxSteps: row.max_steps,
    hopCount: row.hop_count,
    stepCount: row.step_count,
    errorMessage: row.error_message,
    startedAt: row.started_at !== null ? toDate(row.started_at) : null,
    completedAt: row.completed_at !== null ? toDate(row.completed_at) : null,
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
    startedAtIso: row.started_at_iso !== null ? formatRfc3339Utc(row.started_at_iso) : null,
    completedAtIso: row.completed_at_iso !== null ? formatRfc3339Utc(row.completed_at_iso) : null,
    createdAtIso: formatRfc3339Utc(row.created_at_iso),
    updatedAtIso: formatRfc3339Utc(row.updated_at_iso),
  };
}

function rawMessageToDomain(row: z.infer<typeof rawMessageRowSchema>): AgentMessageRecord {
  return {
    id: row.id,
    threadId: row.thread_id,
    runId: row.run_id,
    ownerId: row.owner_id,
    role: row.role,
    agentId: row.agent_id,
    targetAgentId: row.target_agent_id,
    agentHandle: row.agent_handle,
    targetAgentHandle: row.target_agent_handle,
    content: row.content,
    metadataJson: row.metadata_json,
    createdAt: toDate(row.created_at),
    createdAtIso: formatRfc3339Utc(row.created_at_iso),
  };
}

function rawRunStepToDomain(row: z.infer<typeof rawRunStepRowSchema>): AgentRunStepRecord {
  return {
    id: row.id,
    runId: row.run_id,
    ownerId: row.owner_id,
    sequence: row.sequence,
    stepType: row.step_type,
    agentId: row.agent_id,
    targetAgentId: row.target_agent_id,
    agentHandle: row.agent_handle,
    targetAgentHandle: row.target_agent_handle,
    connectorId: row.connector_id,
    toolName: row.tool_name,
    inputJson: row.input_json,
    outputJson: row.output_json,
    latencyMs: row.latency_ms,
    tokenCount: row.token_count,
    status: row.status,
    createdAt: toDate(row.created_at),
    createdAtIso: formatRfc3339Utc(row.created_at_iso),
  };
}

function rawSubAgentSpanToDomain(
  row: z.infer<typeof rawSubAgentSpanRowSchema>,
): SubAgentSpanRecord {
  return {
    id: row.id,
    runId: row.run_id,
    ownerId: row.owner_id,
    parentAgentId: row.parent_agent_id,
    parentAgentHandle: row.parent_agent_handle,
    label: row.label,
    task: row.task,
    status: row.status,
    resultText: row.result_text,
    metadataJson: row.metadata_json,
    startedAt: row.started_at !== null ? toDate(row.started_at) : null,
    completedAt: row.completed_at !== null ? toDate(row.completed_at) : null,
    createdAt: toDate(row.created_at),
    startedAtIso: row.started_at_iso !== null ? formatRfc3339Utc(row.started_at_iso) : null,
    completedAtIso: row.completed_at_iso !== null ? formatRfc3339Utc(row.completed_at_iso) : null,
    createdAtIso: formatRfc3339Utc(row.created_at_iso),
  };
}

function rawToolApprovalToDomain(
  row: z.infer<typeof rawToolApprovalRowSchema>,
): ToolApprovalRecord {
  return {
    id: row.id,
    runId: row.run_id,
    ownerId: row.owner_id,
    agentId: row.agent_id,
    agentHandle: row.agent_handle,
    connectorId: row.connector_id,
    connectorSlug: row.connector_slug,
    connectorName: row.connector_name,
    toolName: row.tool_name,
    argumentsJson: row.arguments_json,
    status: row.status,
    decisionNote: row.decision_note,
    resultJson: row.result_json,
    decidedAt: row.decided_at !== null ? toDate(row.decided_at) : null,
    createdAt: toDate(row.created_at),
    decidedAtIso: row.decided_at_iso !== null ? formatRfc3339Utc(row.decided_at_iso) : null,
    createdAtIso: formatRfc3339Utc(row.created_at_iso),
  };
}

function isUniqueConstraintError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const code = 'code' in err ? err.code : undefined;
  if (code === '23505' || code === 'P2002') {
    return true;
  }
  if ('meta' in err && typeof err.meta === 'object' && err.meta !== null) {
    const metaCode = 'code' in err.meta ? err.meta.code : undefined;
    if (metaCode === '23505') {
      return true;
    }
  }
  if ('cause' in err && err.cause !== undefined) {
    return isUniqueConstraintError(err.cause);
  }
  const message = err instanceof Error ? err.message : '';
  return (
    message.includes('uq_agents_owner_handle') ||
    message.includes('uq_skills_owner_handle') ||
    message.includes('uq_connectors_owner_slug') ||
    message.includes('23505')
  );
}

function translateDbError(
  err: unknown,
  conflict?:
    | { readonly entity: 'agent' | 'skill'; readonly handle: string }
    | { readonly entity: 'connector'; readonly slug: string },
): never {
  if (err instanceof QueryCanceledError) {
    throw new AgentHqAbortedError(err.message);
  }
  if (conflict !== undefined && isUniqueConstraintError(err)) {
    if (conflict.entity === 'skill') {
      throw new SkillHandleConflictError(conflict.handle);
    }
    if (conflict.entity === 'connector') {
      throw new ConnectorSlugConflictError(conflict.slug);
    }
    throw new AgentHandleConflictError(conflict.handle);
  }
  throw err;
}

/**
 * PostgreSQL 16 repository for Agent HQ backed by Prisma 7 (`@prisma/adapter-pg`).
 * Scopes every read and write by `owner_id` and uses a transaction-scoped advisory
 * lock for atomic, race-free idempotent workspace seeding.
 */
@Injectable()
export class PrismaAgentHqRepository implements AgentHqRepository {
  constructor(private readonly prisma: PrismaService) {}

  async ensureOwnerSeeded(params: EnsureOwnerSeededParams): Promise<void> {
    const { ownerId, agents, skills, connectors, signal, timeoutMs } = params;
    try {
      // Fast-path read without acquiring a write lock on every request.
      const existingMarker: unknown = await this.prisma.withCancellation(
        { signal, timeoutMs },
        async (db) =>
          db.$queryRaw`
            SELECT owner_id FROM agent_workspace_seeds WHERE owner_id = ${ownerId}
          `,
      );
      if (seedMarkerRowsSchema.parse(existingMarker).length > 0) {
        return;
      }

      await this.prisma.withCancellation({ signal, timeoutMs: timeoutMs ?? 30_000 }, async (db) => {
        const lockKey = `agent_hq_seed:${ownerId}`;
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

        const insertedRaw: unknown = await db.$queryRaw`
            INSERT INTO agent_workspace_seeds (owner_id)
            VALUES (${ownerId})
            ON CONFLICT (owner_id) DO NOTHING
            RETURNING owner_id
          `;
        if (seedMarkerRowsSchema.parse(insertedRaw).length === 0) {
          return;
        }

        const baseTime = Date.now();
        const connectorIdBySlug = new Map<string, string>();
        const skillIdByHandle = new Map<string, string>();

        for (const [idx, bp] of connectors.entries()) {
          const id = randomUUID();
          const ts = new Date(baseTime + idx);
          await db.$executeRaw`
              INSERT INTO connectors (
                id, owner_id, slug, name, kind, description, config_json,
                encrypted_headers, approval_policy, enabled, is_builtin, created_at, updated_at
              )
              VALUES (
                ${id}::uuid,
                ${ownerId},
                ${bp.slug},
                ${bp.name},
                ${bp.kind},
                ${bp.description},
                ${JSON.stringify(bp.configJson)}::jsonb,
                NULL,
                ${bp.approvalPolicy},
                TRUE,
                TRUE,
                ${ts},
                ${ts}
              )
              ON CONFLICT (owner_id, slug) DO NOTHING
            `;
          connectorIdBySlug.set(bp.slug, id);
        }

        for (const [idx, bp] of skills.entries()) {
          const id = randomUUID();
          const ts = new Date(baseTime + idx);
          await db.$executeRaw`
              INSERT INTO skills (
                id, owner_id, handle, name, description, instructions,
                allowed_connectors, allowed_tools, is_starter, created_at, updated_at
              )
              VALUES (
                ${id}::uuid,
                ${ownerId},
                ${bp.handle},
                ${bp.name},
                ${bp.description},
                ${bp.instructions},
                ${[...bp.allowedConnectors]}::text[],
                ${[...bp.allowedTools]}::text[],
                TRUE,
                ${ts},
                ${ts}
              )
              ON CONFLICT (owner_id, handle) DO NOTHING
            `;
          skillIdByHandle.set(bp.handle, id);
        }

        for (const [idx, bp] of agents.entries()) {
          const id = randomUUID();
          const ts = new Date(baseTime + idx);
          await db.$executeRaw`
              INSERT INTO agents (
                id, owner_id, handle, name, role, instructions,
                avatar_key, desk_slot, is_seeded, created_at, updated_at
              )
              VALUES (
                ${id}::uuid,
                ${ownerId},
                ${bp.handle},
                ${bp.name},
                ${bp.role},
                ${bp.instructions},
                ${bp.avatarKey},
                ${bp.deskSlot},
                TRUE,
                ${ts},
                ${ts}
              )
              ON CONFLICT (owner_id, handle) DO NOTHING
            `;

          for (const skillHandle of bp.skillHandles) {
            const skillId = skillIdByHandle.get(skillHandle);
            if (skillId !== undefined) {
              await db.$executeRaw`
                  INSERT INTO agent_skills (agent_id, skill_id)
                  VALUES (${id}::uuid, ${skillId}::uuid)
                  ON CONFLICT (agent_id, skill_id) DO NOTHING
                `;
            }
          }

          for (const connectorSlug of bp.connectorSlugs) {
            const connectorId = connectorIdBySlug.get(connectorSlug);
            if (connectorId !== undefined) {
              await db.$executeRaw`
                  INSERT INTO agent_connectors (agent_id, connector_id)
                  VALUES (${id}::uuid, ${connectorId}::uuid)
                  ON CONFLICT (agent_id, connector_id) DO NOTHING
                `;
            }
          }
        }
      });
    } catch (err) {
      translateDbError(err);
    }
  }

  async listAgents(params: OwnerQueryParams): Promise<AgentRecord[]> {
    const { ownerId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${AGENT_SELECT_COLUMNS}
          FROM agents a
          WHERE a.owner_id = ${ownerId}
          ORDER BY a.created_at ASC, a.id ASC
        `;
        return rawAgentRowsSchema.parse(rawRows).map(rawAgentToDomain);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async getAgentById(params: GetAgentByIdParams): Promise<AgentRecord> {
    const { ownerId, agentId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${AGENT_SELECT_COLUMNS}
          FROM agents a
          WHERE a.id = ${agentId}::uuid
            AND a.owner_id = ${ownerId}
        `;
        const row = rawAgentRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new AgentNotFoundError();
        }
        return rawAgentToDomain(row);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async createAgent(params: CreateAgentRecordParams): Promise<AgentRecord> {
    const {
      ownerId,
      id,
      handle,
      name,
      role,
      instructions,
      avatarKey,
      deskSlot,
      skillIds,
      connectorIds,
      now,
      signal,
      timeoutMs,
    } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const uniqueSkillIds = skillIds !== undefined ? [...new Set(skillIds)] : undefined;
        if (uniqueSkillIds !== undefined && uniqueSkillIds.length > 0) {
          const foundRaw: unknown = await db.$queryRaw`
            SELECT id
            FROM skills
            WHERE owner_id = ${ownerId}
              AND id = ANY(${uniqueSkillIds}::uuid[])
          `;
          if (idRowsSchema.parse(foundRaw).length !== uniqueSkillIds.length) {
            throw new SkillNotFoundError();
          }
        }

        const uniqueConnectorIds =
          connectorIds !== undefined ? [...new Set(connectorIds)] : undefined;
        if (uniqueConnectorIds !== undefined && uniqueConnectorIds.length > 0) {
          const foundRaw: unknown = await db.$queryRaw`
            SELECT id
            FROM connectors
            WHERE owner_id = ${ownerId}
              AND id = ANY(${uniqueConnectorIds}::uuid[])
          `;
          if (idRowsSchema.parse(foundRaw).length !== uniqueConnectorIds.length) {
            throw new ConnectorNotFoundError();
          }
        }

        await db.$executeRaw`
          INSERT INTO agents (
            id, owner_id, handle, name, role, instructions,
            avatar_key, desk_slot, is_seeded, created_at, updated_at
          )
          VALUES (
            ${id}::uuid,
            ${ownerId},
            ${handle},
            ${name},
            ${role},
            ${instructions},
            ${avatarKey},
            ${deskSlot},
            FALSE,
            ${now},
            ${now}
          )
        `;

        if (uniqueSkillIds !== undefined && uniqueSkillIds.length > 0) {
          for (const skillId of uniqueSkillIds) {
            await db.$executeRaw`
              INSERT INTO agent_skills (agent_id, skill_id)
              VALUES (${id}::uuid, ${skillId}::uuid)
              ON CONFLICT (agent_id, skill_id) DO NOTHING
            `;
          }
        }

        if (uniqueConnectorIds !== undefined && uniqueConnectorIds.length > 0) {
          for (const connectorId of uniqueConnectorIds) {
            await db.$executeRaw`
              INSERT INTO agent_connectors (agent_id, connector_id)
              VALUES (${id}::uuid, ${connectorId}::uuid)
              ON CONFLICT (agent_id, connector_id) DO NOTHING
            `;
          }
        }

        const rawRows: unknown = await db.$queryRaw`
          SELECT ${AGENT_SELECT_COLUMNS}
          FROM agents a
          WHERE a.id = ${id}::uuid
            AND a.owner_id = ${ownerId}
        `;
        const row = rawAgentRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new Error('failed to load created agent');
        }
        return rawAgentToDomain(row);
      });
    } catch (err) {
      return translateDbError(err, { entity: 'agent', handle });
    }
  }

  async updateAgent(params: UpdateAgentRecordParams): Promise<AgentRecord> {
    const {
      ownerId,
      agentId,
      handle,
      name,
      role,
      instructions,
      avatarKey,
      deskSlot,
      skillIds,
      connectorIds,
      now,
      signal,
      timeoutMs,
    } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const existingRaw: unknown = await db.$queryRaw`
          SELECT ${AGENT_SELECT_COLUMNS}
          FROM agents a
          WHERE a.id = ${agentId}::uuid
            AND a.owner_id = ${ownerId}
        `;
        const existing = rawAgentRowsSchema.parse(existingRaw)[0];
        if (!existing) {
          throw new AgentNotFoundError();
        }

        const uniqueSkillIds = skillIds !== undefined ? [...new Set(skillIds)] : undefined;
        if (uniqueSkillIds !== undefined && uniqueSkillIds.length > 0) {
          const foundRaw: unknown = await db.$queryRaw`
            SELECT id
            FROM skills
            WHERE owner_id = ${ownerId}
              AND id = ANY(${uniqueSkillIds}::uuid[])
          `;
          if (idRowsSchema.parse(foundRaw).length !== uniqueSkillIds.length) {
            throw new SkillNotFoundError();
          }
        }

        const uniqueConnectorIds =
          connectorIds !== undefined ? [...new Set(connectorIds)] : undefined;
        if (uniqueConnectorIds !== undefined && uniqueConnectorIds.length > 0) {
          const foundRaw: unknown = await db.$queryRaw`
            SELECT id
            FROM connectors
            WHERE owner_id = ${ownerId}
              AND id = ANY(${uniqueConnectorIds}::uuid[])
          `;
          if (idRowsSchema.parse(foundRaw).length !== uniqueConnectorIds.length) {
            throw new ConnectorNotFoundError();
          }
        }

        const nextHandle = handle ?? existing.handle;
        const nextName = name ?? existing.name;
        const nextRole = role ?? existing.role;
        const nextInstructions = instructions ?? existing.instructions;
        const nextAvatarKey = avatarKey ?? existing.avatar_key;
        const nextDeskSlot = deskSlot ?? existing.desk_slot;

        await db.$executeRaw`
          UPDATE agents
          SET handle = ${nextHandle},
              name = ${nextName},
              role = ${nextRole},
              instructions = ${nextInstructions},
              avatar_key = ${nextAvatarKey},
              desk_slot = ${nextDeskSlot},
              updated_at = ${now}
          WHERE id = ${agentId}::uuid
            AND owner_id = ${ownerId}
        `;

        if (uniqueSkillIds !== undefined) {
          await db.$executeRaw`
            DELETE FROM agent_skills
            WHERE agent_id = ${agentId}::uuid
          `;
          for (const skillId of uniqueSkillIds) {
            await db.$executeRaw`
              INSERT INTO agent_skills (agent_id, skill_id)
              VALUES (${agentId}::uuid, ${skillId}::uuid)
              ON CONFLICT (agent_id, skill_id) DO NOTHING
            `;
          }
        }

        if (uniqueConnectorIds !== undefined) {
          await db.$executeRaw`
            DELETE FROM agent_connectors
            WHERE agent_id = ${agentId}::uuid
          `;
          for (const connectorId of uniqueConnectorIds) {
            await db.$executeRaw`
              INSERT INTO agent_connectors (agent_id, connector_id)
              VALUES (${agentId}::uuid, ${connectorId}::uuid)
              ON CONFLICT (agent_id, connector_id) DO NOTHING
            `;
          }
        }

        const updatedRaw: unknown = await db.$queryRaw`
          SELECT ${AGENT_SELECT_COLUMNS}
          FROM agents a
          WHERE a.id = ${agentId}::uuid
            AND a.owner_id = ${ownerId}
        `;
        const updated = rawAgentRowsSchema.parse(updatedRaw)[0];
        if (!updated) {
          throw new AgentNotFoundError();
        }
        return rawAgentToDomain(updated);
      });
    } catch (err) {
      return translateDbError(err, handle !== undefined ? { entity: 'agent', handle } : undefined);
    }
  }

  async deleteAgent(params: DeleteAgentParams): Promise<void> {
    const { ownerId, agentId, signal, timeoutMs } = params;
    try {
      await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          DELETE FROM agents
          WHERE id = ${agentId}::uuid
            AND owner_id = ${ownerId}
          RETURNING id
        `;
        if (idRowsSchema.parse(rawRows).length === 0) {
          throw new AgentNotFoundError();
        }
      });
    } catch (err) {
      translateDbError(err);
    }
  }

  async listSkills(params: OwnerQueryParams): Promise<SkillRecord[]> {
    const { ownerId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${SKILL_SELECT_COLUMNS}
          FROM skills s
          WHERE s.owner_id = ${ownerId}
          ORDER BY s.created_at ASC, s.id ASC
        `;
        return rawSkillRowsSchema.parse(rawRows).map(rawSkillToDomain);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async getSkillById(params: GetSkillByIdParams): Promise<SkillRecord> {
    const { ownerId, skillId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${SKILL_SELECT_COLUMNS}
          FROM skills s
          WHERE s.id = ${skillId}::uuid
            AND s.owner_id = ${ownerId}
        `;
        const row = rawSkillRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new SkillNotFoundError();
        }
        return rawSkillToDomain(row);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async createSkill(params: CreateSkillRecordParams): Promise<SkillRecord> {
    const {
      ownerId,
      id,
      handle,
      name,
      description,
      instructions,
      allowedConnectors,
      allowedTools,
      now,
      signal,
      timeoutMs,
    } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        await db.$executeRaw`
          INSERT INTO skills (
            id, owner_id, handle, name, description, instructions,
            allowed_connectors, allowed_tools, is_starter, created_at, updated_at
          )
          VALUES (
            ${id}::uuid,
            ${ownerId},
            ${handle},
            ${name},
            ${description},
            ${instructions},
            ${[...allowedConnectors]}::text[],
            ${[...allowedTools]}::text[],
            FALSE,
            ${now},
            ${now}
          )
        `;
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${SKILL_SELECT_COLUMNS}
          FROM skills s
          WHERE s.id = ${id}::uuid
            AND s.owner_id = ${ownerId}
        `;
        const row = rawSkillRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new Error('failed to load created skill');
        }
        return rawSkillToDomain(row);
      });
    } catch (err) {
      return translateDbError(err, { entity: 'skill', handle });
    }
  }

  async updateSkill(params: UpdateSkillRecordParams): Promise<SkillRecord> {
    const {
      ownerId,
      skillId,
      handle,
      name,
      description,
      instructions,
      allowedConnectors,
      allowedTools,
      now,
      signal,
      timeoutMs,
    } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const existingRaw: unknown = await db.$queryRaw`
          SELECT ${SKILL_SELECT_COLUMNS}
          FROM skills s
          WHERE s.id = ${skillId}::uuid
            AND s.owner_id = ${ownerId}
        `;
        const existing = rawSkillRowsSchema.parse(existingRaw)[0];
        if (!existing) {
          throw new SkillNotFoundError();
        }

        const nextHandle = handle ?? existing.handle;
        const nextName = name ?? existing.name;
        const nextDescription = description ?? existing.description;
        const nextInstructions = instructions ?? existing.instructions;
        const nextAllowedConnectors =
          allowedConnectors !== undefined ? [...allowedConnectors] : existing.allowed_connectors;
        const nextAllowedTools =
          allowedTools !== undefined ? [...allowedTools] : existing.allowed_tools;

        await db.$executeRaw`
          UPDATE skills
          SET handle = ${nextHandle},
              name = ${nextName},
              description = ${nextDescription},
              instructions = ${nextInstructions},
              allowed_connectors = ${nextAllowedConnectors}::text[],
              allowed_tools = ${nextAllowedTools}::text[],
              updated_at = ${now}
          WHERE id = ${skillId}::uuid
            AND owner_id = ${ownerId}
        `;

        const updatedRaw: unknown = await db.$queryRaw`
          SELECT ${SKILL_SELECT_COLUMNS}
          FROM skills s
          WHERE s.id = ${skillId}::uuid
            AND s.owner_id = ${ownerId}
        `;
        const updated = rawSkillRowsSchema.parse(updatedRaw)[0];
        if (!updated) {
          throw new SkillNotFoundError();
        }
        return rawSkillToDomain(updated);
      });
    } catch (err) {
      return translateDbError(err, handle !== undefined ? { entity: 'skill', handle } : undefined);
    }
  }

  async deleteSkill(params: DeleteSkillParams): Promise<void> {
    const { ownerId, skillId, signal, timeoutMs } = params;
    try {
      await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          DELETE FROM skills
          WHERE id = ${skillId}::uuid
            AND owner_id = ${ownerId}
          RETURNING id
        `;
        if (idRowsSchema.parse(rawRows).length === 0) {
          throw new SkillNotFoundError();
        }
      });
    } catch (err) {
      translateDbError(err);
    }
  }

  async setAgentSkills(params: SetAgentSkillsParams): Promise<AgentRecord> {
    const { ownerId, agentId, skillIds, now, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const agentRaw: unknown = await db.$queryRaw`
          SELECT id FROM agents
          WHERE id = ${agentId}::uuid
            AND owner_id = ${ownerId}
        `;
        if (idRowsSchema.parse(agentRaw).length === 0) {
          throw new AgentNotFoundError();
        }

        const uniqueSkillIds = [...new Set(skillIds)];
        if (uniqueSkillIds.length > 0) {
          const skillsRaw: unknown = await db.$queryRaw`
            SELECT id FROM skills
            WHERE owner_id = ${ownerId}
              AND id = ANY(${uniqueSkillIds}::uuid[])
          `;
          if (idRowsSchema.parse(skillsRaw).length !== uniqueSkillIds.length) {
            throw new SkillNotFoundError();
          }
        }

        await db.$executeRaw`
          DELETE FROM agent_skills
          WHERE agent_id = ${agentId}::uuid
        `;
        for (const skillId of uniqueSkillIds) {
          await db.$executeRaw`
            INSERT INTO agent_skills (agent_id, skill_id)
            VALUES (${agentId}::uuid, ${skillId}::uuid)
            ON CONFLICT (agent_id, skill_id) DO NOTHING
          `;
        }
        await db.$executeRaw`
          UPDATE agents
          SET updated_at = ${now}
          WHERE id = ${agentId}::uuid
            AND owner_id = ${ownerId}
        `;

        const updatedRaw: unknown = await db.$queryRaw`
          SELECT ${AGENT_SELECT_COLUMNS}
          FROM agents a
          WHERE a.id = ${agentId}::uuid
            AND a.owner_id = ${ownerId}
        `;
        const updated = rawAgentRowsSchema.parse(updatedRaw)[0];
        if (!updated) {
          throw new AgentNotFoundError();
        }
        return rawAgentToDomain(updated);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async equipAgentSkill(params: AgentSkillLinkParams): Promise<AgentRecord> {
    const { ownerId, agentId, skillId, now, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const agentRaw: unknown = await db.$queryRaw`
          SELECT id FROM agents
          WHERE id = ${agentId}::uuid
            AND owner_id = ${ownerId}
        `;
        if (idRowsSchema.parse(agentRaw).length === 0) {
          throw new AgentNotFoundError();
        }
        const skillRaw: unknown = await db.$queryRaw`
          SELECT id FROM skills
          WHERE id = ${skillId}::uuid
            AND owner_id = ${ownerId}
        `;
        if (idRowsSchema.parse(skillRaw).length === 0) {
          throw new SkillNotFoundError();
        }

        await db.$executeRaw`
          INSERT INTO agent_skills (agent_id, skill_id)
          VALUES (${agentId}::uuid, ${skillId}::uuid)
          ON CONFLICT (agent_id, skill_id) DO NOTHING
        `;
        await db.$executeRaw`
          UPDATE agents
          SET updated_at = ${now}
          WHERE id = ${agentId}::uuid
            AND owner_id = ${ownerId}
        `;

        const updatedRaw: unknown = await db.$queryRaw`
          SELECT ${AGENT_SELECT_COLUMNS}
          FROM agents a
          WHERE a.id = ${agentId}::uuid
            AND a.owner_id = ${ownerId}
        `;
        const updated = rawAgentRowsSchema.parse(updatedRaw)[0];
        if (!updated) {
          throw new AgentNotFoundError();
        }
        return rawAgentToDomain(updated);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async unequipAgentSkill(params: AgentSkillLinkParams): Promise<AgentRecord> {
    const { ownerId, agentId, skillId, now, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const agentRaw: unknown = await db.$queryRaw`
          SELECT id FROM agents
          WHERE id = ${agentId}::uuid
            AND owner_id = ${ownerId}
        `;
        if (idRowsSchema.parse(agentRaw).length === 0) {
          throw new AgentNotFoundError();
        }
        const skillRaw: unknown = await db.$queryRaw`
          SELECT id FROM skills
          WHERE id = ${skillId}::uuid
            AND owner_id = ${ownerId}
        `;
        if (idRowsSchema.parse(skillRaw).length === 0) {
          throw new SkillNotFoundError();
        }

        await db.$executeRaw`
          DELETE FROM agent_skills
          WHERE agent_id = ${agentId}::uuid
            AND skill_id = ${skillId}::uuid
        `;
        await db.$executeRaw`
          UPDATE agents
          SET updated_at = ${now}
          WHERE id = ${agentId}::uuid
            AND owner_id = ${ownerId}
        `;

        const updatedRaw: unknown = await db.$queryRaw`
          SELECT ${AGENT_SELECT_COLUMNS}
          FROM agents a
          WHERE a.id = ${agentId}::uuid
            AND a.owner_id = ${ownerId}
        `;
        const updated = rawAgentRowsSchema.parse(updatedRaw)[0];
        if (!updated) {
          throw new AgentNotFoundError();
        }
        return rawAgentToDomain(updated);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async listConnectors(params: OwnerQueryParams): Promise<ConnectorRecord[]> {
    const { ownerId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${CONNECTOR_SELECT_COLUMNS}
          FROM connectors
          WHERE owner_id = ${ownerId}
          ORDER BY created_at ASC, id ASC
        `;
        return rawConnectorRowsSchema.parse(rawRows).map(rawConnectorToDomain);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async getConnectorById(params: GetConnectorByIdParams): Promise<ConnectorRecord> {
    const { ownerId, connectorId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${CONNECTOR_SELECT_COLUMNS}
          FROM connectors
          WHERE id = ${connectorId}::uuid
            AND owner_id = ${ownerId}
        `;
        const row = rawConnectorRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new ConnectorNotFoundError();
        }
        return rawConnectorToDomain(row);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async createConnector(params: CreateConnectorRecordParams): Promise<ConnectorRecord> {
    const {
      ownerId,
      id,
      slug,
      name,
      kind,
      description,
      configJson,
      encryptedHeaders,
      approvalPolicy,
      enabled,
      now,
      signal,
      timeoutMs,
    } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          INSERT INTO connectors (
            id, owner_id, slug, name, kind, description, config_json,
            encrypted_headers, approval_policy, enabled, is_builtin, created_at, updated_at
          )
          VALUES (
            ${id}::uuid,
            ${ownerId},
            ${slug},
            ${name},
            ${kind},
            ${description},
            ${JSON.stringify(configJson)}::jsonb,
            ${encryptedHeaders},
            ${approvalPolicy},
            ${enabled},
            FALSE,
            ${now},
            ${now}
          )
          RETURNING ${CONNECTOR_SELECT_COLUMNS}
        `;
        const row = rawConnectorRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new Error('failed to create connector');
        }
        return rawConnectorToDomain(row);
      });
    } catch (err) {
      return translateDbError(err, { entity: 'connector', slug });
    }
  }

  async updateConnector(params: UpdateConnectorRecordParams): Promise<ConnectorRecord> {
    const {
      ownerId,
      connectorId,
      name,
      description,
      configJson,
      encryptedHeaders,
      approvalPolicy,
      enabled,
      now,
      signal,
      timeoutMs,
    } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const existingRaw: unknown = await db.$queryRaw`
          SELECT ${CONNECTOR_SELECT_COLUMNS}
          FROM connectors
          WHERE id = ${connectorId}::uuid
            AND owner_id = ${ownerId}
        `;
        const existing = rawConnectorRowsSchema.parse(existingRaw)[0];
        if (!existing) {
          throw new ConnectorNotFoundError();
        }

        const nextName = name ?? existing.name;
        const nextDescription = description ?? existing.description;
        const nextConfigJson = configJson ?? existing.config_json;
        const nextEncryptedHeaders =
          encryptedHeaders !== undefined ? encryptedHeaders : existing.encrypted_headers;
        const nextApprovalPolicy = approvalPolicy ?? existing.approval_policy;
        const nextEnabled = enabled ?? existing.enabled;

        const updatedRaw: unknown = await db.$queryRaw`
          UPDATE connectors
          SET name = ${nextName},
              description = ${nextDescription},
              config_json = ${JSON.stringify(nextConfigJson)}::jsonb,
              encrypted_headers = ${nextEncryptedHeaders},
              approval_policy = ${nextApprovalPolicy},
              enabled = ${nextEnabled},
              updated_at = ${now}
          WHERE id = ${connectorId}::uuid
            AND owner_id = ${ownerId}
          RETURNING ${CONNECTOR_SELECT_COLUMNS}
        `;
        const updated = rawConnectorRowsSchema.parse(updatedRaw)[0];
        if (!updated) {
          throw new ConnectorNotFoundError();
        }
        return rawConnectorToDomain(updated);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async deleteConnector(params: DeleteConnectorParams): Promise<void> {
    const { ownerId, connectorId, signal, timeoutMs } = params;
    try {
      await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const existingRaw: unknown = await db.$queryRaw`
          SELECT ${CONNECTOR_SELECT_COLUMNS}
          FROM connectors
          WHERE id = ${connectorId}::uuid
            AND owner_id = ${ownerId}
        `;
        const existing = rawConnectorRowsSchema.parse(existingRaw)[0];
        if (!existing) {
          throw new ConnectorNotFoundError();
        }
        if (existing.is_builtin) {
          throw new BuiltinConnectorProtectedError();
        }
        const rawRows: unknown = await db.$queryRaw`
          DELETE FROM connectors
          WHERE id = ${connectorId}::uuid
            AND owner_id = ${ownerId}
          RETURNING id
        `;
        if (idRowsSchema.parse(rawRows).length === 0) {
          throw new ConnectorNotFoundError();
        }
      });
    } catch (err) {
      translateDbError(err);
    }
  }

  async getOwnerLlmSettings(params: OwnerQueryParams): Promise<OwnerLlmSettingsRecord | null> {
    const { ownerId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${LLM_SETTINGS_SELECT_COLUMNS}
          FROM owner_llm_settings
          WHERE owner_id = ${ownerId}
        `;
        const row = rawLlmSettingsRowsSchema.parse(rawRows)[0];
        return row ? rawLlmSettingsToDomain(row) : null;
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async upsertOwnerLlmSettings(
    params: UpsertOwnerLlmSettingsParams,
  ): Promise<OwnerLlmSettingsRecord> {
    const { ownerId, provider, baseUrl, model, encryptedApiKey, now, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          INSERT INTO owner_llm_settings (
            owner_id, provider, base_url, model, encrypted_api_key, updated_at
          )
          VALUES (
            ${ownerId},
            ${provider},
            ${baseUrl},
            ${model},
            ${encryptedApiKey},
            ${now}
          )
          ON CONFLICT (owner_id) DO UPDATE
          SET provider = EXCLUDED.provider,
              base_url = EXCLUDED.base_url,
              model = EXCLUDED.model,
              encrypted_api_key = EXCLUDED.encrypted_api_key,
              updated_at = EXCLUDED.updated_at
          RETURNING ${LLM_SETTINGS_SELECT_COLUMNS}
        `;
        const row = rawLlmSettingsRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new Error('failed to save owner llm settings');
        }
        return rawLlmSettingsToDomain(row);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async listThreads(params: OwnerQueryParams): Promise<AgentThreadRecord[]> {
    const { ownerId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${THREAD_SELECT_COLUMNS}
          FROM agent_threads
          WHERE owner_id = ${ownerId}
          ORDER BY updated_at DESC, id DESC
        `;
        return rawThreadRowsSchema.parse(rawRows).map(rawThreadToDomain);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async createThread(params: CreateAgentThreadRecordParams): Promise<AgentThreadRecord> {
    const { ownerId, id, title, now, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          INSERT INTO agent_threads (id, owner_id, title, created_at, updated_at)
          VALUES (${id}::uuid, ${ownerId}, ${title}, ${now}, ${now})
          RETURNING ${THREAD_SELECT_COLUMNS}
        `;
        const row = rawThreadRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new Error('failed to create agent thread');
        }
        return rawThreadToDomain(row);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async getThreadById(params: GetAgentThreadParams): Promise<AgentThreadRecord> {
    const { ownerId, threadId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${THREAD_SELECT_COLUMNS}
          FROM agent_threads
          WHERE id = ${threadId}::uuid
            AND owner_id = ${ownerId}
        `;
        const row = rawThreadRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new AgentThreadNotFoundError();
        }
        return rawThreadToDomain(row);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async updateThread(params: UpdateAgentThreadRecordParams): Promise<AgentThreadRecord> {
    const { ownerId, threadId, title, now, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown =
          title !== undefined
            ? await db.$queryRaw`
                UPDATE agent_threads
                SET title = ${title},
                    updated_at = ${now}
                WHERE id = ${threadId}::uuid
                  AND owner_id = ${ownerId}
                RETURNING ${THREAD_SELECT_COLUMNS}
              `
            : await db.$queryRaw`
                UPDATE agent_threads
                SET updated_at = ${now}
                WHERE id = ${threadId}::uuid
                  AND owner_id = ${ownerId}
                RETURNING ${THREAD_SELECT_COLUMNS}
              `;
        const row = rawThreadRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new AgentThreadNotFoundError();
        }
        return rawThreadToDomain(row);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async deleteThread(params: DeleteAgentThreadParams): Promise<void> {
    const { ownerId, threadId, signal, timeoutMs } = params;
    try {
      await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          DELETE FROM agent_threads
          WHERE id = ${threadId}::uuid
            AND owner_id = ${ownerId}
          RETURNING id
        `;
        if (idRowsSchema.parse(rawRows).length === 0) {
          throw new AgentThreadNotFoundError();
        }
      });
    } catch (err) {
      translateDbError(err);
    }
  }

  async createRun(params: CreateAgentRunRecordParams): Promise<AgentRunRecord> {
    const {
      ownerId,
      id,
      threadId,
      rootAgentId,
      status,
      activeSkillHandles,
      maxHops,
      maxSteps,
      now,
      signal,
      timeoutMs,
    } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          INSERT INTO agent_runs (
            id, thread_id, owner_id, root_agent_id, status, active_skill_handles,
            max_hops, max_steps, hop_count, step_count, error_message,
            created_at, updated_at
          )
          VALUES (
            ${id}::uuid,
            ${threadId}::uuid,
            ${ownerId},
            ${rootAgentId}::uuid,
            ${status},
            ${[...activeSkillHandles]}::text[],
            ${maxHops},
            ${maxSteps},
            0,
            0,
            '',
            ${now},
            ${now}
          )
          RETURNING ${RUN_SELECT_COLUMNS}
        `;
        const row = rawRunRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new Error('failed to create agent run');
        }
        return rawRunToDomain(row);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async getRunById(params: GetAgentRunParams): Promise<AgentRunRecord> {
    const { ownerId, runId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${RUN_SELECT_COLUMNS}
          FROM agent_runs
          WHERE id = ${runId}::uuid
            AND owner_id = ${ownerId}
        `;
        const row = rawRunRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new AgentRunNotFoundError();
        }
        return rawRunToDomain(row);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async listRunsByThread(params: ListThreadRunsParams): Promise<AgentRunRecord[]> {
    const { ownerId, threadId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${RUN_SELECT_COLUMNS}
          FROM agent_runs
          WHERE thread_id = ${threadId}::uuid
            AND owner_id = ${ownerId}
          ORDER BY created_at DESC, id DESC
        `;
        return rawRunRowsSchema.parse(rawRows).map(rawRunToDomain);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async updateRun(params: UpdateAgentRunRecordParams): Promise<AgentRunRecord> {
    const {
      ownerId,
      runId,
      status,
      hopCount,
      stepCount,
      errorMessage,
      startedAt,
      completedAt,
      now,
      signal,
      timeoutMs,
    } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const existingRaw: unknown = await db.$queryRaw`
          SELECT ${RUN_SELECT_COLUMNS}
          FROM agent_runs
          WHERE id = ${runId}::uuid
            AND owner_id = ${ownerId}
        `;
        const existing = rawRunRowsSchema.parse(existingRaw)[0];
        if (!existing) {
          throw new AgentRunNotFoundError();
        }

        const nextStatus = status ?? existing.status;
        const nextHopCount = hopCount ?? existing.hop_count;
        const nextStepCount = stepCount ?? existing.step_count;
        const nextErrorMessage = errorMessage ?? existing.error_message;
        const nextStartedAt =
          startedAt !== undefined
            ? startedAt
            : existing.started_at !== null
              ? toDate(existing.started_at)
              : null;
        const nextCompletedAt =
          completedAt !== undefined
            ? completedAt
            : existing.completed_at !== null
              ? toDate(existing.completed_at)
              : null;

        const updatedRaw: unknown = await db.$queryRaw`
          UPDATE agent_runs
          SET status = ${nextStatus},
              hop_count = ${nextHopCount},
              step_count = ${nextStepCount},
              error_message = ${nextErrorMessage},
              started_at = ${nextStartedAt},
              completed_at = ${nextCompletedAt},
              updated_at = ${now}
          WHERE id = ${runId}::uuid
            AND owner_id = ${ownerId}
          RETURNING ${RUN_SELECT_COLUMNS}
        `;
        const updated = rawRunRowsSchema.parse(updatedRaw)[0];
        if (!updated) {
          throw new AgentRunNotFoundError();
        }
        return rawRunToDomain(updated);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async createMessage(params: CreateAgentMessageRecordParams): Promise<AgentMessageRecord> {
    const {
      ownerId,
      id,
      threadId,
      runId,
      role,
      agentId,
      targetAgentId,
      agentHandle,
      targetAgentHandle,
      content,
      metadataJson,
      now,
      signal,
      timeoutMs,
    } = params;
    const enrichedMetadata: Record<string, unknown> = {
      ...metadataJson,
      ...(agentHandle !== null ? { agent_handle: agentHandle } : {}),
      ...(targetAgentHandle !== null ? { target_agent_handle: targetAgentHandle } : {}),
    };
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        await db.$executeRaw`
          INSERT INTO agent_messages (
            id, thread_id, run_id, owner_id, role, agent_id, target_agent_id,
            content, metadata_json, created_at
          )
          VALUES (
            ${id}::uuid,
            ${threadId}::uuid,
            ${runId}::uuid,
            ${ownerId},
            ${role},
            ${agentId}::uuid,
            ${targetAgentId}::uuid,
            ${content},
            ${JSON.stringify(enrichedMetadata)}::jsonb,
            ${now}
          )
        `;
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${MESSAGE_SELECT_COLUMNS}
          FROM agent_messages m
          LEFT JOIN agents a ON a.id = m.agent_id AND a.owner_id = m.owner_id
          LEFT JOIN agents ta ON ta.id = m.target_agent_id AND ta.owner_id = m.owner_id
          WHERE m.id = ${id}::uuid
            AND m.owner_id = ${ownerId}
        `;
        const row = rawMessageRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new Error('failed to load created agent message');
        }
        return rawMessageToDomain(row);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async listMessagesByThread(params: ListThreadMessagesParams): Promise<AgentMessageRecord[]> {
    const { ownerId, threadId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${MESSAGE_SELECT_COLUMNS}
          FROM agent_messages m
          LEFT JOIN agents a ON a.id = m.agent_id AND a.owner_id = m.owner_id
          LEFT JOIN agents ta ON ta.id = m.target_agent_id AND ta.owner_id = m.owner_id
          WHERE m.thread_id = ${threadId}::uuid
            AND m.owner_id = ${ownerId}
          ORDER BY m.created_at ASC, m.id ASC
        `;
        return rawMessageRowsSchema.parse(rawRows).map(rawMessageToDomain);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async listMessagesByRun(params: ListRunChildrenParams): Promise<AgentMessageRecord[]> {
    const { ownerId, runId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${MESSAGE_SELECT_COLUMNS}
          FROM agent_messages m
          LEFT JOIN agents a ON a.id = m.agent_id AND a.owner_id = m.owner_id
          LEFT JOIN agents ta ON ta.id = m.target_agent_id AND ta.owner_id = m.owner_id
          WHERE m.run_id = ${runId}::uuid
            AND m.owner_id = ${ownerId}
          ORDER BY m.created_at ASC, m.id ASC
        `;
        return rawMessageRowsSchema.parse(rawRows).map(rawMessageToDomain);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async createRunStep(params: CreateAgentRunStepRecordParams): Promise<AgentRunStepRecord> {
    const {
      ownerId,
      id,
      runId,
      sequence,
      stepType,
      agentId,
      targetAgentId,
      agentHandle,
      targetAgentHandle,
      connectorId,
      toolName,
      inputJson,
      outputJson,
      latencyMs,
      tokenCount,
      status,
      now,
      signal,
      timeoutMs,
    } = params;
    const enrichedInput: Record<string, unknown> = {
      ...inputJson,
      ...(agentHandle !== null ? { agent_handle: agentHandle } : {}),
      ...(targetAgentHandle !== null ? { target_agent_handle: targetAgentHandle } : {}),
    };
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        await db.$executeRaw`
          INSERT INTO agent_run_steps (
            id, run_id, owner_id, sequence, step_type, agent_id, target_agent_id,
            connector_id, tool_name, input_json, output_json, latency_ms, token_count,
            status, created_at
          )
          VALUES (
            ${id}::uuid,
            ${runId}::uuid,
            ${ownerId},
            ${sequence},
            ${stepType},
            ${agentId}::uuid,
            ${targetAgentId}::uuid,
            ${connectorId}::uuid,
            ${toolName},
            ${JSON.stringify(enrichedInput)}::jsonb,
            ${JSON.stringify(outputJson)}::jsonb,
            ${latencyMs},
            ${tokenCount},
            ${status},
            ${now}
          )
        `;
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${RUN_STEP_SELECT_COLUMNS}
          FROM agent_run_steps s
          LEFT JOIN agents a ON a.id = s.agent_id AND a.owner_id = s.owner_id
          LEFT JOIN agents ta ON ta.id = s.target_agent_id AND ta.owner_id = s.owner_id
          WHERE s.id = ${id}::uuid
            AND s.owner_id = ${ownerId}
        `;
        const row = rawRunStepRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new Error('failed to load created run step');
        }
        return rawRunStepToDomain(row);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async listRunStepsByRun(params: ListRunChildrenParams): Promise<AgentRunStepRecord[]> {
    const { ownerId, runId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${RUN_STEP_SELECT_COLUMNS}
          FROM agent_run_steps s
          LEFT JOIN agents a ON a.id = s.agent_id AND a.owner_id = s.owner_id
          LEFT JOIN agents ta ON ta.id = s.target_agent_id AND ta.owner_id = s.owner_id
          WHERE s.run_id = ${runId}::uuid
            AND s.owner_id = ${ownerId}
          ORDER BY s.sequence ASC, s.id ASC
        `;
        return rawRunStepRowsSchema.parse(rawRows).map(rawRunStepToDomain);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async createSubAgentSpan(params: CreateSubAgentSpanRecordParams): Promise<SubAgentSpanRecord> {
    const {
      ownerId,
      id,
      runId,
      parentAgentId,
      parentAgentHandle,
      label,
      task,
      status,
      metadataJson,
      now,
      signal,
      timeoutMs,
    } = params;
    const enrichedMetadata: Record<string, unknown> = {
      ...metadataJson,
      ...(parentAgentHandle !== null ? { parent_agent_handle: parentAgentHandle } : {}),
    };
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        await db.$executeRaw`
          INSERT INTO sub_agent_spans (
            id, run_id, owner_id, parent_agent_id, label, task, status,
            result_text, metadata_json, created_at
          )
          VALUES (
            ${id}::uuid,
            ${runId}::uuid,
            ${ownerId},
            ${parentAgentId}::uuid,
            ${label},
            ${task},
            ${status},
            '',
            ${JSON.stringify(enrichedMetadata)}::jsonb,
            ${now}
          )
        `;
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${SUB_AGENT_SPAN_SELECT_COLUMNS}
          FROM sub_agent_spans sp
          LEFT JOIN agents a ON a.id = sp.parent_agent_id AND a.owner_id = sp.owner_id
          WHERE sp.id = ${id}::uuid
            AND sp.owner_id = ${ownerId}
        `;
        const row = rawSubAgentSpanRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new Error('failed to load created sub-agent span');
        }
        return rawSubAgentSpanToDomain(row);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async updateSubAgentSpan(params: UpdateSubAgentSpanRecordParams): Promise<SubAgentSpanRecord> {
    const {
      ownerId,
      spanId,
      status,
      resultText,
      metadataJson,
      startedAt,
      completedAt,
      signal,
      timeoutMs,
    } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const existingRaw: unknown = await db.$queryRaw`
          SELECT ${SUB_AGENT_SPAN_SELECT_COLUMNS}
          FROM sub_agent_spans sp
          LEFT JOIN agents a ON a.id = sp.parent_agent_id AND a.owner_id = sp.owner_id
          WHERE sp.id = ${spanId}::uuid
            AND sp.owner_id = ${ownerId}
        `;
        const existing = rawSubAgentSpanRowsSchema.parse(existingRaw)[0];
        if (!existing) {
          throw new AgentRunNotFoundError();
        }

        const nextStatus = status ?? existing.status;
        const nextResultText = resultText ?? existing.result_text;
        const nextMetadata = metadataJson ?? existing.metadata_json;
        const nextStartedAt =
          startedAt !== undefined
            ? startedAt
            : existing.started_at !== null
              ? toDate(existing.started_at)
              : null;
        const nextCompletedAt =
          completedAt !== undefined
            ? completedAt
            : existing.completed_at !== null
              ? toDate(existing.completed_at)
              : null;

        await db.$executeRaw`
          UPDATE sub_agent_spans
          SET status = ${nextStatus},
              result_text = ${nextResultText},
              metadata_json = ${JSON.stringify(nextMetadata)}::jsonb,
              started_at = ${nextStartedAt},
              completed_at = ${nextCompletedAt}
          WHERE id = ${spanId}::uuid
            AND owner_id = ${ownerId}
        `;

        const updatedRaw: unknown = await db.$queryRaw`
          SELECT ${SUB_AGENT_SPAN_SELECT_COLUMNS}
          FROM sub_agent_spans sp
          LEFT JOIN agents a ON a.id = sp.parent_agent_id AND a.owner_id = sp.owner_id
          WHERE sp.id = ${spanId}::uuid
            AND sp.owner_id = ${ownerId}
        `;
        const updated = rawSubAgentSpanRowsSchema.parse(updatedRaw)[0];
        if (!updated) {
          throw new AgentRunNotFoundError();
        }
        return rawSubAgentSpanToDomain(updated);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async listSubAgentSpansByRun(params: ListRunChildrenParams): Promise<SubAgentSpanRecord[]> {
    const { ownerId, runId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${SUB_AGENT_SPAN_SELECT_COLUMNS}
          FROM sub_agent_spans sp
          LEFT JOIN agents a ON a.id = sp.parent_agent_id AND a.owner_id = sp.owner_id
          WHERE sp.run_id = ${runId}::uuid
            AND sp.owner_id = ${ownerId}
          ORDER BY sp.created_at ASC, sp.id ASC
        `;
        return rawSubAgentSpanRowsSchema.parse(rawRows).map(rawSubAgentSpanToDomain);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async createToolApproval(params: CreateToolApprovalRecordParams): Promise<ToolApprovalRecord> {
    const {
      ownerId,
      id,
      runId,
      agentId,
      connectorId,
      toolName,
      argumentsJson,
      now,
      signal,
      timeoutMs,
    } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        await db.$executeRaw`
          INSERT INTO tool_approvals (
            id, run_id, owner_id, agent_id, connector_id, tool_name,
            arguments_json, status, decision_note, result_json, created_at
          )
          VALUES (
            ${id}::uuid,
            ${runId}::uuid,
            ${ownerId},
            ${agentId}::uuid,
            ${connectorId}::uuid,
            ${toolName},
            ${JSON.stringify(argumentsJson)}::jsonb,
            'pending',
            '',
            '{}'::jsonb,
            ${now}
          )
        `;
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${TOOL_APPROVAL_SELECT_COLUMNS}
          FROM tool_approvals ta
          LEFT JOIN agents a ON a.id = ta.agent_id AND a.owner_id = ta.owner_id
          LEFT JOIN connectors c ON c.id = ta.connector_id AND c.owner_id = ta.owner_id
          WHERE ta.id = ${id}::uuid
            AND ta.owner_id = ${ownerId}
        `;
        const row = rawToolApprovalRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new Error('failed to load created tool approval');
        }
        return rawToolApprovalToDomain(row);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async getToolApprovalById(params: GetToolApprovalByIdParams): Promise<ToolApprovalRecord> {
    const { ownerId, approvalId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${TOOL_APPROVAL_SELECT_COLUMNS}
          FROM tool_approvals ta
          LEFT JOIN agents a ON a.id = ta.agent_id AND a.owner_id = ta.owner_id
          LEFT JOIN connectors c ON c.id = ta.connector_id AND c.owner_id = ta.owner_id
          WHERE ta.id = ${approvalId}::uuid
            AND ta.owner_id = ${ownerId}
        `;
        const row = rawToolApprovalRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new ToolApprovalNotFoundError();
        }
        return rawToolApprovalToDomain(row);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async claimPendingToolApproval(
    params: ClaimPendingToolApprovalParams,
  ): Promise<ToolApprovalRecord> {
    const { ownerId, approvalId, status, decisionNote, resultJson, decidedAt, signal, timeoutMs } =
      params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const claimedRaw: unknown = await db.$queryRaw`
          UPDATE tool_approvals ta
          SET status = ${status},
              decision_note = ${decisionNote},
              result_json = ${JSON.stringify(resultJson)}::jsonb,
              decided_at = ${decidedAt}
          FROM agent_runs r
          WHERE ta.id = ${approvalId}::uuid
            AND ta.owner_id = ${ownerId}
            AND ta.status = 'pending'
            AND r.id = ta.run_id
            AND r.owner_id = ta.owner_id
            AND r.status = 'awaiting_approval'
          RETURNING ta.id
        `;
        const claimedIds = idRowsSchema.parse(claimedRaw);
        if (claimedIds.length === 0) {
          const existingRaw: unknown = await db.$queryRaw`
            SELECT ${TOOL_APPROVAL_SELECT_COLUMNS}
            FROM tool_approvals ta
            LEFT JOIN agents a ON a.id = ta.agent_id AND a.owner_id = ta.owner_id
            LEFT JOIN connectors c ON c.id = ta.connector_id AND c.owner_id = ta.owner_id
            WHERE ta.id = ${approvalId}::uuid
              AND ta.owner_id = ${ownerId}
          `;
          const existing = rawToolApprovalRowsSchema.parse(existingRaw)[0];
          if (!existing) {
            throw new ToolApprovalNotFoundError();
          }
          if (existing.status !== 'pending') {
            throw new ToolApprovalAlreadyDecidedError(existing.status);
          }
          const runRaw: unknown = await db.$queryRaw`
            SELECT ${RUN_SELECT_COLUMNS}
            FROM agent_runs
            WHERE id = ${existing.run_id}::uuid
              AND owner_id = ${ownerId}
          `;
          const runRow = rawRunRowsSchema.parse(runRaw)[0];
          if (!runRow) {
            throw new AgentRunNotFoundError();
          }
          throw new ToolApprovalAlreadyDecidedError(`run is ${runRow.status}`);
        }

        const rawRows: unknown = await db.$queryRaw`
          SELECT ${TOOL_APPROVAL_SELECT_COLUMNS}
          FROM tool_approvals ta
          LEFT JOIN agents a ON a.id = ta.agent_id AND a.owner_id = ta.owner_id
          LEFT JOIN connectors c ON c.id = ta.connector_id AND c.owner_id = ta.owner_id
          WHERE ta.id = ${approvalId}::uuid
            AND ta.owner_id = ${ownerId}
        `;
        const row = rawToolApprovalRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new ToolApprovalNotFoundError();
        }
        return rawToolApprovalToDomain(row);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async updateToolApproval(params: UpdateToolApprovalRecordParams): Promise<ToolApprovalRecord> {
    const { ownerId, approvalId, status, decisionNote, resultJson, decidedAt, signal, timeoutMs } =
      params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        await db.$executeRaw`
          UPDATE tool_approvals
          SET status = ${status},
              decision_note = ${decisionNote},
              result_json = ${JSON.stringify(resultJson)}::jsonb,
              decided_at = ${decidedAt}
          WHERE id = ${approvalId}::uuid
            AND owner_id = ${ownerId}
        `;
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${TOOL_APPROVAL_SELECT_COLUMNS}
          FROM tool_approvals ta
          LEFT JOIN agents a ON a.id = ta.agent_id AND a.owner_id = ta.owner_id
          LEFT JOIN connectors c ON c.id = ta.connector_id AND c.owner_id = ta.owner_id
          WHERE ta.id = ${approvalId}::uuid
            AND ta.owner_id = ${ownerId}
        `;
        const row = rawToolApprovalRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new ToolApprovalNotFoundError();
        }
        return rawToolApprovalToDomain(row);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async rejectPendingToolApprovalsByRun(
    params: RejectPendingToolApprovalsByRunParams,
  ): Promise<ToolApprovalRecord[]> {
    const { ownerId, runId, decisionNote, resultJson, decidedAt, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const updatedIdsRaw: unknown = await db.$queryRaw`
          UPDATE tool_approvals
          SET status = 'rejected',
              decision_note = ${decisionNote},
              result_json = ${JSON.stringify(resultJson)}::jsonb,
              decided_at = ${decidedAt}
          WHERE run_id = ${runId}::uuid
            AND owner_id = ${ownerId}
            AND status = 'pending'
          RETURNING id
        `;
        const updatedIds = idRowsSchema.parse(updatedIdsRaw).map((row) => row.id);
        if (updatedIds.length === 0) {
          return [];
        }
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${TOOL_APPROVAL_SELECT_COLUMNS}
          FROM tool_approvals ta
          LEFT JOIN agents a ON a.id = ta.agent_id AND a.owner_id = ta.owner_id
          LEFT JOIN connectors c ON c.id = ta.connector_id AND c.owner_id = ta.owner_id
          WHERE ta.owner_id = ${ownerId}
            AND ta.id = ANY(${updatedIds}::uuid[])
          ORDER BY ta.created_at ASC, ta.id ASC
        `;
        return rawToolApprovalRowsSchema.parse(rawRows).map(rawToolApprovalToDomain);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async listToolApprovalsByRun(params: ListRunChildrenParams): Promise<ToolApprovalRecord[]> {
    const { ownerId, runId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${TOOL_APPROVAL_SELECT_COLUMNS}
          FROM tool_approvals ta
          LEFT JOIN agents a ON a.id = ta.agent_id AND a.owner_id = ta.owner_id
          LEFT JOIN connectors c ON c.id = ta.connector_id AND c.owner_id = ta.owner_id
          WHERE ta.run_id = ${runId}::uuid
            AND ta.owner_id = ${ownerId}
          ORDER BY ta.created_at ASC, ta.id ASC
        `;
        return rawToolApprovalRowsSchema.parse(rawRows).map(rawToolApprovalToDomain);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }

  async listToolApprovalsByOwner(
    params: ListToolApprovalsByOwnerParams,
  ): Promise<ToolApprovalRecord[]> {
    const { ownerId, runId, status, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${TOOL_APPROVAL_SELECT_COLUMNS}
          FROM tool_approvals ta
          LEFT JOIN agents a ON a.id = ta.agent_id AND a.owner_id = ta.owner_id
          LEFT JOIN connectors c ON c.id = ta.connector_id AND c.owner_id = ta.owner_id
          WHERE ta.owner_id = ${ownerId}
            AND (${runId ?? null}::uuid IS NULL OR ta.run_id = ${runId ?? null}::uuid)
            AND (${status ?? null}::text IS NULL OR ta.status = ${status ?? null}::text)
          ORDER BY ta.created_at DESC, ta.id DESC
        `;
        return rawToolApprovalRowsSchema.parse(rawRows).map(rawToolApprovalToDomain);
      });
    } catch (err) {
      return translateDbError(err);
    }
  }
}
