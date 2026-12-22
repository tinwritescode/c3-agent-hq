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
  type ApprovalPolicy,
  BuiltinConnectorProtectedError,
  type ConnectorId,
  type ConnectorKind,
  ConnectorNotFoundError,
  type ConnectorRecord,
  type ConnectorSlug,
  ConnectorSlugConflictError,
  type LlmProvider,
  type OwnerLlmSettingsRecord,
  parseAgentId,
  parseConnectorId,
  parseSkillId,
  type SkillHandle,
  SkillHandleConflictError,
  type SkillId,
  SkillNotFoundError,
  type SkillRecord,
  ToolApprovalAlreadyDecidedError,
  ToolApprovalNotFoundError,
} from './agent-hq.model';
import {
  type SeedAgentBlueprint,
  type SeedConnectorBlueprint,
  type SeedSkillBlueprint,
} from './agent-hq.seed';
import {
  type AgentMessageId,
  type AgentMessageRecord,
  type AgentMessageRole,
  type AgentRunId,
  AgentRunNotFoundError,
  type AgentRunRecord,
  type AgentRunStatus,
  type AgentRunStepId,
  type AgentRunStepRecord,
  type AgentStepStatus,
  type AgentStepType,
  type AgentThreadId,
  AgentThreadNotFoundError,
  type AgentThreadRecord,
  type SubAgentSpanId,
  type SubAgentSpanRecord,
  type SubAgentSpanStatus,
  type ToolApprovalId,
  type ToolApprovalRecord,
  type ToolApprovalStatus,
} from './agent-orchestration.model';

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
  readonly skillIds?: readonly SkillId[] | undefined;
  readonly connectorIds?: readonly ConnectorId[] | undefined;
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
  readonly skillIds?: readonly SkillId[] | undefined;
  readonly connectorIds?: readonly ConnectorId[] | undefined;
  readonly now: Date;
}

export interface DeleteAgentParams extends OwnerQueryParams {
  readonly agentId: AgentId;
}

export interface GetSkillByIdParams extends OwnerQueryParams {
  readonly skillId: SkillId;
}

export interface CreateSkillRecordParams extends OwnerQueryParams {
  readonly id: SkillId;
  readonly handle: SkillHandle;
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
  readonly allowedConnectors: readonly string[];
  readonly allowedTools: readonly string[];
  readonly now: Date;
}

export interface UpdateSkillRecordParams extends OwnerQueryParams {
  readonly skillId: SkillId;
  readonly handle?: SkillHandle | undefined;
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly instructions?: string | undefined;
  readonly allowedConnectors?: readonly string[] | undefined;
  readonly allowedTools?: readonly string[] | undefined;
  readonly now: Date;
}

export interface DeleteSkillParams extends OwnerQueryParams {
  readonly skillId: SkillId;
}

export interface SetAgentSkillsParams extends OwnerQueryParams {
  readonly agentId: AgentId;
  readonly skillIds: readonly SkillId[];
  readonly now: Date;
}

export interface AgentSkillLinkParams extends OwnerQueryParams {
  readonly agentId: AgentId;
  readonly skillId: SkillId;
  readonly now: Date;
}

export interface GetConnectorByIdParams extends OwnerQueryParams {
  readonly connectorId: ConnectorId;
}

export interface CreateConnectorRecordParams extends OwnerQueryParams {
  readonly id: ConnectorId;
  readonly slug: ConnectorSlug;
  readonly name: string;
  readonly kind: ConnectorKind;
  readonly description: string;
  readonly configJson: Readonly<Record<string, unknown>>;
  readonly encryptedHeaders: string | null;
  readonly approvalPolicy: ApprovalPolicy;
  readonly enabled: boolean;
  readonly now: Date;
}

export interface UpdateConnectorRecordParams extends OwnerQueryParams {
  readonly connectorId: ConnectorId;
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly configJson?: Readonly<Record<string, unknown>> | undefined;
  readonly encryptedHeaders?: string | null | undefined;
  readonly approvalPolicy?: ApprovalPolicy | undefined;
  readonly enabled?: boolean | undefined;
  readonly now: Date;
}

export interface DeleteConnectorParams extends OwnerQueryParams {
  readonly connectorId: ConnectorId;
}

export interface CreateToolApprovalRecordParams extends OwnerQueryParams {
  readonly id: ToolApprovalId;
  readonly runId: AgentRunId;
  readonly agentId: string | null;
  readonly agentHandle: string | null;
  readonly connectorId: string | null;
  readonly connectorSlug: string | null;
  readonly connectorName: string | null;
  readonly toolName: string;
  readonly argumentsJson: Readonly<Record<string, unknown>>;
  readonly now: Date;
}

export interface GetToolApprovalByIdParams extends OwnerQueryParams {
  readonly approvalId: ToolApprovalId;
}

