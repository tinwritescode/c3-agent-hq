import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

import { countCodePoints } from '../../note/domain/note.model';
import { isConnectorSlug, isSkillHandle, isSkillId } from '../domain/agent-hq.model';
import {
  isValidSkillToolName,
  MAX_SKILL_ALLOWED_CONNECTORS,
  MAX_SKILL_ALLOWED_TOOLS,
  MAX_SKILL_DESCRIPTION_RUNES,
  MAX_SKILL_DOCUMENT_RUNES,
  MAX_SKILL_HANDLE_LENGTH,
  MAX_SKILL_INSTRUCTIONS_RUNES,
  MAX_SKILL_NAME_RUNES,
  MIN_SKILL_HANDLE_LENGTH,
} from '../domain/skill-document';

function isNormalizedSkillHandle(value: string): boolean {
  return isSkillHandle(value.trim().replace(/^\/+/, '').toLowerCase());
}

function isNormalizedConnectorSlug(value: string): boolean {
  return isConnectorSlug(value.trim().toLowerCase());
}

export const skillIdParamSchema = z.object({
  skillId: z.uuid().refine(isSkillId, { error: 'Invalid UUID' }).meta({
    description: 'Skill UUID',
    example: '660e8400-e29b-41d4-a716-446655440000',
  }),
});

export class SkillIdParamDto extends createZodDto(skillIdParamSchema) {}

const skillHandleField = z
  .string()
  .refine(isNormalizedSkillHandle, {
    error: `Handle must be ${MIN_SKILL_HANDLE_LENGTH}–${MAX_SKILL_HANDLE_LENGTH} lowercase letters, numbers, or hyphens starting with a letter`,
  })
  .meta({
    description: 'Unique Skill /handle per Owner (leading / optional)',
    example: 'release-checklist',
    minLength: MIN_SKILL_HANDLE_LENGTH,
    maxLength: MAX_SKILL_HANDLE_LENGTH,
  });

const skillNameField = z
  .string()
  .refine((v) => countCodePoints(v.trim()) >= 1, { error: 'Name is required' })
  .refine((v) => countCodePoints(v.trim()) <= MAX_SKILL_NAME_RUNES, {
    error: `Name must be at most ${MAX_SKILL_NAME_RUNES} characters`,
  })
  .meta({
    description: 'Human-readable Skill name',
    example: 'Release Checklist',
    minLength: 1,
    maxLength: MAX_SKILL_NAME_RUNES,
  });

const skillDescriptionField = z
  .string()
  .refine((v) => countCodePoints(v.trim()) >= 1, { error: 'Description is required' })
  .refine((v) => countCodePoints(v.trim()) <= MAX_SKILL_DESCRIPTION_RUNES, {
    error: `Description must be at most ${MAX_SKILL_DESCRIPTION_RUNES} characters`,
  })
  .meta({
    description: 'Short description explaining when to invoke or equip this Skill',
    example: 'Validates migration safety, contract parity, and rollback steps before shipping.',
    minLength: 1,
    maxLength: MAX_SKILL_DESCRIPTION_RUNES,
  });

const skillInstructionsField = z
  .string()
  .refine((v) => countCodePoints(v.trim()) >= 1, { error: 'Instructions are required' })
  .refine((v) => countCodePoints(v.trim()) <= MAX_SKILL_INSTRUCTIONS_RUNES, {
    error: `Instructions must be at most ${MAX_SKILL_INSTRUCTIONS_RUNES} characters`,
  })
  .meta({
    description: 'Markdown instruction body for this Skill',
    example:
      '# Release Checklist\n\n1. Verify forward-only SQL migrations.\n2. Run contract checks.',
    minLength: 1,
    maxLength: MAX_SKILL_INSTRUCTIONS_RUNES,
  });

const allowedConnectorsField = z
  .array(
    z.string().refine(isNormalizedConnectorSlug, {
      error:
        'Each allowed connector slug must be 2–32 lowercase letters, numbers, or hyphens starting with a letter',
    }),
  )
  .max(MAX_SKILL_ALLOWED_CONNECTORS)
  .meta({
    description: 'Connector slugs permitted when this Skill is active',
    example: ['c3-workspace', 'ops-mcp'],
  });

const allowedToolsField = z
  .array(
    z.string().refine((v) => isValidSkillToolName(v.trim()), {
      error:
        'Each allowed tool name must start with a letter and contain only letters, numbers, _, ., :, or -',
    }),
  )
  .max(MAX_SKILL_ALLOWED_TOOLS)
  .meta({
    description: 'Tool names permitted when this Skill is active',
    example: ['list_notes', 'get_note'],
  });

const skillMdField = z
  .string()
  .refine((v) => countCodePoints(v.trim()) >= 1, { error: 'SKILL.md document is required' })
  .refine((v) => countCodePoints(v) <= MAX_SKILL_DOCUMENT_RUNES, {
    error: `SKILL.md document must be at most ${MAX_SKILL_DOCUMENT_RUNES} characters`,
  })
  .meta({
    description: 'Complete SKILL.md document with YAML frontmatter and Markdown instruction body',
    example:
      '---\nhandle: release-checklist\nname: Release Checklist\ndescription: Pre-release checks.\nallowedConnectors: [c3-workspace]\nallowedTools: [list_notes, get_note]\n---\n\n# Release Checklist\n\n1. Verify contract parity.',
    minLength: 1,
    maxLength: MAX_SKILL_DOCUMENT_RUNES,
  });

