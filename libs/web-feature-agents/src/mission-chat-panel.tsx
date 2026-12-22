import type { AgentResponseDto, AgentThreadResponseDto, SkillResponseDto } from '@c3/api-contract';
import { m } from '@c3/web-i18n';
import { Alert, AlertDescription, AlertTitle } from '@c3/web-ui/alert';
import { Badge } from '@c3/web-ui/badge';
import { Button } from '@c3/web-ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@c3/web-ui/card';
import { AlertIcon, TrashIcon } from '@c3/web-ui/icon';
import { Label } from '@c3/web-ui/label';
import { Textarea } from '@c3/web-ui/textarea';
import { type KeyboardEvent, type ReactNode, useId, useMemo, useRef, useState } from 'react';

import type { FormattedAgentHqError } from './agent-hq-error';
import { type DemoScenario, type DemoScenarioId, getDemoScenarios } from './demo-scenarios';
import { ToolApprovalCard } from './tool-approval-card';
import type {
  AgentLiveHandoff,
  AgentLiveStatus,
  AgentMessageItem,
  StreamingDraftMessage,
  ToolApprovalItem,
} from './use-agent-run-stream';

export interface MissionChatMentionPrefill {
  readonly handle: string;
  readonly nonce: number;
}

export interface MissionChatPanelProps {
  readonly agents: readonly AgentResponseDto[];
  readonly skills: readonly SkillResponseDto[];
  readonly threads: readonly AgentThreadResponseDto[];
  readonly activeThreadId: string | undefined;
  readonly messages: readonly AgentMessageItem[];
  readonly toolApprovals?: readonly ToolApprovalItem[] | undefined;
  readonly streamingMessage: StreamingDraftMessage | undefined;
  readonly isStreaming: boolean;
  readonly isStartingRun: boolean;
  readonly isCancellingRun: boolean;
  readonly activeAgentHandle: string | undefined;
  readonly activeAgentStatus: AgentLiveStatus | undefined;
  readonly activeHandoff: AgentLiveHandoff | undefined;
  readonly prefillMention?: MissionChatMentionPrefill | undefined;
  readonly error: FormattedAgentHqError | undefined;
  readonly onSelectThread: (threadId: string) => void;
  readonly onCreateThread: () => void;
  readonly onDeleteThread: (threadId: string) => void;
  readonly onSendMessage: (content: string) => void;
  readonly onLaunchScenario?: ((scenario: DemoScenario) => void) | undefined;
  readonly launchingScenarioId?: DemoScenarioId | undefined;
  readonly onCancelRun: () => void;
  readonly onApprovalResolved?: ((approval: ToolApprovalItem) => void) | undefined;
}