export interface ListToolApprovalsByOwnerParams extends OwnerQueryParams {
  readonly runId?: AgentRunId | undefined;
  readonly status?: ToolApprovalStatus | undefined;
}

export interface UpdateToolApprovalRecordParams extends OwnerQueryParams {
  readonly approvalId: ToolApprovalId;
  readonly status: ToolApprovalStatus;
  readonly decisionNote: string;
  readonly resultJson: Readonly<Record<string, unknown>>;
  readonly decidedAt: Date;
}

export interface ClaimPendingToolApprovalParams extends OwnerQueryParams {
  readonly approvalId: ToolApprovalId;
  readonly status: Exclude<ToolApprovalStatus, 'pending'>;
  readonly decisionNote: string;
  readonly resultJson: Readonly<Record<string, unknown>>;
  readonly decidedAt: Date;
}

export interface RejectPendingToolApprovalsByRunParams extends OwnerQueryParams {
  readonly runId: AgentRunId;
  readonly decisionNote: string;
  readonly resultJson: Readonly<Record<string, unknown>>;
  readonly decidedAt: Date;
}

export interface UpsertOwnerLlmSettingsParams extends OwnerQueryParams {
  readonly provider: LlmProvider;
  readonly baseUrl: string;
  readonly model: string;
  readonly encryptedApiKey: string | null;
  readonly now: Date;
}

export interface CreateAgentThreadRecordParams extends OwnerQueryParams {
  readonly id: AgentThreadId;
  readonly title: string;
  readonly now: Date;
}

export interface GetAgentThreadParams extends OwnerQueryParams {
  readonly threadId: AgentThreadId;
}

export interface UpdateAgentThreadRecordParams extends OwnerQueryParams {
  readonly threadId: AgentThreadId;
  readonly title?: string | undefined;
  readonly now: Date;
}

export interface DeleteAgentThreadParams extends OwnerQueryParams {
  readonly threadId: AgentThreadId;
}

export interface CreateAgentRunRecordParams extends OwnerQueryParams {
  readonly id: AgentRunId;
  readonly threadId: AgentThreadId;
  readonly rootAgentId: string | null;
  readonly status: AgentRunStatus;
  readonly activeSkillHandles: readonly string[];
  readonly maxHops: number;
  readonly maxSteps: number;
  readonly now: Date;
}

export interface GetAgentRunParams extends OwnerQueryParams {
  readonly runId: AgentRunId;
}

export interface ListThreadRunsParams extends OwnerQueryParams {
  readonly threadId: AgentThreadId;
}

export interface UpdateAgentRunRecordParams extends OwnerQueryParams {
  readonly runId: AgentRunId;
  readonly status?: AgentRunStatus | undefined;
  readonly hopCount?: number | undefined;
  readonly stepCount?: number | undefined;
  readonly errorMessage?: string | undefined;
  readonly startedAt?: Date | null | undefined;
  readonly completedAt?: Date | null | undefined;
  readonly now: Date;
}

export interface CreateAgentMessageRecordParams extends OwnerQueryParams {
  readonly id: AgentMessageId;
  readonly threadId: AgentThreadId;
  readonly runId: AgentRunId | null;
  readonly role: AgentMessageRole;
  readonly agentId: string | null;
  readonly targetAgentId: string | null;
  readonly agentHandle: string | null;
  readonly targetAgentHandle: string | null;
  readonly content: string;
  readonly metadataJson: Readonly<Record<string, unknown>>;
  readonly now: Date;
}

export interface ListThreadMessagesParams extends OwnerQueryParams {
  readonly threadId: AgentThreadId;
}

export interface ListRunChildrenParams extends OwnerQueryParams {
  readonly runId: AgentRunId;
}

export interface CreateAgentRunStepRecordParams extends OwnerQueryParams {
  readonly id: AgentRunStepId;
  readonly runId: AgentRunId;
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
  readonly now: Date;
}

export interface CreateSubAgentSpanRecordParams extends OwnerQueryParams {
  readonly id: SubAgentSpanId;
  readonly runId: AgentRunId;
  readonly parentAgentId: string | null;
  readonly parentAgentHandle: string | null;
  readonly label: string;
  readonly task: string;
  readonly status: SubAgentSpanStatus;
  readonly metadataJson: Readonly<Record<string, unknown>>;
  readonly now: Date;
}

export interface UpdateSubAgentSpanRecordParams extends OwnerQueryParams {
  readonly spanId: SubAgentSpanId;
  readonly status?: SubAgentSpanStatus | undefined;
  readonly resultText?: string | undefined;
  readonly metadataJson?: Readonly<Record<string, unknown>> | undefined;
  readonly startedAt?: Date | null | undefined;
  readonly completedAt?: Date | null | undefined;
}

