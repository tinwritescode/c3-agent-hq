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
  EmptySkillUpdateError,
  InvalidAgentFieldError,
  InvalidLlmSettingsError,
  InvalidSkillDocumentError,
  isAgentAvatarKey,
  isLlmProvider,
  type LlmProvider,
  MAX_LLM_API_KEY_RUNES,
  normalizeAgentHandle,
  type OwnerLlmSettingsRecord,
  type OwnerLlmSettingsSummary,
  parseAgentId,
  parseConnectorId,
  parseSkillId,
  type SkillHandle,
  type SkillId,
  type SkillRecord,
  StarterSkillProtectedError,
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
import {
  buildSkillDocumentFromFields,
  extractSkillMarkdownBody,
  normalizeSkillHandle,
  parseSkillMarkdown,
  validateAllowedConnectors,
  validateAllowedTools,
  validateSkillDescription,
  validateSkillInstructions,
  validateSkillName,
} from './skill-document';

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
  readonly skillIds?: readonly string[] | undefined;
  readonly connectorIds?: readonly string[] | undefined;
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
  readonly skillIds?: readonly string[] | undefined;
  readonly connectorIds?: readonly string[] | undefined;
}

export interface DeleteAgentCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

export interface GetSkillCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly skillId: SkillId;
}

export interface CreateSkillCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly skillMd?: string | undefined;
  readonly handle?: string | undefined;
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly instructions?: string | undefined;
  readonly allowedConnectors?: readonly string[] | undefined;
  readonly allowedTools?: readonly string[] | undefined;
}

export interface UpdateSkillCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly skillId: SkillId;
  readonly skillMd?: string | undefined;
  readonly handle?: string | undefined;
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly instructions?: string | undefined;
  readonly allowedConnectors?: readonly string[] | undefined;
  readonly allowedTools?: readonly string[] | undefined;
}

export interface DeleteSkillCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly skillId: SkillId;
}

export interface ResetStarterSkillCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly skillId: SkillId;
}

export interface SetAgentSkillsCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly skillIds: readonly string[];
}

