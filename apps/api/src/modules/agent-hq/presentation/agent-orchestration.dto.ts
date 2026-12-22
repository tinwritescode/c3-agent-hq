import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

import { countCodePoints } from '../../note/domain/note.model';
import {
  CONNECTOR_KINDS,
  isAgentHandle,
  MAX_AGENT_HANDLE_LENGTH,
  MIN_AGENT_HANDLE_LENGTH,
} from '../domain/agent-hq.model';
import {
  AGENT_LIVE_STATES,
  AGENT_MESSAGE_ROLES,
  AGENT_RUN_STATUSES,
  AGENT_STEP_STATUSES,
  AGENT_STEP_TYPES,
  isAgentRunId,
  isAgentThreadId,
  MAX_ALLOWED_HOPS,
  MAX_ALLOWED_STEPS,
  MAX_MESSAGE_CONTENT_RUNES,
  MAX_THREAD_TITLE_RUNES,
  MIN_MAX_HOPS,
  MIN_MAX_STEPS,
  SUB_AGENT_SPAN_STATUSES,
  TOOL_APPROVAL_STATUSES,
} from '../domain/agent-orchestration.model';

function isNormalizedAgentHandle(value: string): boolean {
  return isAgentHandle(value.trim().replace(/^@+/, '').toLowerCase());
}