interface AutocompleteTokenMatch {
  readonly kind: 'agent' | 'skill';
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

function findActiveAutocompleteToken(
  text: string,
  caret: number,
): AutocompleteTokenMatch | undefined {
  const before = text.slice(0, caret);
  const agentMatch = /(^|[^\w@./-])@([a-zA-Z0-9-]*)$/.exec(before);
  if (agentMatch) {
    const prefixLen = agentMatch[1]?.length ?? 0;
    const query = agentMatch[2] ?? '';
    return {
      kind: 'agent',
      start: agentMatch.index + prefixLen,
      end: caret,
      query: query.toLowerCase(),
    };
  }
  const skillMatch = /(^|[\s([{"'])\/([a-zA-Z0-9-]*)$/.exec(before);
  if (skillMatch) {
    const prefixLen = skillMatch[1]?.length ?? 0;
    const query = skillMatch[2] ?? '';
    return {
      kind: 'skill',
      start: skillMatch.index + prefixLen,
      end: caret,
      query: query.toLowerCase(),
    };
  }
  return undefined;
}

function extractMessageSkillHandles(metadata: Readonly<Record<string, unknown>>): string[] {
  const raw = metadata['active_skills'] ?? metadata['skills'];
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const handles: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim().length > 0 && !seen.has(item)) {
      seen.add(item);
      handles.push(item);
    }
  }
  return handles;
}

function renderMentionPills(text: string, keyPrefix: string): ReactNode[] {
  const parts = text.split(/(@[a-z][a-z0-9-]{1,31}|\/[a-z][a-z0-9-]{1,31})/gi);
  return parts.map((segment, index) => {
    const key = `${keyPrefix}-${index}`;
    if (segment.startsWith('@') && segment.length > 2) {
      return (
        <span
          key={key}
          className="bg-primary/10 text-primary mx-0.5 inline-flex items-center rounded-md px-1.5 py-0.5 font-mono text-xs font-semibold"
        >
          {segment}
        </span>
      );
    }
    if (segment.startsWith('/') && segment.length > 2) {
      return (
        <span
          key={key}
          className="bg-secondary text-secondary-foreground mx-0.5 inline-flex items-center rounded-md px-1.5 py-0.5 font-mono text-xs font-medium"
        >
          {segment}
        </span>
      );
    }
    return <span key={key}>{segment}</span>;
  });
}

function renderInlineMarkdown(text: string, keyPrefix: string): ReactNode[] {
  const tokens = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g);
  const nodes: ReactNode[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined || token === '') {
      continue;
    }
    const key = `${keyPrefix}-tok-${i}`;
    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      nodes.push(
        <code
          key={key}
          className="bg-muted border-border/60 rounded border px-1 py-0.5 font-mono text-xs"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**') && token.length >= 4) {
      nodes.push(
        <strong key={key} className="font-semibold">
          {renderMentionPills(token.slice(2, -2), `${key}-b`)}
        </strong>,
      );
    } else {
      nodes.push(...renderMentionPills(token, `${key}-t`));
    }
  }
  return nodes;
}

function renderMessageContent(content: string): ReactNode {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let idx = 0;

  while (idx < lines.length) {
    const rawLine = lines[idx] ?? '';
    const trimmed = rawLine.trim();

    if (trimmed === '') {
      idx += 1;
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch?.[2] !== undefined) {
      const level = headingMatch[1]?.length ?? 1;
      const headingClass =
        level === 1 ? 'text-base font-semibold' : 'text-sm font-semibold tracking-tight';
      blocks.push(
        <p key={`h-${idx}`} className={headingClass}>
          {renderInlineMarkdown(headingMatch[2], `h-${idx}`)}
        </p>,
      );
      idx += 1;
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items: ReactNode[] = [];
      const listStart = idx;
      while (idx < lines.length) {
        const itemTrimmed = (lines[idx] ?? '').trim();
        const bulletMatch = /^[-*]\s+(.+)$/.exec(itemTrimmed);
        if (bulletMatch?.[1] === undefined) {
          break;
        }
        items.push(
          <li key={`ul-${idx}`} className="leading-relaxed">
            {renderInlineMarkdown(bulletMatch[1], `ul-${idx}`)}
          </li>,
        );
        idx += 1;
      }
      blocks.push(
        <ul key={`ul-blk-${listStart}`} className="flex list-disc flex-col gap-1 pl-5">
          {items}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: ReactNode[] = [];
      const listStart = idx;
      while (idx < lines.length) {
        const itemTrimmed = (lines[idx] ?? '').trim();
        const orderedMatch = /^\d+\.\s+(.+)$/.exec(itemTrimmed);
        if (orderedMatch?.[1] === undefined) {
          break;
        }
        items.push(
          <li key={`ol-${idx}`} className="leading-relaxed">
            {renderInlineMarkdown(orderedMatch[1], `ol-${idx}`)}
          </li>,
        );
        idx += 1;
      }
      blocks.push(
        <ol key={`ol-blk-${listStart}`} className="flex list-decimal flex-col gap-1 pl-5">
          {items}
        </ol>,
      );
      continue;
    }

    const paraStart = idx;
    const paraLines: string[] = [];
    while (idx < lines.length) {
      const candidate = (lines[idx] ?? '').trim();
      if (
        candidate === '' ||
        /^(#{1,3})\s+/.test(candidate) ||
        /^[-*]\s+/.test(candidate) ||
        /^\d+\.\s+/.test(candidate)
      ) {
        break;
      }
      paraLines.push(lines[idx] ?? '');
      idx += 1;
    }
    blocks.push(
      <p key={`p-${paraStart}`} className="leading-relaxed whitespace-pre-wrap">
        {renderInlineMarkdown(paraLines.join('\n'), `p-${paraStart}`)}
      </p>,
    );
  }

  return <div className="flex flex-col gap-1.5 break-words">{blocks}</div>;
}

function formatLiveStateText(handle: string, status: AgentLiveStatus): string | undefined {
  switch (status.state) {
    case 'thinking':
      return m.agents_chat_active_state_thinking({ handle });
    case 'responding':
      return m.agents_chat_active_state_responding({ handle });
    case 'handoff':
      return m.agents_chat_active_state_handoff({ handle });
    case 'delegating':
      return m.agents_chat_active_state_delegating({ handle });
    case 'using_tool':
      return m.agents_chat_active_state_using_tool({ handle });
    case 'awaiting_approval':
      return m.agents_chat_active_state_awaiting_approval({ handle });
    case 'idle':
    case 'done':
    case 'error':
      return undefined;
    default: {
      const _exhaustive: never = status.state;
      return _exhaustive;
    }
  }
}

const EMPTY_APPROVALS: readonly ToolApprovalItem[] = [];

export function MissionChatPanel({
  agents,
  skills,
  threads,
  activeThreadId,
  messages,
  toolApprovals = EMPTY_APPROVALS,
  streamingMessage,
  isStreaming,
  isStartingRun,
  isCancellingRun,
  activeAgentHandle,
  activeAgentStatus,
  activeHandoff,
  prefillMention,
  error,
  onSelectThread,
  onCreateThread,
  onDeleteThread,
  onSendMessage,
  onLaunchScenario,
  launchingScenarioId,
  onCancelRun,
  onApprovalResolved,
}: MissionChatPanelProps) {
  const composerId = useId();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [draft, setDraft] = useState('');
  const [caretPos, setCaretPos] = useState(0);
  const [selectedSuggestionIndex, setSelectedSuggestionIndex] = useState(0);
  const [appliedPrefillNonce, setAppliedPrefillNonce] = useState(0);

  if (prefillMention !== undefined && prefillMention.nonce !== appliedPrefillNonce) {
    const targetPrefix = `@${prefillMention.handle} `;
    const stripped = draft.replace(/^@[a-z][a-z0-9-]{1,31}\s+/i, '');
    const next = `${targetPrefix}${stripped}`;
    setAppliedPrefillNonce(prefillMention.nonce);
    setDraft(next);
    setCaretPos(next.length);
  }

  const tokenMatch = useMemo(() => findActiveAutocompleteToken(draft, caretPos), [draft, caretPos]);

  const agentSuggestions = useMemo(() => {
    if (tokenMatch?.kind !== 'agent') {
      return [];
    }
    return agents.filter(
      (agent) =>
        agent.handle.toLowerCase().startsWith(tokenMatch.query) ||
        agent.name.toLowerCase().includes(tokenMatch.query),
    );
  }, [agents, tokenMatch]);

  const skillSuggestions = useMemo(() => {
    if (tokenMatch?.kind !== 'skill') {
      return [];
    }
    return skills.filter(
      (skill) =>
        skill.handle.toLowerCase().startsWith(tokenMatch.query) ||
        skill.name.toLowerCase().includes(tokenMatch.query),
    );
  }, [skills, tokenMatch]);

  const showAgentSuggestions = tokenMatch?.kind === 'agent' && agentSuggestions.length > 0;
  const showSkillSuggestions = tokenMatch?.kind === 'skill' && skillSuggestions.length > 0;
  const activeSuggestionCount = showAgentSuggestions
    ? agentSuggestions.length
    : showSkillSuggestions
      ? skillSuggestions.length
      : 0;
  const clampedIndex =
    activeSuggestionCount > 0 ? Math.min(selectedSuggestionIndex, activeSuggestionCount - 1) : 0;

  function applyTokenSuggestion(prefixChar: '@' | '/', handle: string): void {
    const matchesKind =
      (prefixChar === '@' && tokenMatch?.kind === 'agent') ||
      (prefixChar === '/' && tokenMatch?.kind === 'skill');
    if (!matchesKind || tokenMatch === undefined) {
      const prefix = draft.trim() === '' ? '' : `${draft.trimEnd()} `;
      const next = `${prefix}${prefixChar}${handle} `;
      setDraft(next);
      setCaretPos(next.length);
      return;
    }
    const before = draft.slice(0, tokenMatch.start);
    const after = draft.slice(tokenMatch.end);
    const inserted = `${prefixChar}${handle} `;
    const next = `${before}${inserted}${after}`;
    const nextCaret = before.length + inserted.length;
    setDraft(next);
    setCaretPos(nextCaret);
    setSelectedSuggestionIndex(0);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
    });
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (activeSuggestionCount > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSelectedSuggestionIndex((prev) => (prev + 1) % activeSuggestionCount);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSelectedSuggestionIndex(
          (prev) => (prev - 1 + activeSuggestionCount) % activeSuggestionCount,
        );
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        if (showAgentSuggestions) {
          const chosen = agentSuggestions[clampedIndex];
          if (chosen !== undefined) {
            event.preventDefault();
            applyTokenSuggestion('@', chosen.handle);
            return;
          }
        }
        if (showSkillSuggestions) {
          const chosen = skillSuggestions[clampedIndex];
          if (chosen !== undefined) {
            event.preventDefault();
            applyTokenSuggestion('/', chosen.handle);
            return;
          }
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setCaretPos(0);
        return;
      }
    }

    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submitMessage();
    }
  }

  function submitMessage(): void {
    const trimmed = draft.trim();
    if (trimmed === '' || isStreaming || isStartingRun) {
      return;
    }
    onSendMessage(trimmed);
    setDraft('');
    setCaretPos(0);
    setSelectedSuggestionIndex(0);
  }

  const liveBannerText =
    activeAgentHandle !== undefined && activeAgentStatus !== undefined
      ? formatLiveStateText(activeAgentHandle, activeAgentStatus)
      : undefined;

  const demoScenarios = getDemoScenarios();

  return (
    <Card className="flex flex-col">
      <CardHeader className="gap-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>{m.agents_chat_heading()}</CardTitle>
            <CardDescription>{m.agents_chat_description()}</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onCreateThread}>
              {m.agents_chat_new_thread()}
            </Button>
            {activeThreadId !== undefined ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={m.agents_chat_delete_thread_label()}
                onClick={() => onDeleteThread(activeThreadId)}
              >
                <TrashIcon />
                {m.agents_chat_delete_thread()}
              </Button>
            ) : null}
          </div>
        </div>

