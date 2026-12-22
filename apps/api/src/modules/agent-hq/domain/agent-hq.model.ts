import { formatRfc3339Utc } from '../../../platform/pagination/pagination';
import {
  countCodePoints,
  isUuid,
  type OperationCancellation,
  type OwnerId,
} from '../../note/domain/note.model';

import { SsrfBlockedError, type SsrfGuardOptions, validateStaticConnectorUrl } from './ssrf-guard';

export const MIN_AGENT_HANDLE_LENGTH = 2;
export const MAX_AGENT_HANDLE_LENGTH = 32;
export const MAX_AGENT_NAME_RUNES = 80;
export const MAX_AGENT_ROLE_RUNES = 120;
export const MAX_AGENT_INSTRUCTIONS_RUNES = 8000;
export const MAX_DESK_SLOT = 32;
export const MAX_LLM_MODEL_RUNES = 120;
export const MAX_LLM_BASE_URL_RUNES = 500;
export const MAX_LLM_API_KEY_RUNES = 512;
export const MAX_CONNECTOR_NAME_RUNES = 80;
export const MAX_CONNECTOR_DESCRIPTION_RUNES = 500;
export const MAX_CONNECTOR_URL_RUNES = 1000;
export const MAX_CONNECTOR_HEADERS = 16;
export const MAX_CONNECTOR_HEADER_NAME_RUNES = 100;
export const MAX_CONNECTOR_HEADER_VALUE_RUNES = 2048;

export const AGENT_AVATAR_KEYS = [
  'lead',
  'researcher',
  'builder',
  'reviewer',
  'operator',
  'architect',
] as const;

export type AgentAvatarKey = (typeof AGENT_AVATAR_KEYS)[number];

export const CONNECTOR_KINDS = ['c3_workspace', 'mcp_http', 'http_webhook'] as const;
export type ConnectorKind = (typeof CONNECTOR_KINDS)[number];

export const APPROVAL_POLICIES = ['auto', 'require_approval'] as const;
export type ApprovalPolicy = (typeof APPROVAL_POLICIES)[number];

export const LLM_PROVIDERS = ['mock', 'openai_compatible'] as const;
export type LlmProvider = (typeof LLM_PROVIDERS)[number];

const HANDLE_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;

export type AgentId = string & { readonly __brand: 'AgentId' };
export type SkillId = string & { readonly __brand: 'SkillId' };
export type ConnectorId = string & { readonly __brand: 'ConnectorId' };
export type AgentHandle = string & { readonly __brand: 'AgentHandle' };
export type SkillHandle = string & { readonly __brand: 'SkillHandle' };
export type ConnectorSlug = string & { readonly __brand: 'ConnectorSlug' };

export function isAgentId(value: string): value is AgentId {
  return isUuid(value);
}

export function isSkillId(value: string): value is SkillId {
  return isUuid(value);
}

export function isConnectorId(value: string): value is ConnectorId {
  return isUuid(value);
}

export function isAgentHandle(value: string): value is AgentHandle {
  return HANDLE_PATTERN.test(value);
}

export function isSkillHandle(value: string): value is SkillHandle {
  return HANDLE_PATTERN.test(value);
}

export function isConnectorSlug(value: string): value is ConnectorSlug {
  return HANDLE_PATTERN.test(value);
}

export function isAgentAvatarKey(value: string): value is AgentAvatarKey {
  return AGENT_AVATAR_KEYS.some((key) => key === value);
}

export function isConnectorKind(value: string): value is ConnectorKind {
  return CONNECTOR_KINDS.some((kind) => kind === value);
}

export function isApprovalPolicy(value: string): value is ApprovalPolicy {
  return APPROVAL_POLICIES.some((policy) => policy === value);
}

export function isLlmProvider(value: string): value is LlmProvider {
  return LLM_PROVIDERS.some((provider) => provider === value);
}

export function parseAgentId(raw: string): AgentId {
  const trimmed = raw.trim();
  if (!isAgentId(trimmed)) {
    throw new InvalidAgentFieldError('agent id must be a valid UUID');
  }
  return trimmed;
}

export function parseSkillId(raw: string): SkillId {
  const trimmed = raw.trim();
  if (!isSkillId(trimmed)) {
    throw new InvalidAgentFieldError('skill id must be a valid UUID');
  }
  return trimmed;
}