export interface AgentHqRepository {
  ensureOwnerSeeded(params: EnsureOwnerSeededParams): Promise<void>;
  listAgents(params: OwnerQueryParams): Promise<AgentRecord[]>;
  getAgentById(params: GetAgentByIdParams): Promise<AgentRecord>;
  createAgent(params: CreateAgentRecordParams): Promise<AgentRecord>;
  updateAgent(params: UpdateAgentRecordParams): Promise<AgentRecord>;
  deleteAgent(params: DeleteAgentParams): Promise<void>;
  listSkills(params: OwnerQueryParams): Promise<SkillRecord[]>;
  getSkillById(params: GetSkillByIdParams): Promise<SkillRecord>;
  createSkill(params: CreateSkillRecordParams): Promise<SkillRecord>;
  updateSkill(params: UpdateSkillRecordParams): Promise<SkillRecord>;
  deleteSkill(params: DeleteSkillParams): Promise<void>;
  setAgentSkills(params: SetAgentSkillsParams): Promise<AgentRecord>;
  equipAgentSkill(params: AgentSkillLinkParams): Promise<AgentRecord>;
  unequipAgentSkill(params: AgentSkillLinkParams): Promise<AgentRecord>;
  listConnectors(params: OwnerQueryParams): Promise<ConnectorRecord[]>;
  getConnectorById(params: GetConnectorByIdParams): Promise<ConnectorRecord>;
  createConnector(params: CreateConnectorRecordParams): Promise<ConnectorRecord>;
  updateConnector(params: UpdateConnectorRecordParams): Promise<ConnectorRecord>;
  deleteConnector(params: DeleteConnectorParams): Promise<void>;
  getOwnerLlmSettings(params: OwnerQueryParams): Promise<OwnerLlmSettingsRecord | null>;
  upsertOwnerLlmSettings(params: UpsertOwnerLlmSettingsParams): Promise<OwnerLlmSettingsRecord>;

  listThreads(params: OwnerQueryParams): Promise<AgentThreadRecord[]>;
  createThread(params: CreateAgentThreadRecordParams): Promise<AgentThreadRecord>;
  getThreadById(params: GetAgentThreadParams): Promise<AgentThreadRecord>;
  updateThread(params: UpdateAgentThreadRecordParams): Promise<AgentThreadRecord>;
  deleteThread(params: DeleteAgentThreadParams): Promise<void>;

  createRun(params: CreateAgentRunRecordParams): Promise<AgentRunRecord>;
  getRunById(params: GetAgentRunParams): Promise<AgentRunRecord>;
  listRunsByThread(params: ListThreadRunsParams): Promise<AgentRunRecord[]>;
  updateRun(params: UpdateAgentRunRecordParams): Promise<AgentRunRecord>;

  createMessage(params: CreateAgentMessageRecordParams): Promise<AgentMessageRecord>;
  listMessagesByThread(params: ListThreadMessagesParams): Promise<AgentMessageRecord[]>;
  listMessagesByRun(params: ListRunChildrenParams): Promise<AgentMessageRecord[]>;

  createRunStep(params: CreateAgentRunStepRecordParams): Promise<AgentRunStepRecord>;
  listRunStepsByRun(params: ListRunChildrenParams): Promise<AgentRunStepRecord[]>;

  createSubAgentSpan(params: CreateSubAgentSpanRecordParams): Promise<SubAgentSpanRecord>;
  updateSubAgentSpan(params: UpdateSubAgentSpanRecordParams): Promise<SubAgentSpanRecord>;
  listSubAgentSpansByRun(params: ListRunChildrenParams): Promise<SubAgentSpanRecord[]>;

