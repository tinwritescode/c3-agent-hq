import { randomUUID } from 'node:crypto';

import type { OwnerId } from '../../note/domain/note.model';

import {
  type AgentAvatarKey,
  type AgentHandle,
  AgentHandleConflictError,
  type AgentHqCancellation,
  type AgentId,
  AgentNotFoundError,
  type AgentRecord,
  type ConnectorId,
  type ConnectorRecord,
  type LlmProvider,
  type OwnerLlmSettingsRecord,
  parseAgentId,
  parseConnectorId,
  parseSkillId,
  type SkillId,
  type SkillRecord,
} from './agent-hq.model';
import {
  type SeedAgentBlueprint,
  type SeedConnectorBlueprint,
  type SeedSkillBlueprint,
} from './agent-hq.seed';

export interface OwnerQueryParams extends AgentHqCancellation {
  readonly ownerId: OwnerId;
}

export interface EnsureOwnerSeededParams extends OwnerQueryParams {
  readonly agents: readonly SeedAgentBlueprint[];
  readonly skills: readonly SeedSkillBlueprint[];
  readonly connectors: readonly SeedConnectorBlueprint[];
}

export interface GetAgentByIdParams extends OwnerQueryParams {
  readonly agentId: AgentId;
}

export interface CreateAgentRecordParams extends OwnerQueryParams {
  readonly id: AgentId;
  readonly handle: AgentHandle;
  readonly name: string;
  readonly role: string;
  readonly instructions: string;
  readonly avatarKey: AgentAvatarKey;
  readonly deskSlot: number;
  readonly now: Date;
}

export interface UpdateAgentRecordParams extends OwnerQueryParams {
  readonly agentId: AgentId;
  readonly handle?: AgentHandle | undefined;
  readonly name?: string | undefined;
  readonly role?: string | undefined;
  readonly instructions?: string | undefined;
  readonly avatarKey?: AgentAvatarKey | undefined;
  readonly deskSlot?: number | undefined;
  readonly now: Date;
}

export interface DeleteAgentParams extends OwnerQueryParams {
  readonly agentId: AgentId;
}

export interface UpsertOwnerLlmSettingsParams extends OwnerQueryParams {
  readonly provider: LlmProvider;
  readonly baseUrl: string;
  readonly model: string;
  readonly encryptedApiKey: string | null;
  readonly now: Date;
}

export interface AgentHqRepository {
  ensureOwnerSeeded(params: EnsureOwnerSeededParams): Promise<void>;
  listAgents(params: OwnerQueryParams): Promise<AgentRecord[]>;
  getAgentById(params: GetAgentByIdParams): Promise<AgentRecord>;
  createAgent(params: CreateAgentRecordParams): Promise<AgentRecord>;
  updateAgent(params: UpdateAgentRecordParams): Promise<AgentRecord>;
  deleteAgent(params: DeleteAgentParams): Promise<void>;
  listSkills(params: OwnerQueryParams): Promise<SkillRecord[]>;
  listConnectors(params: OwnerQueryParams): Promise<ConnectorRecord[]>;
  getOwnerLlmSettings(params: OwnerQueryParams): Promise<OwnerLlmSettingsRecord | null>;
  upsertOwnerLlmSettings(params: UpsertOwnerLlmSettingsParams): Promise<OwnerLlmSettingsRecord>;
}

export const AGENT_HQ_REPOSITORY_TOKEN = Symbol('AGENT_HQ_REPOSITORY');

interface StoredAgent {
  readonly id: AgentId;
  readonly ownerId: OwnerId;
  readonly handle: AgentHandle;
  readonly name: string;
  readonly role: string;
  readonly instructions: string;
  readonly avatarKey: AgentAvatarKey;
  readonly deskSlot: number;
  readonly isSeeded: boolean;
  readonly skillIds: Set<SkillId>;
  readonly connectorIds: Set<ConnectorId>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/**
 * In-memory Agent HQ repository for fast unit/HTTP tests and database-free OpenAPI generation.
 */
export class InMemoryAgentHqRepository implements AgentHqRepository {
  private readonly seededOwners = new Set<OwnerId>();
  private readonly agents = new Map<AgentId, StoredAgent>();
  private readonly skills = new Map<SkillId, SkillRecord>();
  private readonly connectors = new Map<ConnectorId, ConnectorRecord>();
  private readonly llmSettings = new Map<OwnerId, OwnerLlmSettingsRecord>();