export function parseConnectorId(raw: string): ConnectorId {
  const trimmed = raw.trim();
  if (!isConnectorId(trimmed)) {
    throw new InvalidAgentFieldError('connector id must be a valid UUID');
  }
  return trimmed;
}

/**
 * Normalizes and validates an Agent `@handle` (strips an optional leading `@` and lowercases).
 */
export function normalizeAgentHandle(raw: string): AgentHandle {
  const cleaned = raw.trim().replace(/^@+/, '').toLowerCase();
  if (!isAgentHandle(cleaned)) {
    throw new InvalidAgentHandleError();
  }
  return cleaned;
}

export function normalizeConnectorSlug(raw: string): ConnectorSlug {
  const cleaned = raw.trim().toLowerCase();
  if (!isConnectorSlug(cleaned)) {
    throw new InvalidConnectorError(
      `connector slug must be ${MIN_AGENT_HANDLE_LENGTH}–${MAX_AGENT_HANDLE_LENGTH} lowercase letters, numbers, or hyphens, starting with a letter`,
    );
  }
  return cleaned;
}

export function validateConnectorName(raw: string): string {
  const trimmed = raw.trim();
  const len = countCodePoints(trimmed);
  if (len < 1 || len > MAX_CONNECTOR_NAME_RUNES) {
    throw new InvalidConnectorError(
      `connector name must be between 1 and ${MAX_CONNECTOR_NAME_RUNES} characters`,
    );
  }
  return trimmed;
}

export function validateConnectorDescription(raw: string): string {
  const trimmed = raw.trim();
  if (countCodePoints(trimmed) > MAX_CONNECTOR_DESCRIPTION_RUNES) {
    throw new InvalidConnectorError(
      `connector description must be at most ${MAX_CONNECTOR_DESCRIPTION_RUNES} characters`,
    );
  }
  return trimmed;
}

const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9a-zA-Z]+$/;

export function validateConnectorHeaders(
  headers: Readonly<Record<string, string>>,
): Record<string, string> {
  const entries = Object.entries(headers);
  if (entries.length > MAX_CONNECTOR_HEADERS) {
    throw new InvalidConnectorError(
      `connector may specify at most ${MAX_CONNECTOR_HEADERS} headers`,
    );
  }
  const normalized: Record<string, string> = {};
  for (const [rawKey, rawValue] of entries) {
    const key = rawKey.trim();
    const value = rawValue.trim();
    if (
      key.length === 0 ||
      key.length > MAX_CONNECTOR_HEADER_NAME_RUNES ||
      !HEADER_NAME_PATTERN.test(key)
    ) {
      throw new InvalidConnectorError(`invalid HTTP header name "${rawKey}"`);
    }
    if (
      value.length === 0 ||
      countCodePoints(value) > MAX_CONNECTOR_HEADER_VALUE_RUNES ||
      /[\r\n]/.test(value)
    ) {
      throw new InvalidConnectorError(`invalid value for HTTP header "${key}"`);
    }
    normalized[key] = value;
  }
  return normalized;
}

export function validateAgentName(raw: string): string {
  const trimmed = raw.trim();
  const len = countCodePoints(trimmed);
  if (len < 1 || len > MAX_AGENT_NAME_RUNES) {
    throw new InvalidAgentFieldError(
      `agent name must be between 1 and ${MAX_AGENT_NAME_RUNES} characters`,
    );
  }
  return trimmed;
}

export function validateAgentRole(raw: string): string {
  const trimmed = raw.trim();
  const len = countCodePoints(trimmed);
  if (len < 1 || len > MAX_AGENT_ROLE_RUNES) {
    throw new InvalidAgentFieldError(
      `agent role must be between 1 and ${MAX_AGENT_ROLE_RUNES} characters`,
    );
  }
  return trimmed;
}

export function validateAgentInstructions(raw: string): string {
  const trimmed = raw.trim();
  const len = countCodePoints(trimmed);
  if (len > MAX_AGENT_INSTRUCTIONS_RUNES) {
    throw new InvalidAgentFieldError(
      `agent instructions must be at most ${MAX_AGENT_INSTRUCTIONS_RUNES} characters`,
    );
  }
  return trimmed;
}