        <nav
          aria-label={m.agents_chat_threads_label()}
          className="flex flex-wrap items-center gap-1.5"
        >
          {threads.length === 0 ? (
            <p className="text-muted-foreground text-xs">{m.agents_chat_empty_threads()}</p>
          ) : (
            threads.map((thread) => {
              const selected = thread.id === activeThreadId;
              const label =
                thread.title.trim() !== '' ? thread.title : m.agents_chat_untitled_thread();
              return (
                <Button
                  key={thread.id}
                  type="button"
                  size="sm"
                  variant={selected ? 'secondary' : 'ghost'}
                  aria-current={selected ? 'true' : undefined}
                  onClick={() => onSelectThread(thread.id)}
                  className="max-w-56 truncate"
                >
                  {label}
                </Button>
              );
            })
          )}
        </nav>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col gap-4">
        {error ? (
          <Alert variant="destructive">
            <AlertIcon />
            <AlertTitle>{error.message}</AlertTitle>
            {error.requestId ? (
              <AlertDescription>
                {m.agents_error_request_id({ requestId: error.requestId })}
              </AlertDescription>
            ) : null}
          </Alert>
        ) : null}

        {activeHandoff ? (
          <div className="bg-accent/50 border-border flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs">
            <span className="font-mono font-medium">
              {m.agents_chat_handoff_banner({
                from: activeHandoff.fromHandle,
                to: activeHandoff.toHandle,
                hop: activeHandoff.hopCount,
              })}
            </span>
            <span className="text-muted-foreground">{activeHandoff.reason}</span>
          </div>
        ) : null}