  async ensureOwnerSeeded(params: EnsureOwnerSeededParams): Promise<void> {
    if (this.seededOwners.has(params.ownerId)) {
      return;
    }
    this.seededOwners.add(params.ownerId);

    const baseTime = Date.now();
    const skillIdByHandle = new Map<string, SkillId>();
    const connectorIdBySlug = new Map<string, ConnectorId>();

    params.connectors.forEach((bp, idx) => {
      const id = parseConnectorId(randomUUID());
      const ts = new Date(baseTime + idx);
      const record: ConnectorRecord = {
        id,
        ownerId: params.ownerId,
        slug: bp.slug,
        name: bp.name,
        kind: bp.kind,
        description: bp.description,
        configJson: { ...bp.configJson },
        encryptedHeaders: null,
        approvalPolicy: bp.approvalPolicy,
        enabled: true,
        isBuiltin: true,
        createdAt: ts,
        updatedAt: ts,
      };
      this.connectors.set(id, record);
      connectorIdBySlug.set(bp.slug, id);
    });

    params.skills.forEach((bp, idx) => {
      const id = parseSkillId(randomUUID());
      const ts = new Date(baseTime + idx);
      const record: SkillRecord = {
        id,
        ownerId: params.ownerId,
        handle: bp.handle,
        name: bp.name,
        description: bp.description,
        instructions: bp.instructions,
        allowedConnectors: [...bp.allowedConnectors],
        allowedTools: [...bp.allowedTools],
        isStarter: true,
        createdAt: ts,
        updatedAt: ts,
      };
      this.skills.set(id, record);
      skillIdByHandle.set(bp.handle, id);
    });

    params.agents.forEach((bp, idx) => {
      const id = parseAgentId(randomUUID());
      const ts = new Date(baseTime + idx);
      const skillIds = new Set<SkillId>();
      for (const skillHandle of bp.skillHandles) {
        const skillId = skillIdByHandle.get(skillHandle);
        if (skillId !== undefined) {
          skillIds.add(skillId);
        }
      }
      const connectorIds = new Set<ConnectorId>();
      for (const connectorSlug of bp.connectorSlugs) {
        const connectorId = connectorIdBySlug.get(connectorSlug);
        if (connectorId !== undefined) {
          connectorIds.add(connectorId);
        }
      }
      this.agents.set(id, {
        id,
        ownerId: params.ownerId,
        handle: bp.handle,
        name: bp.name,
        role: bp.role,
        instructions: bp.instructions,
        avatarKey: bp.avatarKey,
        deskSlot: bp.deskSlot,
        isSeeded: true,
        skillIds,
        connectorIds,
        createdAt: ts,
        updatedAt: ts,
      });
    });
  }

  private hydrateAgent(stored: StoredAgent): AgentRecord {
    const skillHandles: string[] = [];
    for (const skillId of stored.skillIds) {
      const skill = this.skills.get(skillId);
      if (skill !== undefined && skill.ownerId === stored.ownerId) {
        skillHandles.push(skill.handle);
      }
    }
    skillHandles.sort();

    const connectorSlugs: string[] = [];
    for (const connectorId of stored.connectorIds) {
      const connector = this.connectors.get(connectorId);
      if (connector !== undefined && connector.ownerId === stored.ownerId) {
        connectorSlugs.push(connector.slug);
      }
    }
    connectorSlugs.sort();

    return {
      id: stored.id,
      ownerId: stored.ownerId,
      handle: stored.handle,
      name: stored.name,
      role: stored.role,
      instructions: stored.instructions,
      avatarKey: stored.avatarKey,
      deskSlot: stored.deskSlot,
      isSeeded: stored.isSeeded,
      skillHandles,
      connectorSlugs,
      createdAt: stored.createdAt,
      updatedAt: stored.updatedAt,
    };
  }

