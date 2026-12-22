import { randomUUID } from 'node:crypto';

import type { AppLogger } from '../../../platform/logger/logger';
import { countCodePoints, type OwnerId } from '../../note/domain/note.model';

import {
  type AgentAvatarKey,
  type AgentHqCancellation,
  type AgentId,
  type AgentRecord,
  type ConnectorSummary,
  EmptyAgentUpdateError,
  InvalidAgentFieldError,
  InvalidLlmSettingsError,
  isAgentAvatarKey,
  isLlmProvider,
  type LlmProvider,
  MAX_LLM_API_KEY_RUNES,
  normalizeAgentHandle,
  type OwnerLlmSettingsRecord,
  type OwnerLlmSettingsSummary,
  parseAgentId,
  type SkillRecord,
  validateAgentInstructions,
  validateAgentName,
  validateAgentRole,
  validateDeskSlot,
  validateLlmBaseUrl,
  validateLlmModel,
} from './agent-hq.model';
import type { AgentHqRepository } from './agent-hq.repository';
import { SEED_AGENTS, SEED_CONNECTORS, SEED_SKILLS } from './agent-hq.seed';
import { maskSecret, type SecretVault } from './secret-vault';

export interface DefaultLlmConfig {
  readonly provider: LlmProvider;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
}

export interface AgentHqServiceDeps {
  readonly repo: AgentHqRepository;
  readonly vault: SecretVault;
  readonly defaultLlm: DefaultLlmConfig;
  readonly log: AppLogger;
  readonly now?: () => Date;
}

export interface CreateAgentCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly handle: string;
  readonly name: string;
  readonly role: string;
  readonly instructions?: string | undefined;
  readonly avatarKey?: string | undefined;
  readonly deskSlot?: number | undefined;
}

export interface UpdateAgentCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly handle?: string | undefined;
  readonly name?: string | undefined;
  readonly role?: string | undefined;
  readonly instructions?: string | undefined;
  readonly avatarKey?: string | undefined;
  readonly deskSlot?: number | undefined;
}

export interface DeleteAgentCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

export interface UpdateOwnerLlmSettingsCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly provider: string;
  readonly baseUrl?: string | undefined;
  readonly model: string;
  readonly apiKey?: string | undefined;
  readonly clearApiKey?: boolean | undefined;
}

/**
 * Extracts only header names from an encrypted JSON header map.
 * Never returns header values to callers or logs.
 */
function extractHeaderKeys(
  encryptedHeaders: string | null,
  ownerId: OwnerId,
  vault: SecretVault,
  log: AppLogger,
): string[] {
  if (encryptedHeaders === null || encryptedHeaders === '') {
    return [];
  }
  try {
    const raw = vault.decrypt(encryptedHeaders, ownerId);
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return [];
    }
    return Object.keys(parsed).toSorted();
  } catch (err) {
    log.warn({ err, ownerId }, 'failed to inspect encrypted connector header keys');
    return [];
  }
}

export class AgentHqService {
  private readonly repo: AgentHqRepository;
  private readonly vault: SecretVault;
  private readonly defaultLlm: DefaultLlmConfig;
  private readonly log: AppLogger;
  private readonly now: () => Date;

  constructor(deps: AgentHqServiceDeps) {
    this.repo = deps.repo;
    this.vault = deps.vault;
    this.defaultLlm = deps.defaultLlm;
    this.log = deps.log;
    this.now = deps.now ?? (() => new Date());
  }

  private async ensureSeeded(ownerId: OwnerId, cancellation?: AgentHqCancellation): Promise<void> {
    await this.repo.ensureOwnerSeeded({
      ownerId,
      agents: SEED_AGENTS,
      skills: SEED_SKILLS,
      connectors: SEED_CONNECTORS,
      signal: cancellation?.signal,
      timeoutMs: cancellation?.timeoutMs,
    });
  }