  createToolApproval(params: CreateToolApprovalRecordParams): Promise<ToolApprovalRecord>;
  getToolApprovalById(params: GetToolApprovalByIdParams): Promise<ToolApprovalRecord>;
  claimPendingToolApproval(params: ClaimPendingToolApprovalParams): Promise<ToolApprovalRecord>;
  updateToolApproval(params: UpdateToolApprovalRecordParams): Promise<ToolApprovalRecord>;
  rejectPendingToolApprovalsByRun(
    params: RejectPendingToolApprovalsByRunParams,
  ): Promise<ToolApprovalRecord[]>;
  listToolApprovalsByRun(params: ListRunChildrenParams): Promise<ToolApprovalRecord[]>;
  listToolApprovalsByOwner(params: ListToolApprovalsByOwnerParams): Promise<ToolApprovalRecord[]>;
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
  private readonly threads = new Map<AgentThreadId, AgentThreadRecord>();
  private readonly runs = new Map<AgentRunId, AgentRunRecord>();
  private readonly messages = new Map<AgentMessageId, AgentMessageRecord>();
  private readonly steps = new Map<AgentRunStepId, AgentRunStepRecord>();
  private readonly subAgentSpans = new Map<SubAgentSpanId, SubAgentSpanRecord>();
  private readonly toolApprovals = new Map<string, ToolApprovalRecord>();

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
        equippedAgentIds: [],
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
    const equippedSkills: SkillRecord[] = [];
    for (const skillId of stored.skillIds) {
      const skill = this.skills.get(skillId);
      if (skill !== undefined && skill.ownerId === stored.ownerId) {
        equippedSkills.push(skill);
      }
    }
    equippedSkills.sort((a, b) => a.handle.localeCompare(b.handle));
    const skillIds = equippedSkills.map((skill) => skill.id);
    const skillHandles = equippedSkills.map((skill) => skill.handle);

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
      skillIds,
      skillHandles,
      connectorSlugs,
      createdAt: stored.createdAt,
      updatedAt: stored.updatedAt,
    };
  }

  private hydrateSkill(stored: SkillRecord): SkillRecord {
    const equippedAgentIds = [...this.agents.values()]
      .filter((agent) => agent.ownerId === stored.ownerId && agent.skillIds.has(stored.id))
      .toSorted((a, b) => {
        const diff = a.createdAt.getTime() - b.createdAt.getTime();
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
      })
      .map((agent) => agent.id);
    return {
      ...stored,
      equippedAgentIds,
    };
  }

  private validateOwnerSkillIds(ownerId: OwnerId, skillIds: readonly SkillId[]): Set<SkillId> {
    const validated = new Set<SkillId>();
    for (const skillId of skillIds) {
      const found = this.skills.get(skillId);
      if (found?.ownerId !== ownerId) {
        throw new SkillNotFoundError();
      }
      validated.add(skillId);
    }
    return validated;
  }

  private validateOwnerConnectorIds(
    ownerId: OwnerId,
    connectorIds: readonly ConnectorId[],
  ): Set<ConnectorId> {
    const validated = new Set<ConnectorId>();
    for (const connectorId of connectorIds) {
      const found = this.connectors.get(connectorId);
      if (found?.ownerId !== ownerId) {
        throw new ConnectorNotFoundError();
      }
      validated.add(connectorId);
    }
    return validated;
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
    const skillIds =
      params.skillIds !== undefined
        ? this.validateOwnerSkillIds(params.ownerId, params.skillIds)
        : new Set<SkillId>();
    const connectorIds =
      params.connectorIds !== undefined
        ? this.validateOwnerConnectorIds(params.ownerId, params.connectorIds)
        : new Set<ConnectorId>();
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
      skillIds,
      connectorIds,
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
    const nextSkillIds =
      params.skillIds !== undefined
        ? this.validateOwnerSkillIds(params.ownerId, params.skillIds)
        : existing.skillIds;
    const nextConnectorIds =
      params.connectorIds !== undefined
        ? this.validateOwnerConnectorIds(params.ownerId, params.connectorIds)
        : existing.connectorIds;
    const updated: StoredAgent = {
      ...existing,
      handle: nextHandle,
      name: params.name ?? existing.name,
      role: params.role ?? existing.role,
      instructions: params.instructions ?? existing.instructions,
      avatarKey: params.avatarKey ?? existing.avatarKey,
      deskSlot: params.deskSlot ?? existing.deskSlot,
      skillIds: nextSkillIds,
      connectorIds: nextConnectorIds,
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
      })
      .map((skill) => this.hydrateSkill(skill));
  }

  async getSkillById(params: GetSkillByIdParams): Promise<SkillRecord> {
    const found = this.skills.get(params.skillId);
    if (found?.ownerId !== params.ownerId) {
      throw new SkillNotFoundError();
    }
    return this.hydrateSkill(found);
  }

  async createSkill(params: CreateSkillRecordParams): Promise<SkillRecord> {
    for (const existing of this.skills.values()) {
      if (existing.ownerId === params.ownerId && existing.handle === params.handle) {
        throw new SkillHandleConflictError(params.handle);
      }
    }
    const record: SkillRecord = {
      id: params.id,
      ownerId: params.ownerId,
      handle: params.handle,
      name: params.name,
      description: params.description,
      instructions: params.instructions,
      allowedConnectors: [...params.allowedConnectors],
      allowedTools: [...params.allowedTools],
      isStarter: false,
      equippedAgentIds: [],
      createdAt: params.now,
      updatedAt: params.now,
    };
    this.skills.set(record.id, record);
    return this.hydrateSkill(record);
  }

  async updateSkill(params: UpdateSkillRecordParams): Promise<SkillRecord> {
    const existing = this.skills.get(params.skillId);
    if (existing?.ownerId !== params.ownerId) {
      throw new SkillNotFoundError();
    }
    const nextHandle = params.handle ?? existing.handle;
    if (nextHandle !== existing.handle) {
      for (const other of this.skills.values()) {
        if (
          other.ownerId === params.ownerId &&
          other.id !== existing.id &&
          other.handle === nextHandle
        ) {
          throw new SkillHandleConflictError(nextHandle);
        }
      }
    }
    const updated: SkillRecord = {
      ...existing,
      handle: nextHandle,
      name: params.name ?? existing.name,
      description: params.description ?? existing.description,
      instructions: params.instructions ?? existing.instructions,
      allowedConnectors:
        params.allowedConnectors !== undefined
          ? [...params.allowedConnectors]
          : existing.allowedConnectors,
      allowedTools:
        params.allowedTools !== undefined ? [...params.allowedTools] : existing.allowedTools,
      updatedAt: params.now,
    };
    this.skills.set(updated.id, updated);
    return this.hydrateSkill(updated);
  }

  async deleteSkill(params: DeleteSkillParams): Promise<void> {
    const existing = this.skills.get(params.skillId);
    if (existing?.ownerId !== params.ownerId) {
      throw new SkillNotFoundError();
    }
    this.skills.delete(existing.id);
    for (const agent of this.agents.values()) {
      if (agent.ownerId === params.ownerId) {
        agent.skillIds.delete(existing.id);
      }
    }
  }

  async setAgentSkills(params: SetAgentSkillsParams): Promise<AgentRecord> {
    const existing = this.agents.get(params.agentId);
    if (existing?.ownerId !== params.ownerId) {
      throw new AgentNotFoundError();
    }
    const nextSkillIds = this.validateOwnerSkillIds(params.ownerId, params.skillIds);
    const updated: StoredAgent = {
      ...existing,
      skillIds: nextSkillIds,
      updatedAt: params.now,
    };
    this.agents.set(updated.id, updated);
    return this.hydrateAgent(updated);
  }

  async equipAgentSkill(params: AgentSkillLinkParams): Promise<AgentRecord> {
    const existing = this.agents.get(params.agentId);
    if (existing?.ownerId !== params.ownerId) {
      throw new AgentNotFoundError();
    }
    const skill = this.skills.get(params.skillId);
    if (skill?.ownerId !== params.ownerId) {
      throw new SkillNotFoundError();
    }
    const nextSkillIds = new Set(existing.skillIds);
    nextSkillIds.add(params.skillId);
    const updated: StoredAgent = {
      ...existing,
      skillIds: nextSkillIds,
      updatedAt: params.now,
    };
    this.agents.set(updated.id, updated);
    return this.hydrateAgent(updated);
  }

  async unequipAgentSkill(params: AgentSkillLinkParams): Promise<AgentRecord> {
    const existing = this.agents.get(params.agentId);
    if (existing?.ownerId !== params.ownerId) {
      throw new AgentNotFoundError();
    }
    const skill = this.skills.get(params.skillId);
    if (skill?.ownerId !== params.ownerId) {
      throw new SkillNotFoundError();
    }
    const nextSkillIds = new Set(existing.skillIds);
    nextSkillIds.delete(params.skillId);
    const updated: StoredAgent = {
      ...existing,
      skillIds: nextSkillIds,
      updatedAt: params.now,
    };
    this.agents.set(updated.id, updated);
    return this.hydrateAgent(updated);
  }

  async listConnectors(params: OwnerQueryParams): Promise<ConnectorRecord[]> {
    return [...this.connectors.values()]
      .filter((connector) => connector.ownerId === params.ownerId)
      .toSorted((a, b) => {
        const diff = a.createdAt.getTime() - b.createdAt.getTime();
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
      });
  }

  async getConnectorById(params: GetConnectorByIdParams): Promise<ConnectorRecord> {
    const found = this.connectors.get(params.connectorId);
    if (found?.ownerId !== params.ownerId) {
      throw new ConnectorNotFoundError();
    }
    return found;
  }

  async createConnector(params: CreateConnectorRecordParams): Promise<ConnectorRecord> {
    for (const existing of this.connectors.values()) {
      if (existing.ownerId === params.ownerId && existing.slug === params.slug) {
        throw new ConnectorSlugConflictError(params.slug);
      }
    }
    const record: ConnectorRecord = {
      id: params.id,
      ownerId: params.ownerId,
      slug: params.slug,
      name: params.name,
      kind: params.kind,
      description: params.description,
      configJson: { ...params.configJson },
      encryptedHeaders: params.encryptedHeaders,
      approvalPolicy: params.approvalPolicy,
      enabled: params.enabled,
      isBuiltin: false,
      createdAt: params.now,
      updatedAt: params.now,
    };
    this.connectors.set(record.id, record);
    return record;
  }

  async updateConnector(params: UpdateConnectorRecordParams): Promise<ConnectorRecord> {
    const existing = this.connectors.get(params.connectorId);
    if (existing?.ownerId !== params.ownerId) {
      throw new ConnectorNotFoundError();
    }
    const updated: ConnectorRecord = {
      ...existing,
      name: params.name ?? existing.name,
      description: params.description ?? existing.description,
      configJson: params.configJson !== undefined ? { ...params.configJson } : existing.configJson,
      encryptedHeaders:
        params.encryptedHeaders !== undefined ? params.encryptedHeaders : existing.encryptedHeaders,
      approvalPolicy: params.approvalPolicy ?? existing.approvalPolicy,
      enabled: params.enabled ?? existing.enabled,
      updatedAt: params.now,
    };
    this.connectors.set(updated.id, updated);
    return updated;
  }

  async deleteConnector(params: DeleteConnectorParams): Promise<void> {
    const existing = this.connectors.get(params.connectorId);
    if (existing?.ownerId !== params.ownerId) {
      throw new ConnectorNotFoundError();
    }
    if (existing.isBuiltin) {
      throw new BuiltinConnectorProtectedError();
    }
    this.connectors.delete(existing.id);
    for (const agent of this.agents.values()) {
      agent.connectorIds.delete(existing.id);
    }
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

  async listThreads(params: OwnerQueryParams): Promise<AgentThreadRecord[]> {
    return [...this.threads.values()]
      .filter((thread) => thread.ownerId === params.ownerId)
      .toSorted((a, b) => {
        const diff = b.updatedAt.getTime() - a.updatedAt.getTime();
        return diff !== 0 ? diff : b.id.localeCompare(a.id);
      });
  }

  async createThread(params: CreateAgentThreadRecordParams): Promise<AgentThreadRecord> {
    const record: AgentThreadRecord = {
      id: params.id,
      ownerId: params.ownerId,
      title: params.title,
      createdAt: params.now,
      updatedAt: params.now,
    };
    this.threads.set(record.id, record);
    return record;
  }

  async getThreadById(params: GetAgentThreadParams): Promise<AgentThreadRecord> {
    const found = this.threads.get(params.threadId);
    if (found?.ownerId !== params.ownerId) {
      throw new AgentThreadNotFoundError();
    }
    return found;
  }

  async updateThread(params: UpdateAgentThreadRecordParams): Promise<AgentThreadRecord> {
    const existing = this.threads.get(params.threadId);
    if (existing?.ownerId !== params.ownerId) {
      throw new AgentThreadNotFoundError();
    }
    const updated: AgentThreadRecord = {
      ...existing,
      title: params.title ?? existing.title,
      updatedAt: params.now,
    };
    this.threads.set(updated.id, updated);
    return updated;
  }

  async deleteThread(params: DeleteAgentThreadParams): Promise<void> {
    const existing = this.threads.get(params.threadId);
    if (existing?.ownerId !== params.ownerId) {
      throw new AgentThreadNotFoundError();
    }
    this.threads.delete(existing.id);

    const runIds = new Set<AgentRunId>();
    for (const [id, run] of this.runs.entries()) {
      if (run.threadId === existing.id) {
        runIds.add(id);
        this.runs.delete(id);
      }
    }
    for (const [id, message] of this.messages.entries()) {
      if (message.threadId === existing.id) {
        this.messages.delete(id);
      }
    }
    for (const [id, step] of this.steps.entries()) {
      if (runIds.has(step.runId)) {
        this.steps.delete(id);
      }
    }
    for (const [id, span] of this.subAgentSpans.entries()) {
      if (runIds.has(span.runId)) {
        this.subAgentSpans.delete(id);
      }
    }
    for (const [id, approval] of this.toolApprovals.entries()) {
      if (runIds.has(approval.runId)) {
        this.toolApprovals.delete(id);
      }
    }
  }

  async createRun(params: CreateAgentRunRecordParams): Promise<AgentRunRecord> {
    const thread = this.threads.get(params.threadId);
    if (thread?.ownerId !== params.ownerId) {
      throw new AgentThreadNotFoundError();
    }
    const record: AgentRunRecord = {
      id: params.id,
      threadId: params.threadId,
      ownerId: params.ownerId,
      rootAgentId: params.rootAgentId,
      status: params.status,
      activeSkillHandles: [...params.activeSkillHandles],
      maxHops: params.maxHops,
      maxSteps: params.maxSteps,
      hopCount: 0,
      stepCount: 0,
      errorMessage: '',
      startedAt: null,
      completedAt: null,
      createdAt: params.now,
      updatedAt: params.now,
    };
    this.runs.set(record.id, record);
    return record;
  }

  async getRunById(params: GetAgentRunParams): Promise<AgentRunRecord> {
    const found = this.runs.get(params.runId);
    if (found?.ownerId !== params.ownerId) {
      throw new AgentRunNotFoundError();
    }
    return found;
  }

  async listRunsByThread(params: ListThreadRunsParams): Promise<AgentRunRecord[]> {
    return [...this.runs.values()]
      .filter((run) => run.ownerId === params.ownerId && run.threadId === params.threadId)
      .toSorted((a, b) => {
        const diff = b.createdAt.getTime() - a.createdAt.getTime();
        return diff !== 0 ? diff : b.id.localeCompare(a.id);
      });
  }

  async updateRun(params: UpdateAgentRunRecordParams): Promise<AgentRunRecord> {
    const existing = this.runs.get(params.runId);
    if (existing?.ownerId !== params.ownerId) {
      throw new AgentRunNotFoundError();
    }
    const updated: AgentRunRecord = {
      ...existing,
      status: params.status ?? existing.status,
      hopCount: params.hopCount ?? existing.hopCount,
      stepCount: params.stepCount ?? existing.stepCount,
      errorMessage: params.errorMessage ?? existing.errorMessage,
      startedAt: params.startedAt !== undefined ? params.startedAt : existing.startedAt,
      completedAt: params.completedAt !== undefined ? params.completedAt : existing.completedAt,
      updatedAt: params.now,
    };
    this.runs.set(updated.id, updated);
    return updated;
  }

  async createMessage(params: CreateAgentMessageRecordParams): Promise<AgentMessageRecord> {
    const thread = this.threads.get(params.threadId);
    if (thread?.ownerId !== params.ownerId) {
      throw new AgentThreadNotFoundError();
    }
    const record: AgentMessageRecord = {
      id: params.id,
      threadId: params.threadId,
      runId: params.runId,
      ownerId: params.ownerId,
      role: params.role,
      agentId: params.agentId,
      targetAgentId: params.targetAgentId,
      agentHandle: params.agentHandle,
      targetAgentHandle: params.targetAgentHandle,
      content: params.content,
      metadataJson: { ...params.metadataJson },
      createdAt: params.now,
    };
    this.messages.set(record.id, record);
    return record;
  }

  async listMessagesByThread(params: ListThreadMessagesParams): Promise<AgentMessageRecord[]> {
    return [...this.messages.values()]
      .filter((msg) => msg.ownerId === params.ownerId && msg.threadId === params.threadId)
      .toSorted((a, b) => {
        const diff = a.createdAt.getTime() - b.createdAt.getTime();
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
      });
  }

  async listMessagesByRun(params: ListRunChildrenParams): Promise<AgentMessageRecord[]> {
    return [...this.messages.values()]
      .filter((msg) => msg.ownerId === params.ownerId && msg.runId === params.runId)
      .toSorted((a, b) => {
        const diff = a.createdAt.getTime() - b.createdAt.getTime();
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
      });
  }

  async createRunStep(params: CreateAgentRunStepRecordParams): Promise<AgentRunStepRecord> {
    const run = this.runs.get(params.runId);
    if (run?.ownerId !== params.ownerId) {
      throw new AgentRunNotFoundError();
    }
    const record: AgentRunStepRecord = {
      id: params.id,
      runId: params.runId,
      ownerId: params.ownerId,
      sequence: params.sequence,
      stepType: params.stepType,
      agentId: params.agentId,
      targetAgentId: params.targetAgentId,
      agentHandle: params.agentHandle,
      targetAgentHandle: params.targetAgentHandle,
      connectorId: params.connectorId,
      toolName: params.toolName,
      inputJson: { ...params.inputJson },
      outputJson: { ...params.outputJson },
      latencyMs: params.latencyMs,
      tokenCount: params.tokenCount,
      status: params.status,
      createdAt: params.now,
    };
    this.steps.set(record.id, record);
    return record;
  }

  async listRunStepsByRun(params: ListRunChildrenParams): Promise<AgentRunStepRecord[]> {
    return [...this.steps.values()]
      .filter((step) => step.ownerId === params.ownerId && step.runId === params.runId)
      .toSorted((a, b) => {
        const diff = a.sequence - b.sequence;
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
      });
  }

  async createSubAgentSpan(params: CreateSubAgentSpanRecordParams): Promise<SubAgentSpanRecord> {
    const run = this.runs.get(params.runId);
    if (run?.ownerId !== params.ownerId) {
      throw new AgentRunNotFoundError();
    }
    const record: SubAgentSpanRecord = {
      id: params.id,
      runId: params.runId,
      ownerId: params.ownerId,
      parentAgentId: params.parentAgentId,
      parentAgentHandle: params.parentAgentHandle,
      label: params.label,
      task: params.task,
      status: params.status,
      resultText: '',
      metadataJson: { ...params.metadataJson },
      startedAt: null,
      completedAt: null,
      createdAt: params.now,
    };
    this.subAgentSpans.set(record.id, record);
    return record;
  }

  async updateSubAgentSpan(params: UpdateSubAgentSpanRecordParams): Promise<SubAgentSpanRecord> {
    const existing = this.subAgentSpans.get(params.spanId);
    if (existing?.ownerId !== params.ownerId) {
      throw new AgentRunNotFoundError();
    }
    const updated: SubAgentSpanRecord = {
      ...existing,
      status: params.status ?? existing.status,
      resultText: params.resultText ?? existing.resultText,
      metadataJson:
        params.metadataJson !== undefined ? { ...params.metadataJson } : existing.metadataJson,
      startedAt: params.startedAt !== undefined ? params.startedAt : existing.startedAt,
      completedAt: params.completedAt !== undefined ? params.completedAt : existing.completedAt,
    };
    this.subAgentSpans.set(updated.id, updated);
    return updated;
  }

  async listSubAgentSpansByRun(params: ListRunChildrenParams): Promise<SubAgentSpanRecord[]> {
    return [...this.subAgentSpans.values()]
      .filter((span) => span.ownerId === params.ownerId && span.runId === params.runId)
      .toSorted((a, b) => {
        const diff = a.createdAt.getTime() - b.createdAt.getTime();
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
      });
  }

  async createToolApproval(params: CreateToolApprovalRecordParams): Promise<ToolApprovalRecord> {
    const run = this.runs.get(params.runId);
    if (run?.ownerId !== params.ownerId) {
      throw new AgentRunNotFoundError();
    }
    const record: ToolApprovalRecord = {
      id: params.id,
      runId: params.runId,
      ownerId: params.ownerId,
      agentId: params.agentId,
      agentHandle: params.agentHandle,
      connectorId: params.connectorId,
      connectorSlug: params.connectorSlug,
      connectorName: params.connectorName,
      toolName: params.toolName,
      argumentsJson: { ...params.argumentsJson },
      status: 'pending',
      decisionNote: '',
      resultJson: {},
      decidedAt: null,
      createdAt: params.now,
    };
    this.toolApprovals.set(record.id, record);
    return record;
  }

  async getToolApprovalById(params: GetToolApprovalByIdParams): Promise<ToolApprovalRecord> {
    const found = this.toolApprovals.get(params.approvalId);
    if (found?.ownerId !== params.ownerId) {
      throw new ToolApprovalNotFoundError();
    }
    return found;
  }

  async claimPendingToolApproval(
    params: ClaimPendingToolApprovalParams,
  ): Promise<ToolApprovalRecord> {
    const existing = this.toolApprovals.get(params.approvalId);
    if (existing?.ownerId !== params.ownerId) {
      throw new ToolApprovalNotFoundError();
    }
    if (existing.status !== 'pending') {
      throw new ToolApprovalAlreadyDecidedError(existing.status);
    }
    const run = this.runs.get(existing.runId);
    if (run?.ownerId !== params.ownerId) {
      throw new AgentRunNotFoundError();
    }
    if (run.status !== 'awaiting_approval') {
      throw new ToolApprovalAlreadyDecidedError(`run is ${run.status}`);
    }
    const updated: ToolApprovalRecord = {
      ...existing,
      status: params.status,
      decisionNote: params.decisionNote,
      resultJson: { ...params.resultJson },
      decidedAt: params.decidedAt,
    };
    this.toolApprovals.set(updated.id, updated);
    return updated;
  }

  async updateToolApproval(params: UpdateToolApprovalRecordParams): Promise<ToolApprovalRecord> {
    const existing = this.toolApprovals.get(params.approvalId);
    if (existing?.ownerId !== params.ownerId) {
      throw new ToolApprovalNotFoundError();
    }
    const updated: ToolApprovalRecord = {
      ...existing,
      status: params.status,
      decisionNote: params.decisionNote,
      resultJson: { ...params.resultJson },
      decidedAt: params.decidedAt,
    };
    this.toolApprovals.set(updated.id, updated);
    return updated;
  }

  async rejectPendingToolApprovalsByRun(
    params: RejectPendingToolApprovalsByRunParams,
  ): Promise<ToolApprovalRecord[]> {
    const rejected: ToolApprovalRecord[] = [];
    for (const [id, existing] of this.toolApprovals.entries()) {
      if (
        existing.ownerId === params.ownerId &&
        existing.runId === params.runId &&
        existing.status === 'pending'
      ) {
        const updated: ToolApprovalRecord = {
          ...existing,
          status: 'rejected',
          decisionNote: params.decisionNote,
          resultJson: { ...params.resultJson },
          decidedAt: params.decidedAt,
        };
        this.toolApprovals.set(id, updated);
        rejected.push(updated);
      }
    }
    return rejected;
  }

  async listToolApprovalsByRun(params: ListRunChildrenParams): Promise<ToolApprovalRecord[]> {
    return [...this.toolApprovals.values()]
      .filter((approval) => approval.ownerId === params.ownerId && approval.runId === params.runId)
      .toSorted((a, b) => {
        const diff = a.createdAt.getTime() - b.createdAt.getTime();
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
      });
  }

  async listToolApprovalsByOwner(
    params: ListToolApprovalsByOwnerParams,
  ): Promise<ToolApprovalRecord[]> {
    return [...this.toolApprovals.values()]
      .filter((approval) => {
        if (approval.ownerId !== params.ownerId) {
          return false;
        }
        if (params.runId !== undefined && approval.runId !== params.runId) {
          return false;
        }
        if (params.status !== undefined && approval.status !== params.status) {
          return false;
        }
        return true;
      })
      .toSorted((a, b) => {
        const diff = b.createdAt.getTime() - a.createdAt.getTime();
        return diff !== 0 ? diff : b.id.localeCompare(a.id);
      });
  }
}