export function validateDeskSlot(slot: number): number {
  if (!Number.isInteger(slot) || slot < 0 || slot > MAX_DESK_SLOT) {
    throw new InvalidAgentFieldError(`desk slot must be an integer between 0 and ${MAX_DESK_SLOT}`);
  }
  return slot;
}

export function validateLlmBaseUrl(raw: string, ssrfOptions?: SsrfGuardOptions): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (trimmed === '') {
    return '';
  }
  if (countCodePoints(trimmed) > MAX_LLM_BASE_URL_RUNES) {
    throw new InvalidLlmSettingsError(
      `LLM base URL must be at most ${MAX_LLM_BASE_URL_RUNES} characters`,
    );
  }
  try {
    validateStaticConnectorUrl(trimmed, ssrfOptions);
  } catch (err) {
    if (err instanceof SsrfBlockedError) {
      throw new InvalidLlmSettingsError(err.message);
    }
    throw new InvalidLlmSettingsError('LLM base URL must be a valid http or https URL');
  }
  return trimmed;
}

export function validateLlmModel(raw: string): string {
  const trimmed = raw.trim();
  const len = countCodePoints(trimmed);
  if (len < 1 || len > MAX_LLM_MODEL_RUNES) {
    throw new InvalidLlmSettingsError(
      `LLM model must be between 1 and ${MAX_LLM_MODEL_RUNES} characters`,
    );
  }
  return trimmed;
}

export type AgentHqDomainErrorKind =
  | 'not_found'
  | 'handle_conflict'
  | 'starter_skill_protected'
  | 'conflict'
  | 'bad_request'
  | 'invalid_handle'
  | 'invalid_field'
  | 'empty_update'
  | 'invalid_llm_settings'
  | 'aborted';

export abstract class AgentHqDomainError extends Error {
  abstract readonly kind: AgentHqDomainErrorKind;
}

export class AgentNotFoundError extends AgentHqDomainError {
  readonly kind = 'not_found' as const;
  constructor() {
    super('agent not found');
    this.name = 'AgentNotFoundError';
  }
}

export class AgentHandleConflictError extends AgentHqDomainError {
  readonly kind = 'handle_conflict' as const;
  constructor(handle: string) {
    super(`an agent with handle "@${handle}" already exists`);
    this.name = 'AgentHandleConflictError';
  }
}

export class SkillNotFoundError extends AgentHqDomainError {
  readonly kind = 'not_found' as const;
  constructor() {
    super('skill not found');
    this.name = 'SkillNotFoundError';
  }
}

export class SkillHandleConflictError extends AgentHqDomainError {
  readonly kind = 'handle_conflict' as const;
  constructor(handle: string) {
    super(`a skill with handle "/${handle}" already exists`);
    this.name = 'SkillHandleConflictError';
  }
}

export class StarterSkillProtectedError extends AgentHqDomainError {
  readonly kind = 'starter_skill_protected' as const;
  constructor(handle: string) {
    super(
      `starter skill "/${handle}" cannot be deleted; use reset to restore its default SKILL.md`,
    );
    this.name = 'StarterSkillProtectedError';
  }
}

export class InvalidSkillDocumentError extends AgentHqDomainError {
  readonly kind = 'invalid_field' as const;
  constructor(message: string) {
    super(message);
    this.name = 'InvalidSkillDocumentError';
  }
}

export class EmptySkillUpdateError extends AgentHqDomainError {
  readonly kind = 'empty_update' as const;
  constructor() {
    super('at least one skill field or skill_md document must be provided to update');
    this.name = 'EmptySkillUpdateError';
  }
}

export class InvalidAgentHandleError extends AgentHqDomainError {
  readonly kind = 'invalid_handle' as const;
  constructor() {
    super(
      `agent handle must be ${MIN_AGENT_HANDLE_LENGTH}–${MAX_AGENT_HANDLE_LENGTH} lowercase letters, numbers, or hyphens, starting with a letter`,
    );
    this.name = 'InvalidAgentHandleError';
  }
}

export class InvalidAgentFieldError extends AgentHqDomainError {
  readonly kind = 'invalid_field' as const;
  constructor(message: string) {
    super(message);
    this.name = 'InvalidAgentFieldError';
  }
}

