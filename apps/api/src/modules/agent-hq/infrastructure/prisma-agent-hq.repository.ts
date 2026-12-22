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
  type ConnectorRecord,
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
  type SkillRecord,
} from '../domain/agent-hq.model';
import type {
  AgentHqRepository,
  CreateAgentRecordParams,
  DeleteAgentParams,
  EnsureOwnerSeededParams,
  GetAgentByIdParams,
  OwnerQueryParams,
  UpdateAgentRecordParams,
  UpsertOwnerLlmSettingsParams,
} from '../domain/agent-hq.repository';

const AGENT_SELECT_COLUMNS = Prisma.sql`
  a.id, a.owner_id, a.handle, a.name, a.role, a.instructions, a.avatar_key,
  a.desk_slot, a.is_seeded, a.created_at, a.updated_at,
  to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
  to_char(a.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at_iso,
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
  id, owner_id, handle, name, description, instructions, allowed_connectors, allowed_tools,
  is_starter, created_at, updated_at,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
  to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at_iso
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

const rawAgentRowsSchema = z.array(rawAgentRowSchema);
const rawSkillRowsSchema = z.array(rawSkillRowSchema);
const rawConnectorRowsSchema = z.array(rawConnectorRowSchema);
const rawLlmSettingsRowsSchema = z.array(rawLlmSettingsRowSchema);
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
  return message.includes('uq_agents_owner_handle') || message.includes('23505');
}

function translateDbError(err: unknown, handleForConflict?: string): never {
  if (err instanceof QueryCanceledError) {
    throw new AgentHqAbortedError(err.message);
  }
  if (handleForConflict !== undefined && isUniqueConstraintError(err)) {
    throw new AgentHandleConflictError(handleForConflict);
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
      now,
      signal,
      timeoutMs,
    } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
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
      return translateDbError(err, handle);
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
      return translateDbError(err, handle);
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
          FROM skills
          WHERE owner_id = ${ownerId}
          ORDER BY created_at ASC, id ASC
        `;
        return rawSkillRowsSchema.parse(rawRows).map(rawSkillToDomain);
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
}