  async listAgents(params: OwnerQueryParams): Promise<AgentRecord[]> {
    return [...this.agents.values()]
      .filter((agent) => agent.ownerId === params.ownerId)
      .toSorted((a, b) => {
        const diff = a.createdAt.getTime() - b.createdAt.getTime();
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
      })
      .map((agent) => this.hydrateAgent(agent));
  }

  async getAgentById(params: GetAgentByIdParams): Promise<AgentRecord> {
    const found = this.agents.get(params.agentId);
    if (found?.ownerId !== params.ownerId) {
      throw new AgentNotFoundError();
    }
    return this.hydrateAgent(found);
  }

  async createAgent(params: CreateAgentRecordParams): Promise<AgentRecord> {
    for (const existing of this.agents.values()) {
      if (existing.ownerId === params.ownerId && existing.handle === params.handle) {
        throw new AgentHandleConflictError(params.handle);
      }
    }
    const stored: StoredAgent = {
      id: params.id,
      ownerId: params.ownerId,
      handle: params.handle,
      name: params.name,
      role: params.role,
      instructions: params.instructions,
      avatarKey: params.avatarKey,
      deskSlot: params.deskSlot,
      isSeeded: false,
      skillIds: new Set<SkillId>(),
      connectorIds: new Set<ConnectorId>(),
      createdAt: params.now,
      updatedAt: params.now,
    };
    this.agents.set(stored.id, stored);
    return this.hydrateAgent(stored);
  }

  async updateAgent(params: UpdateAgentRecordParams): Promise<AgentRecord> {
    const existing = this.agents.get(params.agentId);
    if (existing?.ownerId !== params.ownerId) {
      throw new AgentNotFoundError();
    }
    const nextHandle = params.handle ?? existing.handle;
    if (nextHandle !== existing.handle) {
      for (const other of this.agents.values()) {
        if (
          other.ownerId === params.ownerId &&
          other.id !== existing.id &&
          other.handle === nextHandle
        ) {
          throw new AgentHandleConflictError(nextHandle);
        }
      }
    }
    const updated: StoredAgent = {
      ...existing,
      handle: nextHandle,
      name: params.name ?? existing.name,
      role: params.role ?? existing.role,
      instructions: params.instructions ?? existing.instructions,
      avatarKey: params.avatarKey ?? existing.avatarKey,
      deskSlot: params.deskSlot ?? existing.deskSlot,
      updatedAt: params.now,
    };
    this.agents.set(updated.id, updated);
    return this.hydrateAgent(updated);
  }

  async deleteAgent(params: DeleteAgentParams): Promise<void> {
    const existing = this.agents.get(params.agentId);
    if (existing?.ownerId !== params.ownerId) {
      throw new AgentNotFoundError();
    }
    this.agents.delete(existing.id);
  }

  async listSkills(params: OwnerQueryParams): Promise<SkillRecord[]> {
    return [...this.skills.values()]
      .filter((skill) => skill.ownerId === params.ownerId)
      .toSorted((a, b) => {
        const diff = a.createdAt.getTime() - b.createdAt.getTime();
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
      });
  }

  async listConnectors(params: OwnerQueryParams): Promise<ConnectorRecord[]> {
    return [...this.connectors.values()]
      .filter((connector) => connector.ownerId === params.ownerId)
      .toSorted((a, b) => {
        const diff = a.createdAt.getTime() - b.createdAt.getTime();
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
      });
  }

  async getOwnerLlmSettings(params: OwnerQueryParams): Promise<OwnerLlmSettingsRecord | null> {
    return this.llmSettings.get(params.ownerId) ?? null;
  }

  async upsertOwnerLlmSettings(
    params: UpsertOwnerLlmSettingsParams,
  ): Promise<OwnerLlmSettingsRecord> {
    const record: OwnerLlmSettingsRecord = {
      ownerId: params.ownerId,
      provider: params.provider,
      baseUrl: params.baseUrl,
      model: params.model,
      encryptedApiKey: params.encryptedApiKey,
      updatedAt: params.now,
    };
    this.llmSettings.set(params.ownerId, record);
    return record;
  }
}