export class EmptyAgentUpdateError extends AgentHqDomainError {
  readonly kind = 'empty_update' as const;
  constructor() {
    super('at least one agent field must be provided to update');
    this.name = 'EmptyAgentUpdateError';
  }
}

export class InvalidLlmSettingsError extends AgentHqDomainError {
  readonly kind = 'invalid_llm_settings' as const;
  constructor(message: string) {
    super(message);
    this.name = 'InvalidLlmSettingsError';
  }
}

export class AgentHqAbortedError extends AgentHqDomainError {
  readonly kind = 'aborted' as const;
  constructor(message = 'request timeout exceeded') {
    super(message);
    this.name = 'AgentHqAbortedError';
  }
}

export class ConnectorNotFoundError extends AgentHqDomainError {
  readonly kind = 'not_found' as const;
  constructor() {
    super('connector not found');
    this.name = 'ConnectorNotFoundError';
  }
}

export class ConnectorSlugConflictError extends AgentHqDomainError {
  readonly kind = 'conflict' as const;
  constructor(slug: string) {
    super(`a connector with slug "${slug}" already exists`);
    this.name = 'ConnectorSlugConflictError';
  }
}

export class BuiltinConnectorProtectedError extends AgentHqDomainError {
  readonly kind = 'conflict' as const;
  constructor() {
    super('built-in connectors cannot be deleted');
    this.name = 'BuiltinConnectorProtectedError';
  }
}

export class BuiltinConnectorConfigProtectedError extends AgentHqDomainError {
  readonly kind = 'bad_request' as const;
  constructor() {
    super('built-in connector configuration cannot be modified');
    this.name = 'BuiltinConnectorConfigProtectedError';
  }
}

export class InvalidConnectorError extends AgentHqDomainError {
  readonly kind = 'invalid_field' as const;
  constructor(message: string) {
    super(message);
    this.name = 'InvalidConnectorError';
  }
}

export class ToolApprovalNotFoundError extends AgentHqDomainError {
  readonly kind = 'not_found' as const;
  constructor() {
    super('tool approval not found');
    this.name = 'ToolApprovalNotFoundError';
  }
}

export class ToolApprovalAlreadyDecidedError extends AgentHqDomainError {
  readonly kind = 'conflict' as const;
  constructor(status: string) {
    super(`tool approval was already ${status}`);
    this.name = 'ToolApprovalAlreadyDecidedError';
  }
}

export class MissingIdempotencyKeyError extends AgentHqDomainError {
  readonly kind = 'bad_request' as const;
  constructor() {
    super('Idempotency-Key header is required for tool approval decisions');
    this.name = 'MissingIdempotencyKeyError';
  }
}

export type AgentHqCancellation = OperationCancellation;