        <div
          aria-live="polite"
          className="border-border/70 bg-muted/20 flex max-h-[28rem] min-h-56 flex-col gap-3 overflow-y-auto rounded-xl border p-4"
        >
          {messages.length === 0 && streamingMessage === undefined ? (
            <div className="my-auto flex flex-col gap-4 py-2">
              <p className="text-muted-foreground text-center text-sm">
                {m.agents_chat_empty_messages()}
              </p>
              {onLaunchScenario !== undefined ? (
                <div className="flex flex-col gap-2.5">
                  <p className="text-muted-foreground text-center text-xs font-semibold tracking-wide uppercase">
                    {m.agents_demo_empty_heading()}
                  </p>
                  <div className="grid gap-2.5 sm:grid-cols-3">
                    {demoScenarios.map((scenario) => {
                      const isLaunching = launchingScenarioId === scenario.id;
                      return (
                        <div
                          key={scenario.id}
                          className="bg-background border-border/80 flex flex-col justify-between gap-2.5 rounded-xl border p-3"
                        >
                          <div className="flex flex-col gap-1.5">
                            <Badge variant="secondary" className="w-fit text-xs">
                              {scenario.badge}
                            </Badge>
                            <p className="text-xs font-semibold">{scenario.title}</p>
                            <p className="text-muted-foreground text-xs leading-relaxed">
                              {scenario.summary}
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={isStreaming || isStartingRun}
                            onClick={() => onLaunchScenario(scenario)}
                            className="w-full"
                          >
                            {isLaunching
                              ? m.agents_demo_launching()
                              : m.agents_demo_run_scenario({ title: scenario.title })}
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {messages.map((msg) => {
            const isOwner = msg.role === 'owner';
            const isSystem = msg.role === 'system';
            const messageSkillHandles = extractMessageSkillHandles(msg.metadata);
            const senderLabel = isOwner
              ? m.agents_chat_role_owner()
              : isSystem
                ? m.agents_chat_role_system()
                : msg.role === 'tool'
                  ? m.agents_chat_role_tool()
                  : msg.agent_handle
                    ? `@${msg.agent_handle}`
                    : m.agents_chat_role_system();

            return (
              <article
                key={msg.id}
                className={`flex flex-col gap-1.5 rounded-xl border p-3 text-sm ${
                  isOwner
                    ? 'bg-primary/5 border-primary/20 ml-6'
                    : isSystem
                      ? 'bg-destructive/5 border-destructive/30'
                      : 'bg-background border-border mr-4'
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant={isOwner ? 'secondary' : isSystem ? 'destructive' : 'default'}
                    className="font-mono text-xs"
                  >
                    {senderLabel}
                  </Badge>
                  {msg.target_agent_handle ? (
                    <Badge variant="outline" className="font-mono text-xs">
                      {m.agents_chat_target_badge({ handle: msg.target_agent_handle })}
                    </Badge>
                  ) : null}
                  {messageSkillHandles.map((skillHandle) => (
                    <Badge key={skillHandle} variant="secondary" className="font-mono text-xs">
                      /{skillHandle}
                    </Badge>
                  ))}
                </div>
                <div className="leading-relaxed break-words">
                  {renderMessageContent(msg.content)}
                </div>
              </article>
            );
          })}

          {streamingMessage ? (
            <article className="bg-background border-primary/40 mr-4 flex flex-col gap-1.5 rounded-xl border p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="default" className="font-mono text-xs">
                  @{streamingMessage.agentHandle}
                </Badge>
                <Badge variant="secondary" dot>
                  {m.agents_chat_streaming_badge()}
                </Badge>
              </div>
              <div className="leading-relaxed break-words">
                {renderMessageContent(streamingMessage.content)}
              </div>
            </article>
          ) : null}
        </div>

        {toolApprovals
          .filter((approval) => approval.status === 'pending')
          .map((approval) => (
            <ToolApprovalCard
              key={approval.id}
              approval={approval}
              anchorId={`tool-approval-${approval.id}`}
              onResolved={onApprovalResolved}
            />
          ))}

        {isStreaming && liveBannerText ? (
          <p className="text-muted-foreground font-mono text-xs">{liveBannerText}</p>
        ) : null}

        <form
          onSubmit={(event) => {
            event.preventDefault();
            submitMessage();
          }}
          className="relative flex flex-col gap-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label htmlFor={composerId}>{m.agents_chat_composer_label()}</Label>
            <div className="flex flex-wrap items-center gap-1">
              {agents.slice(0, 6).map((agent) => (
                <Button
                  key={agent.id}
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => applyTokenSuggestion('@', agent.handle)}
                  className="h-6 px-2 font-mono text-xs"
                >
                  @{agent.handle}
                </Button>
              ))}
              {skills.slice(0, 4).map((skill) => (
                <Button
                  key={skill.id}
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={`${m.agents_chat_skills_quick_label()} /${skill.handle}`}
                  onClick={() => applyTokenSuggestion('/', skill.handle)}
                  className="h-6 px-2 font-mono text-xs"
                >
                  /{skill.handle}
                </Button>
              ))}
            </div>
          </div>

          {showAgentSuggestions ? (
            <ul
              aria-label={m.agents_chat_autocomplete_label()}
              className="bg-popover border-border flex flex-col gap-1 rounded-xl border p-1.5 shadow-md"
            >
              {agentSuggestions.map((agent, index) => (
                <li key={agent.id} className="list-none">
                  <button
                    type="button"
                    aria-pressed={index === clampedIndex}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      applyTokenSuggestion('@', agent.handle);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs ${
                      index === clampedIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-muted'
                    }`}
                  >
                    <span className="font-mono font-semibold">@{agent.handle}</span>
                    <span className="text-muted-foreground truncate">{agent.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {showSkillSuggestions ? (
            <ul
              aria-label={m.agents_chat_skill_autocomplete_label()}
              className="bg-popover border-border flex flex-col gap-1 rounded-xl border p-1.5 shadow-md"
            >
              {skillSuggestions.map((skill, index) => (
                <li key={skill.id} className="list-none">
                  <button
                    type="button"
                    aria-pressed={index === clampedIndex}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      applyTokenSuggestion('/', skill.handle);
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-xs ${
                      index === clampedIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-muted'
                    }`}
                  >
                    <span className="shrink-0 font-mono font-semibold">/{skill.handle}</span>
                    <span className="text-muted-foreground truncate">{skill.description}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          <Textarea
            ref={textareaRef}
            id={composerId}
            rows={3}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setCaretPos(event.target.selectionStart ?? event.target.value.length);
              setSelectedSuggestionIndex(0);
            }}
            onClick={(event) => {
              const target = event.currentTarget;
              setCaretPos(target.selectionStart ?? target.value.length);
            }}
            onKeyUp={(event) => {
              const target = event.currentTarget;
              setCaretPos(target.selectionStart ?? target.value.length);
            }}
            onKeyDown={handleComposerKeyDown}
            placeholder={m.agents_chat_composer_placeholder()}
          />

          <div className="flex flex-wrap items-center justify-end gap-2">
            {isStreaming ? (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={onCancelRun}
                disabled={isCancellingRun}
              >
                {isCancellingRun
                  ? m.agents_chat_cancelling_button()
                  : m.agents_chat_cancel_button()}
              </Button>
            ) : null}
            <Button
              type="submit"
              size="sm"
              disabled={draft.trim() === '' || isStreaming || isStartingRun}
            >
              {isStartingRun ? m.agents_chat_sending_button() : m.agents_chat_send_button()}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