  async listAgents(params: { ownerId: OwnerId } & AgentHqCancellation): Promise<AgentRecord[]> {
    await this.ensureSeeded(params.ownerId, params);
    return this.repo.listAgents(params);
  }

  async createAgent(cmd: CreateAgentCommand): Promise<AgentRecord> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const handle = normalizeAgentHandle(cmd.handle);
    const name = validateAgentName(cmd.name);
    const role = validateAgentRole(cmd.role);
    const instructions = validateAgentInstructions(cmd.instructions ?? '');
    const avatarRaw = cmd.avatarKey ?? 'operator';
    if (!isAgentAvatarKey(avatarRaw)) {
      throw new InvalidAgentFieldError(`unsupported avatar key "${avatarRaw}"`);
    }
    const avatarKey: AgentAvatarKey = avatarRaw;

    let deskSlot: number;
    if (cmd.deskSlot !== undefined) {
      deskSlot = validateDeskSlot(cmd.deskSlot);
    } else {
      const existing = await this.repo.listAgents({
        ownerId: cmd.ownerId,
        signal: cmd.signal,
        timeoutMs: cmd.timeoutMs,
      });
      const usedSlots = new Set(existing.map((agent) => agent.deskSlot));
      let nextSlot = 0;
      while (usedSlots.has(nextSlot) && nextSlot < 32) {
        nextSlot += 1;
      }
      deskSlot = nextSlot;
    }