export interface ToggleAgentSkillCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly skillId: SkillId;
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

    const parsedSkillIds =
      cmd.skillIds !== undefined ? cmd.skillIds.map((raw) => parseSkillId(raw)) : undefined;
    const parsedConnectorIds =
      cmd.connectorIds !== undefined
        ? cmd.connectorIds.map((raw) => parseConnectorId(raw))
        : undefined;

    const created = await this.repo.createAgent({
      ownerId: cmd.ownerId,
      id: parseAgentId(randomUUID()),
      handle,
      name,
      role,
      instructions,
      avatarKey,
      deskSlot,
      skillIds: parsedSkillIds,
      connectorIds: parsedConnectorIds,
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
      cmd.deskSlot !== undefined ||
      cmd.skillIds !== undefined ||
      cmd.connectorIds !== undefined;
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
    const parsedSkillIds =
      cmd.skillIds !== undefined ? cmd.skillIds.map((raw) => parseSkillId(raw)) : undefined;
    const parsedConnectorIds =
      cmd.connectorIds !== undefined
        ? cmd.connectorIds.map((raw) => parseConnectorId(raw))
        : undefined;

    const updated = await this.repo.updateAgent({
      ownerId: cmd.ownerId,
      agentId: cmd.agentId,
      handle,
      name,
      role,
      instructions,
      avatarKey,
      deskSlot,
      skillIds: parsedSkillIds,
      connectorIds: parsedConnectorIds,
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

  async setAgentSkills(cmd: SetAgentSkillsCommand): Promise<AgentRecord> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const parsedSkillIds = cmd.skillIds.map((raw) => parseSkillId(raw));
    const updated = await this.repo.setAgentSkills({
      ownerId: cmd.ownerId,
      agentId: cmd.agentId,
      skillIds: parsedSkillIds,
      now: this.now(),
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    this.log.info(
      { ownerId: cmd.ownerId, agentId: updated.id, skillCount: updated.skillIds.length },
      'agent skills updated',
    );
    return updated;
  }

  async equipAgentSkill(cmd: ToggleAgentSkillCommand): Promise<AgentRecord> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const updated = await this.repo.equipAgentSkill({
      ownerId: cmd.ownerId,
      agentId: cmd.agentId,
      skillId: cmd.skillId,
      now: this.now(),
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    this.log.info(
      { ownerId: cmd.ownerId, agentId: updated.id, skillId: cmd.skillId },
      'skill equipped onto agent',
    );
    return updated;
  }

  async unequipAgentSkill(cmd: ToggleAgentSkillCommand): Promise<AgentRecord> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const updated = await this.repo.unequipAgentSkill({
      ownerId: cmd.ownerId,
      agentId: cmd.agentId,
      skillId: cmd.skillId,
      now: this.now(),
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    this.log.info(
      { ownerId: cmd.ownerId, agentId: updated.id, skillId: cmd.skillId },
      'skill unequipped from agent',
    );
    return updated;
  }

  async listSkills(params: { ownerId: OwnerId } & AgentHqCancellation): Promise<SkillRecord[]> {
    await this.ensureSeeded(params.ownerId, params);
    return this.repo.listSkills(params);
  }

  async getSkill(cmd: GetSkillCommand): Promise<SkillRecord> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    return this.repo.getSkillById(cmd);
  }

  async createSkill(cmd: CreateSkillCommand): Promise<SkillRecord> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const hasSkillMd = cmd.skillMd !== undefined;
    const hasStructured =
      cmd.handle !== undefined ||
      cmd.name !== undefined ||
      cmd.description !== undefined ||
      cmd.instructions !== undefined ||
      cmd.allowedConnectors !== undefined ||
      cmd.allowedTools !== undefined;

    if (!hasSkillMd && !hasStructured) {
      throw new InvalidSkillDocumentError(
        'either skill_md or structured skill fields (handle, name, description, instructions) must be provided',
      );
    }
    if (hasSkillMd && hasStructured) {
      throw new InvalidSkillDocumentError(
        'provide either skill_md or structured skill fields, not both at once',
      );
    }

    const parsed =
      cmd.skillMd !== undefined
        ? parseSkillMarkdown(cmd.skillMd)
        : buildSkillDocumentFromFields({
            handle: cmd.handle ?? '',
            name: cmd.name ?? '',
            description: cmd.description ?? '',
            instructions: cmd.instructions ?? '',
            allowedConnectors: cmd.allowedConnectors,
            allowedTools: cmd.allowedTools,
          });

    const created = await this.repo.createSkill({
      ownerId: cmd.ownerId,
      id: parseSkillId(randomUUID()),
      handle: parsed.handle,
      name: parsed.name,
      description: parsed.description,
      instructions: parsed.instructions,
      allowedConnectors: parsed.allowedConnectors,
      allowedTools: parsed.allowedTools,
      now: this.now(),
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    this.log.info(
      { ownerId: cmd.ownerId, skillId: created.id, handle: created.handle },
      'skill created',
    );
    return created;
  }

  async updateSkill(cmd: UpdateSkillCommand): Promise<SkillRecord> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const hasSkillMd = cmd.skillMd !== undefined;
    const hasStructured =
      cmd.handle !== undefined ||
      cmd.name !== undefined ||
      cmd.description !== undefined ||
      cmd.instructions !== undefined ||
      cmd.allowedConnectors !== undefined ||
      cmd.allowedTools !== undefined;

    if (!hasSkillMd && !hasStructured) {
      throw new EmptySkillUpdateError();
    }
    if (hasSkillMd && hasStructured) {
      throw new InvalidSkillDocumentError(
        'provide either skill_md or structured skill fields, not both at once',
      );
    }

    const existing = await this.repo.getSkillById({
      ownerId: cmd.ownerId,
      skillId: cmd.skillId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    if (cmd.skillMd !== undefined) {
      const parsed = parseSkillMarkdown(cmd.skillMd);
      if (existing.isStarter && parsed.handle !== existing.handle) {
        throw new InvalidSkillDocumentError(
          `starter skill handle "/${existing.handle}" cannot be renamed`,
        );
      }
      const updated = await this.repo.updateSkill({
        ownerId: cmd.ownerId,
        skillId: cmd.skillId,
        handle: parsed.handle,
        name: parsed.name,
        description: parsed.description,
        instructions: parsed.instructions,
        allowedConnectors: parsed.allowedConnectors,
        allowedTools: parsed.allowedTools,
        now: this.now(),
        signal: cmd.signal,
        timeoutMs: cmd.timeoutMs,
      });
      this.log.info({ ownerId: cmd.ownerId, skillId: updated.id }, 'skill updated from SKILL.md');
      return updated;
    }

    let handle: SkillHandle | undefined;
    if (cmd.handle !== undefined) {
      handle = normalizeSkillHandle(cmd.handle);
      if (existing.isStarter && handle !== existing.handle) {
        throw new InvalidSkillDocumentError(
          `starter skill handle "/${existing.handle}" cannot be renamed`,
        );
      }
    }
    const name = cmd.name !== undefined ? validateSkillName(cmd.name) : undefined;
    const description =
      cmd.description !== undefined ? validateSkillDescription(cmd.description) : undefined;
    const instructions =
      cmd.instructions !== undefined
        ? validateSkillInstructions(extractSkillMarkdownBody(cmd.instructions))
        : undefined;
    const allowedConnectors =
      cmd.allowedConnectors !== undefined
        ? validateAllowedConnectors(cmd.allowedConnectors)
        : undefined;
    const allowedTools =
      cmd.allowedTools !== undefined ? validateAllowedTools(cmd.allowedTools) : undefined;

    const updated = await this.repo.updateSkill({
      ownerId: cmd.ownerId,
      skillId: cmd.skillId,
      handle,
      name,
      description,
      instructions,
      allowedConnectors,
      allowedTools,
      now: this.now(),
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    this.log.info({ ownerId: cmd.ownerId, skillId: updated.id }, 'skill updated');
    return updated;
  }

  async deleteSkill(cmd: DeleteSkillCommand): Promise<void> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const existing = await this.repo.getSkillById({
      ownerId: cmd.ownerId,
      skillId: cmd.skillId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    if (existing.isStarter) {
      throw new StarterSkillProtectedError(existing.handle);
    }
    await this.repo.deleteSkill(cmd);
    this.log.info({ ownerId: cmd.ownerId, skillId: cmd.skillId }, 'skill deleted');
  }

  async resetStarterSkill(cmd: ResetStarterSkillCommand): Promise<SkillRecord> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const existing = await this.repo.getSkillById({
      ownerId: cmd.ownerId,
      skillId: cmd.skillId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    if (!existing.isStarter) {
      throw new InvalidSkillDocumentError('only curated starter skills can be reset to defaults');
    }
    const blueprint = SEED_SKILLS.find((bp) => bp.handle === existing.handle);
    if (blueprint === undefined) {
      throw new InvalidSkillDocumentError(
        `no default blueprint found for starter skill "/${existing.handle}"`,
      );
    }
    const restored = await this.repo.updateSkill({
      ownerId: cmd.ownerId,
      skillId: existing.id,
      handle: blueprint.handle,
      name: blueprint.name,
      description: blueprint.description,
      instructions: blueprint.instructions,
      allowedConnectors: [...blueprint.allowedConnectors],
      allowedTools: [...blueprint.allowedTools],
      now: this.now(),
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    this.log.info(
      { ownerId: cmd.ownerId, skillId: restored.id, handle: restored.handle },
      'starter skill reset to default',
    );
    return restored;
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
