import { formatRfc3339Utc } from '../../../platform/pagination/pagination';
import { countCodePoints } from '../../note/domain/note.model';

import {
  InvalidSkillDocumentError,
  isConnectorSlug,
  isSkillHandle,
  type SkillHandle,
  type SkillJson,
  type SkillRecord,
} from './agent-hq.model';

export const MIN_SKILL_HANDLE_LENGTH = 2;
export const MAX_SKILL_HANDLE_LENGTH = 32;
export const MAX_SKILL_NAME_RUNES = 80;
export const MAX_SKILL_DESCRIPTION_RUNES = 400;
export const MAX_SKILL_INSTRUCTIONS_RUNES = 12_000;
export const MAX_SKILL_DOCUMENT_RUNES = 16_000;
export const MAX_SKILL_ALLOWED_CONNECTORS = 16;
export const MAX_SKILL_ALLOWED_TOOLS = 32;

const TOOL_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_.:-]{0,63}$/;

const SUPPORTED_FRONTMATTER_KEYS = new Map<
  string,
  'handle' | 'name' | 'description' | 'allowedConnectors' | 'allowedTools'
>([
  ['handle', 'handle'],
  ['name', 'name'],
  ['description', 'description'],
  ['allowedConnectors', 'allowedConnectors'],
  ['allowed_connectors', 'allowedConnectors'],
  ['allowedTools', 'allowedTools'],
  ['allowed_tools', 'allowedTools'],
]);

export interface ParsedSkillDocument {
  readonly handle: SkillHandle;
  readonly name: string;
  readonly description: string;
  readonly allowedConnectors: readonly string[];
  readonly allowedTools: readonly string[];
  readonly instructions: string;
  readonly skillMd: string;
}

export interface EffectiveSkillScope {
  readonly activeHandles: readonly string[];
  readonly restrictedConnectors: readonly string[] | null;
  readonly restrictedTools: readonly string[] | null;
}

export function isValidSkillToolName(value: string): boolean {
  return TOOL_NAME_PATTERN.test(value);
}

/**
 * Normalizes and validates a Skill `/handle` (strips optional leading `/` and lowercases).
 */
export function normalizeSkillHandle(raw: string): SkillHandle {
  const cleaned = raw.trim().replace(/^\/+/, '').toLowerCase();
  if (!isSkillHandle(cleaned)) {
    throw new InvalidSkillDocumentError(
      `skill handle must be ${MIN_SKILL_HANDLE_LENGTH}–${MAX_SKILL_HANDLE_LENGTH} lowercase letters, numbers, or hyphens starting with a letter`,
    );
  }
  return cleaned;
}

export function validateSkillName(raw: string): string {
  const trimmed = raw.trim();
  const len = countCodePoints(trimmed);
  if (len < 1 || len > MAX_SKILL_NAME_RUNES) {
    throw new InvalidSkillDocumentError(
      `skill name must be between 1 and ${MAX_SKILL_NAME_RUNES} characters`,
    );
  }
  return trimmed;
}

export function validateSkillDescription(raw: string): string {
  const trimmed = raw.trim();
  const len = countCodePoints(trimmed);
  if (len < 1 || len > MAX_SKILL_DESCRIPTION_RUNES) {
    throw new InvalidSkillDocumentError(
      `skill description must be between 1 and ${MAX_SKILL_DESCRIPTION_RUNES} characters`,
    );
  }
  return trimmed;
}

export function validateSkillInstructions(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  const len = countCodePoints(normalized);
  if (len < 1 || len > MAX_SKILL_INSTRUCTIONS_RUNES) {
    throw new InvalidSkillDocumentError(
      `skill Markdown instructions must be between 1 and ${MAX_SKILL_INSTRUCTIONS_RUNES} characters`,
    );
  }
  return normalized;
}