export const agentThreadIdParamSchema = z.object({
  threadId: z.uuid().refine(isAgentThreadId, { error: 'Invalid UUID' }).meta({
    description: 'Agent Thread UUID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  }),
});

export class AgentThreadIdParamDto extends createZodDto(agentThreadIdParamSchema) {}

export const agentRunIdParamSchema = z.object({
  runId: z.uuid().refine(isAgentRunId, { error: 'Invalid UUID' }).meta({
    description: 'Agent Run UUID',
    example: '660e8400-e29b-41d4-a716-446655440000',
  }),
});

export class AgentRunIdParamDto extends createZodDto(agentRunIdParamSchema) {}

export const createAgentThreadBodySchema = z.strictObject({
  title: z
    .string()
    .refine((v) => countCodePoints(v.trim()) <= MAX_THREAD_TITLE_RUNES, {
      error: `Title must be at most ${MAX_THREAD_TITLE_RUNES} characters`,
    })
    .optional()
    .meta({
      description: 'Optional display title for the Agent Thread',
      example: 'Architecture audit for Agent HQ',
      maxLength: MAX_THREAD_TITLE_RUNES,
    }),
});

export class CreateAgentThreadDto extends createZodDto(createAgentThreadBodySchema) {}

export const startAgentRunBodySchema = z.strictObject({
  content: z
    .string()
    .refine((v) => countCodePoints(v.trim()) >= 1, { error: 'Message content is required' })
    .refine((v) => countCodePoints(v.trim()) <= MAX_MESSAGE_CONTENT_RUNES, {
      error: `Message content must be at most ${MAX_MESSAGE_CONTENT_RUNES} characters`,
    })
    .meta({
      description: 'Owner prompt message; may contain @agent mentions and /skill invocations',
      example: '@lead Run a parallel architecture audit and hand off to @reviewer.',
      minLength: 1,
      maxLength: MAX_MESSAGE_CONTENT_RUNES,
    }),
  target_agent_handle: z
    .string()
    .refine(isNormalizedAgentHandle, {
      error: `Target handle must be ${MIN_AGENT_HANDLE_LENGTH}–${MAX_AGENT_HANDLE_LENGTH} lowercase letters, numbers, or hyphens starting with a letter`,
    })
    .optional()
    .meta({
      description: 'Optional explicit root Agent @handle (leading @ optional)',
      example: 'lead',
      minLength: MIN_AGENT_HANDLE_LENGTH,
      maxLength: MAX_AGENT_HANDLE_LENGTH,
    }),
  skill_handles: z
    .array(z.string().min(2).max(32))
    .max(8)
    .optional()
    .meta({
      description: 'Optional Skill handles to overlay on this Agent Run',
      example: ['architecture-review'],
    }),
  max_hops: z.number().int().min(MIN_MAX_HOPS).max(MAX_ALLOWED_HOPS).optional().meta({
    description: 'Maximum Agent-to-Agent handoff hops permitted in this Agent Run (default 3)',
    example: 3,
    minimum: MIN_MAX_HOPS,
    maximum: MAX_ALLOWED_HOPS,
  }),
  max_steps: z.number().int().min(MIN_MAX_STEPS).max(MAX_ALLOWED_STEPS).optional().meta({
    description: 'Maximum orchestration steps permitted in this Agent Run (default 12)',
    example: 12,
    minimum: MIN_MAX_STEPS,
    maximum: MAX_ALLOWED_STEPS,
  }),
});

export class StartAgentRunDto extends createZodDto(startAgentRunBodySchema) {}

export const agentThreadResponseSchema = z.object({
  id: z.uuid().meta({
    description: 'Unique Agent Thread UUID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  }),
  owner_id: z.string().meta({
    description: 'Authenticated owner subject identifier',
    example: 'demo',
  }),
  title: z.string().meta({
    description: 'Display title of the Agent Thread',
    example: 'Architecture audit',
  }),
  created_at: z.string().meta({
    description: 'UTC creation timestamp',
    example: '2026-12-22T08:00:00Z',
  }),
  updated_at: z.string().meta({
    description: 'UTC last activity timestamp',
    example: '2026-12-22T08:00:00Z',
  }),
});

export class AgentThreadResponseDto extends createZodDto(agentThreadResponseSchema) {}

export const agentThreadListResponseSchema = z.object({
  items: z.array(agentThreadResponseSchema).meta({
    description: 'Owner-scoped Agent Threads ordered most recently updated first',
  }),
});

export class AgentThreadListResponseDto extends createZodDto(agentThreadListResponseSchema) {}

export const agentRunResponseSchema = z.object({
  id: z.uuid().meta({
    description: 'Unique Agent Run UUID',
    example: '660e8400-e29b-41d4-a716-446655440000',
  }),
  thread_id: z.uuid().meta({
    description: 'Parent Agent Thread UUID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  }),
  owner_id: z.string().meta({
    description: 'Authenticated owner subject identifier',
    example: 'demo',
  }),
  root_agent_id: z.uuid().nullable().meta({
    description: 'UUID of the initial specialist Agent handling this run',
  }),
  status: z.enum(AGENT_RUN_STATUSES).meta({
    description: 'Current lifecycle status of the Agent Run',
    example: 'running',
  }),
  active_skill_handles: z.array(z.string()).meta({
    description: 'Skill handles explicitly invoked for this Agent Run',
    example: ['deep-research'],
  }),
  max_hops: z.number().int().meta({
    description: 'Configured maximum Agent Handoff depth',
    example: 3,
  }),
  max_steps: z.number().int().meta({
    description: 'Configured maximum step count budget',
    example: 12,
  }),
  hop_count: z.number().int().meta({
    description: 'Number of Agent Handoffs executed so far',
    example: 1,
  }),
  step_count: z.number().int().meta({
    description: 'Number of orchestration steps executed so far',
    example: 2,
  }),
  error_message: z.string().meta({
    description: 'Guardrail, cancellation, or error reason when non-empty',
    example: '',
  }),
  started_at: z.string().nullable().meta({
    description: 'UTC start timestamp, or null while queued',
  }),
  completed_at: z.string().nullable().meta({
    description: 'UTC completion timestamp, or null while active',
  }),
  created_at: z.string().meta({
    description: 'UTC creation timestamp',
  }),
  updated_at: z.string().meta({
    description: 'UTC last update timestamp',
  }),
});

export class AgentRunResponseDto extends createZodDto(agentRunResponseSchema) {}

export const agentMessageResponseSchema = z.object({
  id: z.uuid().meta({
    description: 'Unique Agent Message UUID',
  }),
  thread_id: z.uuid().meta({
    description: 'Parent Agent Thread UUID',
  }),
  run_id: z.uuid().nullable().meta({
    description: 'Associated Agent Run UUID, if any',
  }),
  owner_id: z.string().meta({
    description: 'Authenticated owner subject identifier',
  }),
  role: z.enum(AGENT_MESSAGE_ROLES).meta({
    description: 'Sender role in the Agent Thread',
    example: 'agent',
  }),
  agent_id: z.uuid().nullable().meta({
    description: 'Sending Agent UUID for agent messages',
  }),
  target_agent_id: z.uuid().nullable().meta({
    description: 'Target Agent UUID for directed messages or handoffs',
  }),
  agent_handle: z.string().nullable().meta({
    description: 'Sending Agent @handle without leading @',
    example: 'lead',
  }),
  target_agent_handle: z.string().nullable().meta({
    description: 'Target Agent @handle without leading @',
    example: 'researcher',
  }),
  content: z.string().meta({
    description: 'Markdown message body',
  }),
  metadata: z.record(z.string(), z.unknown()).meta({
    description: 'Structured message metadata (mentions, active skills, token counts)',
  }),
  created_at: z.string().meta({
    description: 'UTC creation timestamp',
  }),
});

export class AgentMessageResponseDto extends createZodDto(agentMessageResponseSchema) {}

export const agentRunStepResponseSchema = z.object({
  id: z.uuid().meta({
    description: 'Unique Agent Run Step UUID',
  }),
  run_id: z.uuid().meta({
    description: 'Parent Agent Run UUID',
  }),
  owner_id: z.string().meta({
    description: 'Authenticated owner subject identifier',
  }),
  sequence: z.number().int().meta({
    description: 'Zero-based execution order within the Agent Run',
    example: 0,
  }),
  step_type: z.enum(AGENT_STEP_TYPES).meta({
    description: 'Category of execution step recorded in the Live Trace',
    example: 'agent_turn',
  }),
  agent_id: z.uuid().nullable().meta({
    description: 'Acting Agent UUID, if applicable',
  }),
  target_agent_id: z.uuid().nullable().meta({
    description: 'Receiving Agent UUID for handoff steps',
  }),
  agent_handle: z.string().nullable().meta({
    description: 'Acting Agent @handle without leading @',
  }),
  target_agent_handle: z.string().nullable().meta({
    description: 'Receiving Agent @handle without leading @',
  }),
  connector_id: z.uuid().nullable().meta({
    description: 'Connector UUID for tool call steps',
  }),
  tool_name: z.string().meta({
    description: 'Tool name invoked during this step, if any',
  }),
  input: z.record(z.string(), z.unknown()).meta({
    description: 'Structured step input summary',
  }),
  output: z.record(z.string(), z.unknown()).meta({
    description: 'Structured step output summary',
  }),
  latency_ms: z.number().int().meta({
    description: 'Measured step execution latency in milliseconds',
  }),
  token_count: z.number().int().meta({
    description: 'Reported or estimated token count for this step',
  }),
  status: z.enum(AGENT_STEP_STATUSES).meta({
    description: 'Step outcome status',
    example: 'completed',
  }),
  created_at: z.string().meta({
    description: 'UTC creation timestamp',
  }),
});

export class AgentRunStepResponseDto extends createZodDto(agentRunStepResponseSchema) {}

export const subAgentSpanResponseSchema = z.object({
  id: z.uuid().meta({
    description: 'Unique Sub-Agent Span UUID',
  }),
  run_id: z.uuid().meta({
    description: 'Parent Agent Run UUID',
  }),
  owner_id: z.string().meta({
    description: 'Authenticated owner subject identifier',
  }),
  parent_agent_id: z.uuid().nullable().meta({
    description: 'Parent Agent UUID that spawned this Sub-Agent',
  }),
  parent_agent_handle: z.string().nullable().meta({
    description: 'Parent Agent @handle without leading @',
    example: 'researcher',
  }),
  label: z.string().meta({
    description: 'Display label of the ephemeral Sub-Agent worker',
    example: 'Security & Isolation Worker',
  }),
  task: z.string().meta({
    description: 'Isolated sub-task assigned to this Sub-Agent',
  }),
  status: z.enum(SUB_AGENT_SPAN_STATUSES).meta({
    description: 'Lifecycle status of the Sub-Agent Span',
    example: 'completed',
  }),
  result_text: z.string().meta({
    description: 'Structured finding rolled back to the parent Agent',
  }),
  metadata: z.record(z.string(), z.unknown()).meta({
    description: 'Execution metadata for this Sub-Agent Span',
  }),
  started_at: z.string().nullable().meta({
    description: 'UTC start timestamp',
  }),
  completed_at: z.string().nullable().meta({
    description: 'UTC completion timestamp',
  }),
  created_at: z.string().meta({
    description: 'UTC creation timestamp',
  }),
});

export class SubAgentSpanResponseDto extends createZodDto(subAgentSpanResponseSchema) {}

export const toolApprovalResponseSchema = z.object({
  id: z.uuid().meta({
    description: 'Unique Tool Approval UUID',
  }),
  run_id: z.uuid().meta({
    description: 'Parent Agent Run UUID',
  }),
  owner_id: z.string().meta({
    description: 'Authenticated owner subject identifier',
  }),
  agent_id: z.uuid().nullable().meta({
    description: 'Requesting Agent UUID',
  }),
  agent_handle: z.string().nullable().meta({
    description: 'Requesting Agent @handle without leading @',
    example: 'builder',
  }),
  connector_id: z.uuid().nullable().meta({
    description: 'Target Connector UUID',
  }),
  connector_slug: z.string().nullable().meta({
    description: 'Target Connector slug',
    example: 'c3-workspace',
  }),
  connector_name: z.string().nullable().meta({
    description: 'Target Connector display name',
    example: 'C3 Workspace',
  }),
  tool_name: z.string().meta({
    description: 'Name of the tool awaiting or granted approval',
  }),
  arguments: z.record(z.string(), z.unknown()).meta({
    description: 'Tool call arguments presented for Owner approval',
  }),
  status: z.enum(TOOL_APPROVAL_STATUSES).meta({
    description: 'Approval decision status',
    example: 'pending',
  }),
  decision_note: z.string().meta({
    description: 'Optional Owner decision note',
  }),
  result: z.record(z.string(), z.unknown()).meta({
    description: 'Tool execution result once approved and executed',
  }),
  decided_at: z.string().nullable().meta({
    description: 'UTC timestamp of Owner decision',
  }),
  created_at: z.string().meta({
    description: 'UTC creation timestamp',
  }),
});

export class ToolApprovalResponseDto extends createZodDto(toolApprovalResponseSchema) {}

export const startAgentRunResponseSchema = z.object({
  run: agentRunResponseSchema,
  owner_message: agentMessageResponseSchema,
});

export class StartAgentRunResponseDto extends createZodDto(startAgentRunResponseSchema) {}

export const agentThreadDetailResponseSchema = z.object({
  thread: agentThreadResponseSchema,
  messages: z.array(agentMessageResponseSchema),
  runs: z.array(agentRunResponseSchema),
  steps: z.array(agentRunStepResponseSchema),
  sub_agent_spans: z.array(subAgentSpanResponseSchema),
  tool_approvals: z.array(toolApprovalResponseSchema),
});

export class AgentThreadDetailResponseDto extends createZodDto(agentThreadDetailResponseSchema) {}

export const agentRunDetailResponseSchema = z.object({
  run: agentRunResponseSchema,
  messages: z.array(agentMessageResponseSchema),
  steps: z.array(agentRunStepResponseSchema),
  sub_agent_spans: z.array(subAgentSpanResponseSchema),
  tool_approvals: z.array(toolApprovalResponseSchema),
});

export class AgentRunDetailResponseDto extends createZodDto(agentRunDetailResponseSchema) {}

const agentRunEventBaseFields = {
  seq: z.number().int().min(1),
  run_id: z.uuid(),
  thread_id: z.uuid(),
  timestamp: z.string(),
};

export const agentRunEventSchema = z.discriminatedUnion('type', [
  z.object({
    ...agentRunEventBaseFields,
    type: z.literal('run_started'),
    root_agent_handle: z.string(),
    active_skill_handles: z.array(z.string()),
    max_hops: z.number().int(),
    max_steps: z.number().int(),
  }),
  z.object({
    ...agentRunEventBaseFields,
    type: z.literal('agent_state'),
    agent_handle: z.string(),
    state: z.enum(AGENT_LIVE_STATES),
    detail: z.string(),
  }),
  z.object({
    ...agentRunEventBaseFields,
    type: z.literal('token_delta'),
    agent_handle: z.string(),
    message_id: z.uuid(),
    delta: z.string(),
  }),
  z.object({
    ...agentRunEventBaseFields,
    type: z.literal('message_created'),
    message: agentMessageResponseSchema,
  }),
  z.object({
    ...agentRunEventBaseFields,
    type: z.literal('handoff'),
    from_agent_handle: z.string(),
    to_agent_handle: z.string(),
    reason: z.string(),
    hop_count: z.number().int(),
  }),
  z.object({
    ...agentRunEventBaseFields,
    type: z.literal('sub_agent_spawned'),
    span: subAgentSpanResponseSchema,
  }),
  z.object({
    ...agentRunEventBaseFields,
    type: z.literal('sub_agent_updated'),
    span: subAgentSpanResponseSchema,
  }),
  z.object({
    ...agentRunEventBaseFields,
    type: z.literal('step_recorded'),
    step: agentRunStepResponseSchema,
  }),
  z.object({
    ...agentRunEventBaseFields,
    type: z.literal('tool_call'),
    agent_handle: z.string(),
    connector_slug: z.string(),
    connector_kind: z.enum(CONNECTOR_KINDS).optional(),
    tool_name: z.string(),
    status: z.enum(AGENT_STEP_STATUSES),
    summary: z.string(),
  }),
  z.object({
    ...agentRunEventBaseFields,
    type: z.literal('approval_requested'),
    approval: toolApprovalResponseSchema,
  }),
  z.object({
    ...agentRunEventBaseFields,
    type: z.literal('approval_resolved'),
    approval: toolApprovalResponseSchema,
  }),
  z.object({
    ...agentRunEventBaseFields,
    type: z.literal('run_completed'),
    run: agentRunResponseSchema,
  }),
  z.object({
    ...agentRunEventBaseFields,
    type: z.literal('run_cancelled'),
    run: agentRunResponseSchema,
    reason: z.string(),
  }),
  z.object({
    ...agentRunEventBaseFields,
    type: z.literal('run_failed'),
    run: agentRunResponseSchema,
    error_message: z.string(),
    guardrail_triggered: z.boolean(),
  }),
]);

export const AgentRunEventDto = createZodDto(agentRunEventSchema);
Object.defineProperty(AgentRunEventDto, 'name', { value: 'AgentRunEventDto' });
