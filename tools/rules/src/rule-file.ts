/** A parsed `docs/rules/<topic>.md`. docs/rules/README.md describes the format. */
export interface Rule {
  readonly slug: string;
  /** Each enforcer as written, such as `test:path#name`, or just `manual`. */
  readonly enforcers: readonly string[];
  /** What is missing or malformed in the rule itself. */
  readonly problems: readonly string[];
}

interface Line {
  readonly text: string;
  readonly isCode: boolean;
}

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ENFORCER_LIST = /^`[^`]+`(, `[^`]+`)*$/;

export function parseRuleFile(markdown: string): Rule[] {
  const sections: { slug: string; lines: Line[] }[] = [];
  for (const line of markCode(markdown.split('\n'))) {
    const heading = line.isCode ? null : /^## (.+)$/.exec(line.text);
    if (heading?.[1]) {
      sections.push({ slug: heading[1].trim(), lines: [] });
    } else {
      sections.at(-1)?.lines.push(line);
    }
  }
  return sections.map(({ slug, lines }, index) => {
    const isRepeated = sections.findIndex((section) => section.slug === slug) < index;
    return parseRule(slug, lines, isRepeated);
  });
}

function markCode(lines: readonly string[]): Line[] {
  let inFence = false;
  return lines.map((text) => {
    const isFence = text.trimStart().startsWith('```');
    const isCode = inFence || isFence;
    if (isFence) {
      inFence = !inFence;
    }
    return { text, isCode };
  });
}

function parseRule(slug: string, lines: readonly Line[], isRepeated: boolean): Rule {
  const problems: string[] = [];
  if (!SLUG.test(slug)) {
    problems.push(`The id "${slug}" must be kebab-case`);
  }
  if (isRepeated) {
    problems.push('This id is used twice in the file');
  }
  if (!readLabel(lines, 'Reason')) {
    problems.push('Missing "**Reason:** <why>"');
  }
  for (const label of ['Bad', 'Good']) {
    if (!hasExample(lines, label)) {
      problems.push(`Missing "**${label}**" followed by a code block`);
    }
  }

  const list = readLabel(lines, 'Enforcer') ?? '';
  if (!ENFORCER_LIST.test(list)) {
    problems.push('Missing "**Enforcer:**" followed by a comma-separated list of `kind:name`');
    return { slug, enforcers: [], problems };
  }
  const enforcers = Array.from(list.matchAll(/`([^`]+)`/g), (match) => match[1] ?? '');
  if (enforcers.length > 1 && enforcers.includes('manual')) {
    problems.push('`manual` stands alone; drop it once a tool enforces the rule');
  }
  return { slug, enforcers, problems };
}

function readLabel(lines: readonly Line[], label: string): string | undefined {
  const prefix = `**${label}:** `;
  const line = lines.find(({ text, isCode }) => !isCode && text.startsWith(prefix));
  return line?.text.slice(prefix.length).trim();
}

function hasExample(lines: readonly Line[], label: string): boolean {
  const start = lines.findIndex(({ text, isCode }) => !isCode && text.trim() === `**${label}**`);
  if (start === -1) {
    return false;
  }
  const rest = lines.slice(start + 1);
  const next = rest.findIndex(({ text, isCode }) => !isCode && /^\*\*\w+(:?)\*\*/.test(text));
  return rest.slice(0, next === -1 ? undefined : next).some(({ isCode }) => isCode);
}