export function validateAllowedConnectors(raw: readonly string[]): string[] {
  if (raw.length > MAX_SKILL_ALLOWED_CONNECTORS) {
    throw new InvalidSkillDocumentError(
      `allowedConnectors must have at most ${MAX_SKILL_ALLOWED_CONNECTORS} entries`,
    );
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of raw) {
    const cleaned = entry.trim().toLowerCase();
    if (!isConnectorSlug(cleaned)) {
      throw new InvalidSkillDocumentError(
        `invalid connector slug "${entry}" in allowedConnectors (must be lowercase letters, numbers, or hyphens starting with a letter)`,
      );
    }
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      result.push(cleaned);
    }
  }
  return result;
}

export function validateAllowedTools(raw: readonly string[]): string[] {
  if (raw.length > MAX_SKILL_ALLOWED_TOOLS) {
    throw new InvalidSkillDocumentError(
      `allowedTools must have at most ${MAX_SKILL_ALLOWED_TOOLS} entries`,
    );
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of raw) {
    const cleaned = entry.trim();
    if (!isValidSkillToolName(cleaned)) {
      throw new InvalidSkillDocumentError(
        `invalid tool name "${entry}" in allowedTools (must start with a letter and contain only letters, numbers, _, ., :, or -)`,
      );
    }
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      result.push(cleaned);
    }
  }
  return result;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === 'string') {
        return parsed;
      }
    } catch {
      throw new InvalidSkillDocumentError(`malformed double-quoted string in frontmatter: ${raw}`);
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function parseInlineYamlList(raw: string, fieldName: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new InvalidSkillDocumentError(
      `frontmatter field "${fieldName}" must be a YAML list (e.g. [item_a, item_b])`,
    );
  }
  const inner = trimmed.slice(1, -1).trim();
  if (inner === '') {
    return [];
  }
  const items: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === undefined) {
      continue;
    }
    if (quote !== null) {
      current += ch;
      if (ch === quote && inner[i - 1] !== '\\') {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ',') {
      const value = unquoteYamlScalar(current);
      if (value === '') {
        throw new InvalidSkillDocumentError(
          `frontmatter field "${fieldName}" contains an empty list entry`,
        );
      }
      items.push(value);
      current = '';
      continue;
    }
    current += ch;
  }
  if (quote !== null) {
    throw new InvalidSkillDocumentError(
      `unterminated quoted value in frontmatter field "${fieldName}"`,
    );
  }
  const last = unquoteYamlScalar(current);
  if (last === '') {
    throw new InvalidSkillDocumentError(
      `frontmatter field "${fieldName}" contains a trailing comma or empty entry`,
    );
  }
  items.push(last);
  return items;
}

function formatYamlScalar(value: string): string {
  if (
    value === '' ||
    /[:#[\]{}&*!|>'"%@`\n\r]/.test(value) ||
    /^\s|\s$/.test(value) ||
    value.startsWith('-')
  ) {
    return JSON.stringify(value);
  }
  return value;
}

/**
 * Strips leading YAML frontmatter if an existing stored instruction block includes it,
 * returning only the Markdown instruction body.
 */
export function extractSkillMarkdownBody(rawInstructions: string): string {
  const normalized = rawInstructions.replace(/\r\n/g, '\n').trim();
  if (!normalized.startsWith('---')) {
    return normalized;
  }
  const lines = normalized.split('\n');
  if (lines[0]?.trim() !== '---') {
    return normalized;
  }
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]?.trim() === '---') {
      return lines
        .slice(i + 1)
        .join('\n')
        .trim();
    }
  }
  return normalized;
}

/**
 * Serializes a Skill into canonical `SKILL.md` format (YAML frontmatter + Markdown body).
 */