    const created = await this.repo.createAgent({
      ownerId: cmd.ownerId,
      id: parseAgentId(randomUUID()),
      handle,
      name,
      role,
      instructions,
      avatarKey,
      deskSlot,
      now: this.now(),
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    this.log.info({ ownerId: cmd.ownerId, agentId: created.id, handle }, 'agent created');
    return created;
  }

  async updateAgent(cmd: UpdateAgentCommand): Promise<AgentRecord> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const hasChanges =
      cmd.handle !== undefined ||
      cmd.name !== undefined ||
      cmd.role !== undefined ||
      cmd.instructions !== undefined ||
      cmd.avatarKey !== undefined ||
      cmd.deskSlot !== undefined;
    if (!hasChanges) {
      throw new EmptyAgentUpdateError();
    }

    const handle = cmd.handle !== undefined ? normalizeAgentHandle(cmd.handle) : undefined;
    const name = cmd.name !== undefined ? validateAgentName(cmd.name) : undefined;
    const role = cmd.role !== undefined ? validateAgentRole(cmd.role) : undefined;
    const instructions =
      cmd.instructions !== undefined ? validateAgentInstructions(cmd.instructions) : undefined;

    let avatarKey: AgentAvatarKey | undefined;
    if (cmd.avatarKey !== undefined) {
      if (!isAgentAvatarKey(cmd.avatarKey)) {
        throw new InvalidAgentFieldError(`unsupported avatar key "${cmd.avatarKey}"`);
      }
      avatarKey = cmd.avatarKey;
    }

    const deskSlot = cmd.deskSlot !== undefined ? validateDeskSlot(cmd.deskSlot) : undefined;

    const updated = await this.repo.updateAgent({
      ownerId: cmd.ownerId,
      agentId: cmd.agentId,
      handle,
      name,
      role,
      instructions,
      avatarKey,
      deskSlot,
      now: this.now(),
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    this.log.info({ ownerId: cmd.ownerId, agentId: updated.id }, 'agent updated');
    return updated;
  }

  async deleteAgent(cmd: DeleteAgentCommand): Promise<void> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    await this.repo.deleteAgent(cmd);
    this.log.info({ ownerId: cmd.ownerId, agentId: cmd.agentId }, 'agent deleted');
  }

  async listSkills(params: { ownerId: OwnerId } & AgentHqCancellation): Promise<SkillRecord[]> {
    await this.ensureSeeded(params.ownerId, params);
    return this.repo.listSkills(params);
  }

  async listConnectors(
    params: { ownerId: OwnerId } & AgentHqCancellation,
  ): Promise<ConnectorSummary[]> {
    await this.ensureSeeded(params.ownerId, params);
    const connectors = await this.repo.listConnectors(params);
    return connectors.map((connector) => ({
      connector,
      headerKeys: extractHeaderKeys(
        connector.encryptedHeaders,
        params.ownerId,
        this.vault,
        this.log,
      ),
    }));
  }

  async getOwnerLlmSettings(
    params: { ownerId: OwnerId } & AgentHqCancellation,
  ): Promise<OwnerLlmSettingsSummary> {
    await this.ensureSeeded(params.ownerId, params);
    const stored = await this.repo.getOwnerLlmSettings(params);
    if (stored === null) {
      const hasDefaultKey = this.defaultLlm.apiKey !== '';
      return {
        ownerId: params.ownerId,
        provider: this.defaultLlm.provider,
        baseUrl: this.defaultLlm.baseUrl,
        model: this.defaultLlm.model,
        hasApiKey: hasDefaultKey,
        maskedApiKey: hasDefaultKey ? maskSecret(this.defaultLlm.apiKey) : null,
        updatedAt: this.now(),
      };
    }
    return this.summarizeLlmSettings(stored);
  }

  async updateOwnerLlmSettings(
    cmd: UpdateOwnerLlmSettingsCommand,
  ): Promise<OwnerLlmSettingsSummary> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const providerRaw = cmd.provider.trim().toLowerCase();
    if (!isLlmProvider(providerRaw)) {
      throw new InvalidLlmSettingsError(`unsupported LLM provider "${cmd.provider}"`);
    }
    const baseUrl = validateLlmBaseUrl(cmd.baseUrl ?? '');
    const model = validateLlmModel(cmd.model);

    const existing = await this.repo.getOwnerLlmSettings({
      ownerId: cmd.ownerId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    let encryptedApiKey = existing?.encryptedApiKey ?? null;
    if (cmd.clearApiKey === true) {
      encryptedApiKey = null;
    } else if (cmd.apiKey !== undefined) {
      const trimmedKey = cmd.apiKey.trim();
      if (trimmedKey === '') {
        encryptedApiKey = null;
      } else {
        if (countCodePoints(trimmedKey) > MAX_LLM_API_KEY_RUNES) {
          throw new InvalidLlmSettingsError(
            `API key must be at most ${MAX_LLM_API_KEY_RUNES} characters`,
          );
        }
        encryptedApiKey = this.vault.encrypt(trimmedKey, cmd.ownerId);
      }
    }

    const saved = await this.repo.upsertOwnerLlmSettings({
      ownerId: cmd.ownerId,
      provider: providerRaw,
      baseUrl,
      model,
      encryptedApiKey,
      now: this.now(),
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    this.log.info(
      {
        ownerId: cmd.ownerId,
        provider: saved.provider,
        model: saved.model,
        hasApiKey: saved.encryptedApiKey !== null,
      },
      'owner llm settings updated',
    );
    return this.summarizeLlmSettings(saved);
  }

  private summarizeLlmSettings(record: OwnerLlmSettingsRecord): OwnerLlmSettingsSummary {
    let maskedApiKey: string | null = null;
    let hasApiKey = false;
    if (record.encryptedApiKey !== null && record.encryptedApiKey !== '') {
      try {
        const decrypted = this.vault.decrypt(record.encryptedApiKey, record.ownerId);
        hasApiKey = decrypted.length > 0;
        maskedApiKey = hasApiKey ? maskSecret(decrypted) : null;
      } catch (err) {
        this.log.warn({ err, ownerId: record.ownerId }, 'failed to decrypt owner llm api key');
      }
    }
    return {
      ownerId: record.ownerId,
      provider: record.provider,
      baseUrl: record.baseUrl,
      model: record.model,
      hasApiKey,
      maskedApiKey,
      updatedAt: record.updatedAt,
      updatedAtIso: record.updatedAtIso,
    };
  }
}