export interface AgentRecord {
  readonly id: AgentId;
  readonly ownerId: OwnerId;
  readonly handle: AgentHandle;
  readonly name: string;
  readonly role: string;
  readonly instructions: string;
  readonly avatarKey: AgentAvatarKey;
  readonly deskSlot: number;
  readonly isSeeded: boolean;
  readonly skillIds: readonly string[];
  readonly skillHandles: readonly string[];
  readonly connectorSlugs: readonly string[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly createdAtIso?: string | undefined;
  readonly updatedAtIso?: string | undefined;
}

export interface AgentJson {
  readonly id: string;
  readonly owner_id: string;
  readonly handle: string;
  readonly name: string;
  readonly role: string;
  readonly instructions: string;
  readonly avatar_key: AgentAvatarKey;
  readonly desk_slot: number;
  readonly is_seeded: boolean;
  readonly skill_ids: string[];
  readonly skill_handles: string[];
  readonly connector_slugs: string[];
  readonly created_at: string;
  readonly updated_at: string;
}

export function toAgentJson(agent: AgentRecord): AgentJson {
  return {
    id: agent.id,
    owner_id: agent.ownerId,
    handle: agent.handle,
    name: agent.name,
    role: agent.role,
    instructions: agent.instructions,
    avatar_key: agent.avatarKey,
    desk_slot: agent.deskSlot,
    is_seeded: agent.isSeeded,
    skill_ids: [...agent.skillIds],
    skill_handles: [...agent.skillHandles],
    connector_slugs: [...agent.connectorSlugs],
    created_at: formatRfc3339Utc(agent.createdAtIso ?? agent.createdAt),
    updated_at: formatRfc3339Utc(agent.updatedAtIso ?? agent.updatedAt),
  };
}

export interface SkillRecord {
  readonly id: SkillId;
  readonly ownerId: OwnerId;
  readonly handle: SkillHandle;
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
  readonly allowedConnectors: readonly string[];
  readonly allowedTools: readonly string[];
  readonly isStarter: boolean;
  readonly equippedAgentIds: readonly string[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly createdAtIso?: string | undefined;
  readonly updatedAtIso?: string | undefined;
}

export interface SkillJson {
  readonly id: string;
  readonly owner_id: string;
  readonly handle: string;
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
  readonly skill_md: string;
  readonly allowed_connectors: string[];
  readonly allowed_tools: string[];
  readonly is_starter: boolean;
  readonly equipped_agent_ids: string[];
  readonly created_at: string;
  readonly updated_at: string;
}

export interface ConnectorRecord {
  readonly id: ConnectorId;
  readonly ownerId: OwnerId;
  readonly slug: ConnectorSlug;
  readonly name: string;
  readonly kind: ConnectorKind;
  readonly description: string;
  readonly configJson: Readonly<Record<string, unknown>>;
  readonly encryptedHeaders: string | null;
  readonly approvalPolicy: ApprovalPolicy;
  readonly enabled: boolean;
  readonly isBuiltin: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly createdAtIso?: string | undefined;
  readonly updatedAtIso?: string | undefined;
}

export interface ConnectorSummary {
  readonly connector: ConnectorRecord;
  readonly headerKeys: readonly string[];
}

export interface ConnectorJson {
  readonly id: string;
  readonly owner_id: string;
  readonly slug: string;
  readonly name: string;
  readonly kind: ConnectorKind;
  readonly description: string;
  readonly config: Record<string, unknown>;
  readonly header_keys: string[];
  readonly approval_policy: ApprovalPolicy;
  readonly enabled: boolean;
  readonly is_builtin: boolean;
  readonly created_at: string;
  readonly updated_at: string;
}

export function toConnectorJson(summary: ConnectorSummary): ConnectorJson {
  const { connector, headerKeys } = summary;
  return {
    id: connector.id,
    owner_id: connector.ownerId,
    slug: connector.slug,
    name: connector.name,
    kind: connector.kind,
    description: connector.description,
    config: { ...connector.configJson },
    header_keys: [...headerKeys],
    approval_policy: connector.approvalPolicy,
    enabled: connector.enabled,
    is_builtin: connector.isBuiltin,
    created_at: formatRfc3339Utc(connector.createdAtIso ?? connector.createdAt),
    updated_at: formatRfc3339Utc(connector.updatedAtIso ?? connector.updatedAt),
  };
}

export interface OwnerLlmSettingsRecord {
  readonly ownerId: OwnerId;
  readonly provider: LlmProvider;
  readonly baseUrl: string;
  readonly model: string;
  readonly encryptedApiKey: string | null;
  readonly updatedAt: Date;
  readonly updatedAtIso?: string | undefined;
}

export interface OwnerLlmSettingsSummary {
  readonly ownerId: OwnerId;
  readonly provider: LlmProvider;
  readonly baseUrl: string;
  readonly model: string;
  readonly hasApiKey: boolean;
  readonly maskedApiKey: string | null;
  readonly updatedAt: Date;
  readonly updatedAtIso?: string | undefined;
}

export interface OwnerLlmSettingsJson {
  readonly provider: LlmProvider;
  readonly base_url: string;
  readonly model: string;
  readonly has_api_key: boolean;
  readonly masked_api_key: string | null;
  readonly updated_at: string;
}

export function toOwnerLlmSettingsJson(summary: OwnerLlmSettingsSummary): OwnerLlmSettingsJson {
  return {
    provider: summary.provider,
    base_url: summary.baseUrl,
    model: summary.model,
    has_api_key: summary.hasApiKey,
    masked_api_key: summary.maskedApiKey,
    updated_at: formatRfc3339Utc(summary.updatedAtIso ?? summary.updatedAt),
  };
}