export function serializeSkillMarkdown(doc: {
  readonly handle: string;
  readonly name: string;
  readonly description: string;
  readonly allowedConnectors: readonly string[];
  readonly allowedTools: readonly string[];
  readonly instructions: string;
}): string {
  const body = extractSkillMarkdownBody(doc.instructions);
  const connectorsLine =
    doc.allowedConnectors.length > 0
      ? `[${doc.allowedConnectors.map(formatYamlScalar).join(', ')}]`
      : '[]';
  const toolsLine =
    doc.allowedTools.length > 0 ? `[${doc.allowedTools.map(formatYamlScalar).join(', ')}]` : '[]';

  return [
    '---',
    `handle: ${formatYamlScalar(doc.handle)}`,
    `name: ${formatYamlScalar(doc.name)}`,
    `description: ${formatYamlScalar(doc.description)}`,
    `allowedConnectors: ${connectorsLine}`,
    `allowedTools: ${toolsLine}`,
    '---',
    '',
    body,
  ].join('\n');
}

/**
 * Parses and strictly validates a raw `SKILL.md` document containing YAML-like
 * frontmatter (`---` ... `---`) and a non-empty Markdown instruction body.
 */
export function parseSkillMarkdown(rawDocument: string): ParsedSkillDocument {
  if (countCodePoints(rawDocument) > MAX_SKILL_DOCUMENT_RUNES) {
    throw new InvalidSkillDocumentError(
      `SKILL.md document must be at most ${MAX_SKILL_DOCUMENT_RUNES} characters`,
    );
  }

  const normalized = rawDocument.replace(/\r\n/g, '\n');
  const trimmedStart = normalized.trimStart();
  if (!trimmedStart.startsWith('---')) {
    throw new InvalidSkillDocumentError(
      'SKILL.md must begin with a YAML frontmatter block delimited by ---',
    );
  }

  const lines = trimmedStart.split('\n');
  if (lines[0]?.trim() !== '---') {
    throw new InvalidSkillDocumentError(
      'SKILL.md frontmatter opening delimiter --- must appear on its own line',
    );
  }

  let closingIndex = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]?.trim() === '---') {
      closingIndex = i;
      break;
    }
  }
  if (closingIndex === -1) {
    throw new InvalidSkillDocumentError(
      'SKILL.md frontmatter is missing its closing --- delimiter',
    );
  }

  const frontmatterLines = lines.slice(1, closingIndex);
  const bodyRaw = lines.slice(closingIndex + 1).join('\n');

  const seenFields = new Set<string>();
  const scalars: Partial<Record<'handle' | 'name' | 'description', string>> = {};
  const lists: Partial<Record<'allowedConnectors' | 'allowedTools', string[]>> = {};

  let idx = 0;
  while (idx < frontmatterLines.length) {
    const rawLine = frontmatterLines[idx] ?? '';
    const trimmed = rawLine.trim();
    if (trimmed === '' || trimmed.startsWith('#')) {
      idx += 1;
      continue;
    }

    const colonIndex = rawLine.indexOf(':');
    if (colonIndex <= 0) {
      throw new InvalidSkillDocumentError(
        `invalid frontmatter line "${trimmed}": expected "key: value"`,
      );
    }

    const rawKey = rawLine.slice(0, colonIndex).trim();
    const canonicalKey = SUPPORTED_FRONTMATTER_KEYS.get(rawKey);
    if (canonicalKey === undefined) {
      throw new InvalidSkillDocumentError(
        `unsupported frontmatter field "${rawKey}" (allowed: handle, name, description, allowedConnectors, allowedTools)`,
      );
    }
    if (seenFields.has(canonicalKey)) {
      throw new InvalidSkillDocumentError(`duplicate frontmatter field "${rawKey}"`);
    }
    seenFields.add(canonicalKey);

    const rest = rawLine.slice(colonIndex + 1).trim();

    if (canonicalKey === 'allowedConnectors' || canonicalKey === 'allowedTools') {
      if (rest !== '') {
        lists[canonicalKey] = parseInlineYamlList(rest, rawKey);
        idx += 1;
      } else {
        const collected: string[] = [];
        idx += 1;
        while (idx < frontmatterLines.length) {
          const itemLine = frontmatterLines[idx] ?? '';
          const itemTrimmed = itemLine.trim();
          if (itemTrimmed === '' || itemTrimmed.startsWith('#')) {
            idx += 1;
            continue;
          }
          if (!/^\s*-\s+/.test(itemLine)) {
            break;
          }
          const value = unquoteYamlScalar(itemLine.replace(/^\s*-\s+/, ''));
          if (value === '') {
            throw new InvalidSkillDocumentError(
              `frontmatter field "${rawKey}" contains an empty list item`,
            );
          }
          collected.push(value);
          idx += 1;
        }
        lists[canonicalKey] = collected;
      }
    } else {
      if (rest === '') {
        throw new InvalidSkillDocumentError(`frontmatter field "${rawKey}" cannot be empty`);
      }
      if (rest.startsWith('[') && rest.endsWith(']')) {
        throw new InvalidSkillDocumentError(
          `frontmatter field "${rawKey}" must be a string, not a list`,
        );
      }
      scalars[canonicalKey] = unquoteYamlScalar(rest);
      idx += 1;
    }
  }

  if (scalars.handle === undefined) {
    throw new InvalidSkillDocumentError('SKILL.md frontmatter is missing required field "handle"');
  }
  if (scalars.name === undefined) {
    throw new InvalidSkillDocumentError('SKILL.md frontmatter is missing required field "name"');
  }
  if (scalars.description === undefined) {
    throw new InvalidSkillDocumentError(
      'SKILL.md frontmatter is missing required field "description"',
    );
  }

  const handle = normalizeSkillHandle(scalars.handle);
  const name = validateSkillName(scalars.name);
  const description = validateSkillDescription(scalars.description);
  const allowedConnectors = validateAllowedConnectors(lists.allowedConnectors ?? []);
  const allowedTools = validateAllowedTools(lists.allowedTools ?? []);
  const instructions = validateSkillInstructions(bodyRaw);

  return {
    handle,
    name,
    description,
    allowedConnectors,
    allowedTools,
    instructions,
    skillMd: serializeSkillMarkdown({
      handle,
      name,
      description,
      allowedConnectors,
      allowedTools,
      instructions,
    }),
  };
}

