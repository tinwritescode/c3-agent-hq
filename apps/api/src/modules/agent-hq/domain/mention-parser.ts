import { isAgentHandle, isSkillHandle } from './agent-hq.model';

const AGENT_MENTION_RE = /(^|[^\w@./-])@([a-zA-Z][a-zA-Z0-9-]{1,31})\b/g;
const SKILL_INVOCATION_RE = /(^|[\s([{"'])\/([a-zA-Z][a-zA-Z0-9-]{1,31})\b/g;

/**
 * Extracts unique valid `@handle` mentions from text in order of appearance,
 * ignoring email addresses (e.g. `alice@example.com`).
 */
export function parseAgentMentions(text: string): string[] {
  const seen = new Set<string>();
  const handles: string[] = [];
  for (const match of text.matchAll(AGENT_MENTION_RE)) {
    const rawHandle = match[2];
    if (rawHandle === undefined) {
      continue;
    }
    const normalized = rawHandle.toLowerCase();
    if (isAgentHandle(normalized) && !seen.has(normalized)) {
      seen.add(normalized);
      handles.push(normalized);
    }
  }
  return handles;
}

/**
 * Extracts unique valid `/skill-handle` invocations from text in order of appearance,
 * ignoring URL path segments such as `https://example.com/deep-research`.
 */
export function parseSkillInvocations(text: string): string[] {
  const seen = new Set<string>();
  const handles: string[] = [];
  for (const match of text.matchAll(SKILL_INVOCATION_RE)) {
    const rawHandle = match[2];
    if (rawHandle === undefined) {
      continue;
    }
    const normalized = rawHandle.toLowerCase();
    if (isSkillHandle(normalized) && !seen.has(normalized)) {
      seen.add(normalized);
      handles.push(normalized);
    }
  }
  return handles;
}

/**
 * Detects an implicit Agent-to-Agent `@mention` handoff in an Agent's response text.
 * Ignores mentions inside quoted strings (`"..."`) and looks for explicit handoff intent
 * phrases (e.g. "handing off to @builder", "over to @reviewer", or a leading "@builder ...").
 */
export function detectImplicitHandoff(
  text: string,
  currentHandle: string,
  availableHandles: ReadonlySet<string>,
): string | undefined {
  const normalizedCurrent = currentHandle.toLowerCase();
  // Strip double-quoted snippets so echoing an Owner prompt does not trigger an accidental handoff.
  const unquoted = text.replace(/"[^"\n]*"/g, ' ');
  const candidates = parseAgentMentions(unquoted).filter(
    (handle) => handle !== normalizedCurrent && availableHandles.has(handle),
  );
  if (candidates.length === 0) {
    return undefined;
  }

  // Prefer an explicit delegation phrase such as "handing off to @builder" or "over to @reviewer".
  const handoffCueRe =
    /(?:hand(?:ing)?\s+off\s+to|delegat(?:e|ing)\s+to|over\s+to|passing\s+to|routing\s+to|assign(?:ing)?\s+to|next\s+up:?|ask(?:ing)?)\s+@([a-zA-Z][a-zA-Z0-9-]{1,31})\b/i;
  const cueMatch = handoffCueRe.exec(unquoted);
  const cueHandle = cueMatch?.[1]?.toLowerCase();
  if (cueHandle !== undefined && candidates.includes(cueHandle)) {
    return cueHandle;
  }

  // Also detect a direct address such as "@builder please ..." or "@reviewer: ...".
  const directAddressRe = /(?:^|\n)\s*@([a-zA-Z][a-zA-Z0-9-]{1,31})\b(?:\s*[:,]|\s+please\b)/i;
  const directMatch = directAddressRe.exec(unquoted);
  const directHandle = directMatch?.[1]?.toLowerCase();
  if (directHandle !== undefined && candidates.includes(directHandle)) {
    return directHandle;
  }

  return undefined;
}
