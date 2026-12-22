import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

import { countCodePoints } from '../../note/domain/note.model';
import {
  AGENT_AVATAR_KEYS,
  APPROVAL_POLICIES,
  CONNECTOR_KINDS,
  isAgentHandle,
  isAgentId,
  isConnectorId,
  isSkillId,
  LLM_PROVIDERS,
  MAX_AGENT_HANDLE_LENGTH,
  MAX_AGENT_INSTRUCTIONS_RUNES,
  MAX_AGENT_NAME_RUNES,
  MAX_AGENT_ROLE_RUNES,
  MAX_DESK_SLOT,
  MAX_LLM_API_KEY_RUNES,
  MAX_LLM_BASE_URL_RUNES,
  MAX_LLM_MODEL_RUNES,
  MIN_AGENT_HANDLE_LENGTH,
} from '../domain/agent-hq.model';

function isNormalizedAgentHandle(value: string): boolean {
  return isAgentHandle(value.trim().replace(/^@+/, '').toLowerCase());
}

function isValidOptionalHttpUrl(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '') {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export const agentIdParamSchema = z.object({
  agentId: z.uuid().refine(isAgentId, { error: 'Invalid UUID' }).meta({
    description: 'Agent UUID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  }),
});

export class AgentIdParamDto extends createZodDto(agentIdParamSchema) {}

export const agentSkillParamSchema = z.object({
  agentId: z.uuid().refine(isAgentId, { error: 'Invalid UUID' }).meta({
    description: 'Agent UUID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  }),
  skillId: z.uuid().refine(isSkillId, { error: 'Invalid UUID' }).meta({
    description: 'Skill UUID',
    example: '660e8400-e29b-41d4-a716-446655440000',
  }),
});

export class AgentSkillParamDto extends createZodDto(agentSkillParamSchema) {}

export const setAgentSkillsBodySchema = z.strictObject({
  skill_ids: z
    .array(z.uuid().refine(isSkillId, { error: 'Invalid Skill UUID' }))
    .max(32)
    .meta({
      description: 'Complete list of Skill UUIDs to persistently equip onto this Agent',
      example: ['660e8400-e29b-41d4-a716-446655440000'],
    }),
});

export class SetAgentSkillsDto extends createZodDto(setAgentSkillsBodySchema) {}

export const createAgentBodySchema = z.strictObject({
  handle: z
    .string()
    .refine(isNormalizedAgentHandle, {
      error: `Handle must be ${MIN_AGENT_HANDLE_LENGTH}–${MAX_AGENT_HANDLE_LENGTH} lowercase letters, numbers, or hyphens starting with a letter`,
    })
    .meta({
      description: 'Unique Agent @handle per Owner (leading @ optional)',
      example: 'security-auditor',
      minLength: MIN_AGENT_HANDLE_LENGTH,
      maxLength: MAX_AGENT_HANDLE_LENGTH,
    }),
  name: z
    .string()
    .refine((v) => countCodePoints(v.trim()) >= 1, { error: 'Name is required' })
    .refine((v) => countCodePoints(v.trim()) <= MAX_AGENT_NAME_RUNES, {
      error: `Name must be at most ${MAX_AGENT_NAME_RUNES} characters`,
    })
    .meta({
      description: 'Display name of the Agent',
      example: 'Security Auditor',
      minLength: 1,
      maxLength: MAX_AGENT_NAME_RUNES,
    }),
  role: z
    .string()
    .refine((v) => countCodePoints(v.trim()) >= 1, { error: 'Role is required' })
    .refine((v) => countCodePoints(v.trim()) <= MAX_AGENT_ROLE_RUNES, {
      error: `Role must be at most ${MAX_AGENT_ROLE_RUNES} characters`,
    })
    .meta({
      description: 'Short role summary for the Agent',
      example: 'Reviews threat models, secrets handling, and authorization boundaries.',
      minLength: 1,
      maxLength: MAX_AGENT_ROLE_RUNES,
    }),
  instructions: z
    .string()
    .refine((v) => countCodePoints(v.trim()) <= MAX_AGENT_INSTRUCTIONS_RUNES, {
      error: `Instructions must be at most ${MAX_AGENT_INSTRUCTIONS_RUNES} characters`,
    })
    .optional()
    .meta({
      description: 'System prompt instructions guiding this Agent',
      example: 'Audit every endpoint for Owner isolation and secret leakage.',
      maxLength: MAX_AGENT_INSTRUCTIONS_RUNES,
    }),
  avatar_key: z.enum(AGENT_AVATAR_KEYS).optional().meta({
    description: 'Pixel avatar sprite key for Agent HQ',
    example: 'reviewer',
  }),
  desk_slot: z.number().int().min(0).max(MAX_DESK_SLOT).optional().meta({
    description: 'Preferred desk slot index in Agent HQ',
    example: 4,
    minimum: 0,
    maximum: MAX_DESK_SLOT,
  }),
  skill_ids: z
    .array(z.uuid().refine(isSkillId, { error: 'Invalid Skill UUID' }))
    .max(32)
    .optional()
    .meta({
      description: 'Optional Skill UUIDs to persistently equip onto the newly created Agent',
      example: ['660e8400-e29b-41d4-a716-446655440000'],
    }),
  connector_ids: z
    .array(z.uuid().refine(isConnectorId, { error: 'Invalid Connector UUID' }))
    .max(32)
    .optional()
    .meta({
      description: 'Optional Connector UUIDs allowed for the newly created Agent',
      example: ['770e8400-e29b-41d4-a716-446655440000'],
    }),
});

export class CreateAgentDto extends createZodDto(createAgentBodySchema) {}

export const updateAgentBodySchema = z
  .strictObject({
    handle: z
      .string()
      .refine(isNormalizedAgentHandle, {
        error: `Handle must be ${MIN_AGENT_HANDLE_LENGTH}–${MAX_AGENT_HANDLE_LENGTH} lowercase letters, numbers, or hyphens starting with a letter`,
      })
      .optional()
      .meta({
        description: 'Updated unique Agent @handle per Owner',
        example: 'sec-auditor',
        minLength: MIN_AGENT_HANDLE_LENGTH,
        maxLength: MAX_AGENT_HANDLE_LENGTH,
      }),
    name: z
      .string()
      .refine((v) => countCodePoints(v.trim()) >= 1, { error: 'Name is required' })
      .refine((v) => countCodePoints(v.trim()) <= MAX_AGENT_NAME_RUNES, {
        error: `Name must be at most ${MAX_AGENT_NAME_RUNES} characters`,
      })
      .optional()
      .meta({
        description: 'Updated display name of the Agent',
        example: 'Principal Security Auditor',
        minLength: 1,
        maxLength: MAX_AGENT_NAME_RUNES,
      }),
    role: z
      .string()
      .refine((v) => countCodePoints(v.trim()) >= 1, { error: 'Role is required' })
      .refine((v) => countCodePoints(v.trim()) <= MAX_AGENT_ROLE_RUNES, {
        error: `Role must be at most ${MAX_AGENT_ROLE_RUNES} characters`,
      })
      .optional()
      .meta({
        description: 'Updated role summary',
        example: 'Leads security architecture reviews.',
        minLength: 1,
        maxLength: MAX_AGENT_ROLE_RUNES,
      }),
    instructions: z
      .string()
      .refine((v) => countCodePoints(v.trim()) <= MAX_AGENT_INSTRUCTIONS_RUNES, {
        error: `Instructions must be at most ${MAX_AGENT_INSTRUCTIONS_RUNES} characters`,
      })
      .optional()
      .meta({
        description: 'Updated system instructions',
        maxLength: MAX_AGENT_INSTRUCTIONS_RUNES,
      }),
    avatar_key: z.enum(AGENT_AVATAR_KEYS).optional().meta({
      description: 'Updated pixel avatar sprite key',
      example: 'architect',
    }),
    desk_slot: z.number().int().min(0).max(MAX_DESK_SLOT).optional().meta({
      description: 'Updated desk slot index',
      example: 5,
      minimum: 0,
      maximum: MAX_DESK_SLOT,
    }),
    skill_ids: z
      .array(z.uuid().refine(isSkillId, { error: 'Invalid Skill UUID' }))
      .max(32)
      .optional()
      .meta({
        description: 'Optional replacement list of Skill UUIDs persistently equipped on this Agent',
        example: ['660e8400-e29b-41d4-a716-446655440000'],
      }),
    connector_ids: z
      .array(z.uuid().refine(isConnectorId, { error: 'Invalid Connector UUID' }))
      .max(32)
      .optional()
      .meta({
        description: 'Optional replacement list of Connector UUIDs allowed for this Agent',
        example: ['770e8400-e29b-41d4-a716-446655440000'],
      }),
  })
  .refine(
    (body) =>
      body.handle !== undefined ||
      body.name !== undefined ||
      body.role !== undefined ||
      body.instructions !== undefined ||
      body.avatar_key !== undefined ||
      body.desk_slot !== undefined ||
      body.skill_ids !== undefined ||
      body.connector_ids !== undefined,
    { error: 'At least one field must be provided to update' },
  );

export class UpdateAgentDto extends createZodDto(updateAgentBodySchema) {}

export const agentResponseSchema = z.object({
  id: z.uuid().meta({
    description: 'Unique Agent UUID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  }),
  owner_id: z.string().meta({
    description: 'Authenticated owner subject identifier',
    example: 'demo',
  }),
  handle: z.string().meta({
    description: 'Unique @handle without the leading @ symbol',
    example: 'lead',
  }),
  name: z.string().meta({
    description: 'Display name of the Agent',
    example: 'Engineering Lead',
  }),
  role: z.string().meta({
    description: 'Short role summary for the Agent',
    example: 'Coordinates multi-agent missions and delegates specialist work.',
  }),
  instructions: z.string().meta({
    description: 'System instructions guiding this Agent',
  }),
  avatar_key: z.enum(AGENT_AVATAR_KEYS).meta({
    description: 'Pixel avatar sprite key for Agent HQ',
    example: 'lead',
  }),
  desk_slot: z.number().int().meta({
    description: 'Desk slot index in Agent HQ',
    example: 0,
  }),
  is_seeded: z.boolean().meta({
    description: 'Whether this Agent was part of the initial seeded specialist roster',
    example: true,
  }),
  skill_ids: z.array(z.uuid()).meta({
    description: 'UUIDs of Skills currently equipped onto this Agent',
    example: ['660e8400-e29b-41d4-a716-446655440000'],
  }),
  skill_handles: z.array(z.string()).meta({
    description: 'Handles of Skills currently equipped onto this Agent',
    example: ['architecture-review', 'incident-triage'],
  }),
  connector_slugs: z.array(z.string()).meta({
    description: 'Slugs of Connectors currently allowed for this Agent',
    example: ['c3-workspace', 'ops-mcp'],
  }),
  created_at: z.string().meta({
    description: 'UTC creation timestamp',
    example: '2026-12-21T12:00:00Z',
  }),
  updated_at: z.string().meta({
    description: 'UTC last update timestamp',
    example: '2026-12-21T12:00:00Z',
  }),
});

export class AgentResponseDto extends createZodDto(agentResponseSchema) {}

export const agentListResponseSchema = z.object({
  items: z.array(agentResponseSchema).meta({
    description: 'Owner-scoped Agents ordered oldest first',
  }),
});

export class AgentListResponseDto extends createZodDto(agentListResponseSchema) {}

export {
  CreateSkillDto,
  createSkillBodySchema,
  SkillIdParamDto,
  skillIdParamSchema,
  SkillListResponseDto,
  skillListResponseSchema,
  SkillResponseDto,
  skillResponseSchema,
  UpdateSkillDto,
  updateSkillBodySchema,
} from './skill.dto';

export const connectorResponseSchema = z.object({
  id: z.uuid().meta({
    description: 'Unique Connector UUID',
    example: '770e8400-e29b-41d4-a716-446655440000',
  }),
  owner_id: z.string().meta({
    description: 'Authenticated owner subject identifier',
    example: 'demo',
  }),
  slug: z.string().meta({
    description: 'Unique Connector slug per Owner',
    example: 'c3-workspace',
  }),
  name: z.string().meta({
    description: 'Display name of the Connector',
    example: 'C3 Workspace',
  }),
  kind: z.enum(CONNECTOR_KINDS).meta({
    description: 'Connector transport tier',
    example: 'c3_workspace',
  }),
  description: z.string().meta({
    description: 'Short description of the tools this Connector provides',
  }),
  config: z.record(z.string(), z.unknown()).meta({
    description: 'Non-secret Connector configuration metadata',
  }),
  header_keys: z.array(z.string()).meta({
    description:
      'Names of encrypted auth headers configured on this Connector (values are never returned)',
    example: [],
  }),
  approval_policy: z.enum(APPROVAL_POLICIES).meta({
    description: 'Tool Approval policy governing tool calls on this Connector',
    example: 'require_approval',
  }),
  enabled: z.boolean().meta({
    description: 'Whether this Connector is currently active',
    example: true,
  }),
  is_builtin: z.boolean().meta({
    description: 'Whether this Connector was seeded as a built-in station',
    example: true,
  }),
  created_at: z.string().meta({
    description: 'UTC creation timestamp',
    example: '2026-12-21T12:00:00Z',
  }),
  updated_at: z.string().meta({
    description: 'UTC last update timestamp',
    example: '2026-12-21T12:00:00Z',
  }),
});

export class ConnectorResponseDto extends createZodDto(connectorResponseSchema) {}

export const connectorListResponseSchema = z.object({
  items: z.array(connectorResponseSchema).meta({
    description: 'Owner-scoped Connectors ordered oldest first',
  }),
});

export class ConnectorListResponseDto extends createZodDto(connectorListResponseSchema) {}

export const updateOwnerLlmSettingsBodySchema = z.strictObject({
  provider: z.enum(LLM_PROVIDERS).meta({
    description: 'LLM provider mode: deterministic mock or live OpenAI-compatible endpoint',
    example: 'mock',
  }),
  base_url: z
    .string()
    .refine((v) => countCodePoints(v.trim()) <= MAX_LLM_BASE_URL_RUNES, {
      error: `Base URL must be at most ${MAX_LLM_BASE_URL_RUNES} characters`,
    })
    .refine(isValidOptionalHttpUrl, {
      error: 'Base URL must be empty or a valid http(s) URL',
    })
    .optional()
    .meta({
      description: 'Optional OpenAI-compatible base URL (e.g. OpenAI, OpenRouter, or Ollama)',
      example: 'https://api.openai.com/v1',
      maxLength: MAX_LLM_BASE_URL_RUNES,
    }),
  model: z
    .string()
    .refine((v) => countCodePoints(v.trim()) >= 1, { error: 'Model is required' })
    .refine((v) => countCodePoints(v.trim()) <= MAX_LLM_MODEL_RUNES, {
      error: `Model must be at most ${MAX_LLM_MODEL_RUNES} characters`,
    })
    .meta({
      description: 'Model identifier to use for Agent Runs',
      example: 'gpt-4o-mini',
      minLength: 1,
      maxLength: MAX_LLM_MODEL_RUNES,
    }),
  api_key: z
    .string()
    .refine((v) => countCodePoints(v.trim()) <= MAX_LLM_API_KEY_RUNES, {
      error: `API key must be at most ${MAX_LLM_API_KEY_RUNES} characters`,
    })
    .optional()
    .meta({
      description:
        'Write-only BYOK API key encrypted at rest with AES-256-GCM; omit to keep the current stored key',
      maxLength: MAX_LLM_API_KEY_RUNES,
    }),
  clear_api_key: z.boolean().optional().meta({
    description: 'Set true to remove the stored encrypted BYOK API key',
    example: false,
  }),
});

export class UpdateOwnerLlmSettingsDto extends createZodDto(updateOwnerLlmSettingsBodySchema) {}

export const ownerLlmSettingsResponseSchema = z.object({
  provider: z.enum(LLM_PROVIDERS).meta({
    description: 'Active LLM provider for this Owner',
    example: 'mock',
  }),
  base_url: z.string().meta({
    description: 'Configured OpenAI-compatible base URL (empty for provider default)',
    example: '',
  }),
  model: z.string().meta({
    description: 'Active model identifier',
    example: 'gpt-4o-mini',
  }),
  has_api_key: z.boolean().meta({
    description: 'Whether a BYOK or server API key is configured (plaintext is never returned)',
    example: false,
  }),
  masked_api_key: z.string().nullable().meta({
    description: 'Non-reversible masked suffix of the configured API key, or null when unset',
    example: '••••abcd',
  }),
  updated_at: z.string().meta({
    description: 'UTC last update timestamp',
    example: '2026-12-21T12:00:00Z',
  }),
});

export class OwnerLlmSettingsResponseDto extends createZodDto(ownerLlmSettingsResponseSchema) {}