/**
 * Validates structured Skill fields and builds a canonical `ParsedSkillDocument`.
 */
export function buildSkillDocumentFromFields(input: {
  readonly handle: string;
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
  readonly allowedConnectors?: readonly string[] | undefined;
  readonly allowedTools?: readonly string[] | undefined;
}): ParsedSkillDocument {
  const handle = normalizeSkillHandle(input.handle);
  const name = validateSkillName(input.name);
  const description = validateSkillDescription(input.description);
  const allowedConnectors = validateAllowedConnectors(input.allowedConnectors ?? []);
  const allowedTools = validateAllowedTools(input.allowedTools ?? []);
  const instructions = validateSkillInstructions(extractSkillMarkdownBody(input.instructions));

  return {
    handle,
    name,
    description,
    allowedConnectors,
    allowedTools,
    instructions,
    skillMd: serializeSkillMarkdown({
      handle,
      name,
      description,
      allowedConnectors,
      allowedTools,
      instructions,
    }),
  };
}

export function toSkillJson(skill: SkillRecord): SkillJson {
  const body = extractSkillMarkdownBody(skill.instructions);
  return {
    id: skill.id,
    owner_id: skill.ownerId,
    handle: skill.handle,
    name: skill.name,
    description: skill.description,
    instructions: body,
    skill_md: serializeSkillMarkdown({
      handle: skill.handle,
      name: skill.name,
      description: skill.description,
      allowedConnectors: skill.allowedConnectors,
      allowedTools: skill.allowedTools,
      instructions: body,
    }),
    allowed_connectors: [...skill.allowedConnectors],
    allowed_tools: [...skill.allowedTools],
    is_starter: skill.isStarter,
    equipped_agent_ids: [...skill.equippedAgentIds],
    created_at: formatRfc3339Utc(skill.createdAtIso ?? skill.createdAt),
    updated_at: formatRfc3339Utc(skill.updatedAtIso ?? skill.updatedAt),
  };
}