export const createSkillBodySchema = z
  .strictObject({
    skill_md: skillMdField.optional(),
    handle: skillHandleField.optional(),
    name: skillNameField.optional(),
    description: skillDescriptionField.optional(),
    instructions: skillInstructionsField.optional(),
    allowed_connectors: allowedConnectorsField.optional(),
    allowed_tools: allowedToolsField.optional(),
  })
  .superRefine((body, ctx) => {
    const hasSkillMd = body.skill_md !== undefined;
    const hasStructured =
      body.handle !== undefined ||
      body.name !== undefined ||
      body.description !== undefined ||
      body.instructions !== undefined ||
      body.allowed_connectors !== undefined ||
      body.allowed_tools !== undefined;

    if (!hasSkillMd && !hasStructured) {
      ctx.addIssue({
        code: 'custom',
        message: 'Provide either skill_md or structured Skill fields',
      });
      return;
    }
    if (hasSkillMd && hasStructured) {
      ctx.addIssue({
        code: 'custom',
        message: 'Provide either skill_md or structured Skill fields, not both',
      });
      return;
    }
    if (!hasSkillMd) {
      if (body.handle === undefined) {
        ctx.addIssue({ code: 'custom', path: ['handle'], message: 'Handle is required' });
      }
      if (body.name === undefined) {
        ctx.addIssue({ code: 'custom', path: ['name'], message: 'Name is required' });
      }
      if (body.description === undefined) {
        ctx.addIssue({ code: 'custom', path: ['description'], message: 'Description is required' });
      }
      if (body.instructions === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['instructions'],
          message: 'Instructions are required',
        });
      }
    }
  });

export class CreateSkillDto extends createZodDto(createSkillBodySchema) {}

export const updateSkillBodySchema = z
  .strictObject({
    skill_md: skillMdField.optional(),
    handle: skillHandleField.optional(),
    name: skillNameField.optional(),
    description: skillDescriptionField.optional(),
    instructions: skillInstructionsField.optional(),
    allowed_connectors: allowedConnectorsField.optional(),
    allowed_tools: allowedToolsField.optional(),
  })
  .superRefine((body, ctx) => {
    const hasSkillMd = body.skill_md !== undefined;
    const hasStructured =
      body.handle !== undefined ||
      body.name !== undefined ||
      body.description !== undefined ||
      body.instructions !== undefined ||
      body.allowed_connectors !== undefined ||
      body.allowed_tools !== undefined;

    if (!hasSkillMd && !hasStructured) {
      ctx.addIssue({
        code: 'custom',
        message: 'At least one Skill field or skill_md document must be provided to update',
      });
      return;
    }
    if (hasSkillMd && hasStructured) {
      ctx.addIssue({
        code: 'custom',
        message: 'Provide either skill_md or structured Skill fields, not both',
      });
    }
  });

export class UpdateSkillDto extends createZodDto(updateSkillBodySchema) {}

export const skillResponseSchema = z.object({
  id: z.uuid().meta({
    description: 'Unique Skill UUID',
    example: '660e8400-e29b-41d4-a716-446655440000',
  }),
  owner_id: z.string().meta({
    description: 'Authenticated owner subject identifier',
    example: 'demo',
  }),
  handle: z.string().meta({
    description: 'Unique /skill handle per Owner',
    example: 'deep-research',
  }),
  name: z.string().meta({
    description: 'Human-readable Skill name',
    example: 'Deep Research',
  }),
  description: z.string().meta({
    description: 'Short summary of when to use this Skill',
  }),
  instructions: z.string().meta({
    description: 'Markdown instruction body without frontmatter',
  }),
  skill_md: z.string().meta({
    description: 'Canonical SKILL.md document with YAML frontmatter and Markdown instruction body',
  }),
  allowed_connectors: z.array(z.string()).meta({
    description: 'Connector slugs permitted when this Skill is active',
    example: ['c3-workspace', 'ops-mcp'],
  }),
  allowed_tools: z.array(z.string()).meta({
    description: 'Tool names permitted when this Skill is active',
    example: ['list_notes', 'get_note'],
  }),
  is_starter: z.boolean().meta({
    description: 'Whether this Skill was seeded as a curated starter Skill',
    example: true,
  }),
  equipped_agent_ids: z.array(z.uuid()).meta({
    description: 'UUIDs of Agents that currently have this Skill equipped',
    example: ['550e8400-e29b-41d4-a716-446655440000'],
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

export class SkillResponseDto extends createZodDto(skillResponseSchema) {}

export const skillListResponseSchema = z.object({
  items: z.array(skillResponseSchema).meta({
    description: 'Owner-scoped Skills ordered oldest first',
  }),
});

export class SkillListResponseDto extends createZodDto(skillListResponseSchema) {}