/**
 * Computes the effective allowed Connector and Tool scope for an Agent turn
 * from the active Skills (equipped Skills + on-demand `/skill-handle` Skills).
 *
 * When any active Skill declares `allowedConnectors` or `allowedTools`, only
 * Connectors/Tools permitted by the union of those active Skills are allowed.
 */
export function resolveEffectiveSkillScope(
  activeSkills: readonly SkillRecord[],
): EffectiveSkillScope {
  const activeHandles = activeSkills.map((skill) => String(skill.handle));

  const connectorSet = new Set<string>();
  let restrictsConnectors = false;
  for (const skill of activeSkills) {
    if (skill.allowedConnectors.length > 0) {
      restrictsConnectors = true;
      for (const slug of skill.allowedConnectors) {
        connectorSet.add(slug.toLowerCase());
      }
    }
  }

  const toolSet = new Set<string>();
  let restrictsTools = false;
  for (const skill of activeSkills) {
    if (skill.allowedTools.length > 0) {
      restrictsTools = true;
      for (const toolName of skill.allowedTools) {
        toolSet.add(toolName);
      }
    }
  }

  return {
    activeHandles,
    restrictedConnectors: restrictsConnectors ? [...connectorSet].toSorted() : null,
    restrictedTools: restrictsTools ? [...toolSet].toSorted() : null,
  };
}

export function isToolAllowedBySkillScope(
  tool: { readonly name: string; readonly connectorSlug?: string | undefined },
  scope: EffectiveSkillScope,
): boolean {
  if (
    scope.restrictedConnectors !== null &&
    tool.connectorSlug !== undefined &&
    !scope.restrictedConnectors.includes(tool.connectorSlug.toLowerCase())
  ) {
    return false;
  }
  if (scope.restrictedTools !== null && !scope.restrictedTools.includes(tool.name)) {
    return false;
  }
  return true;
}

export function filterToolsBySkillScope<
  T extends { readonly name: string; readonly connectorSlug?: string | undefined },
>(tools: readonly T[], scope: EffectiveSkillScope): T[] {
  return tools.filter((tool) => isToolAllowedBySkillScope(tool, scope));
}

/**
 * Formats active `SKILL.md` instructions and tool/connector scope constraints
 * for injection into an Agent's system prompt.
 */
export function buildSkillPromptSection(
  activeSkills: readonly SkillRecord[],
  scope: EffectiveSkillScope = resolveEffectiveSkillScope(activeSkills),
): string {
  if (activeSkills.length === 0) {
    return '';
  }

  const scopeLines: string[] = [];
  if (scope.restrictedConnectors !== null) {
    scopeLines.push(`Allowed Connectors: ${scope.restrictedConnectors.join(', ')}`);
  }
  if (scope.restrictedTools !== null) {
    scopeLines.push(`Allowed Tools: ${scope.restrictedTools.join(', ')}`);
  }

  const skillBlocks = activeSkills.map((skill) => {
    const body = extractSkillMarkdownBody(skill.instructions);
    const metaParts: string[] = [];
    if (skill.allowedConnectors.length > 0) {
      metaParts.push(`connectors=[${skill.allowedConnectors.join(', ')}]`);
    }
    if (skill.allowedTools.length > 0) {
      metaParts.push(`tools=[${skill.allowedTools.join(', ')}]`);
    }
    const metaSuffix = metaParts.length > 0 ? ` (${metaParts.join('; ')})` : '';
    return `### /${skill.handle} — ${skill.name}${metaSuffix}\n${skill.description}\n\n${body}`;
  });

  return [
    'Active SKILL.md instructions for this turn:',
    ...(scopeLines.length > 0 ? [scopeLines.join(' | ')] : []),
    '',
    ...skillBlocks,
  ].join('\n');
}
