import type { AgentRunResponseDto } from '@c3/api-contract';
import { m } from '@c3/web-i18n';
import { Badge } from '@c3/web-ui/badge';
import { Button } from '@c3/web-ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@c3/web-ui/card';
import { Empty, EmptyDescription, EmptyTitle } from '@c3/web-ui/empty';
import { ChevronDownIcon } from '@c3/web-ui/icon';
import { Separator } from '@c3/web-ui/separator';
import { useState } from 'react';

import { ToolApprovalCard } from './tool-approval-card';
import type { AgentRunStepItem, SubAgentSpanItem, ToolApprovalItem } from './use-agent-run-stream';

export interface LiveTracePanelProps {
  readonly run: AgentRunResponseDto | undefined;
  readonly steps: readonly AgentRunStepItem[];
  readonly subAgentSpans: readonly SubAgentSpanItem[];
  readonly selectedSpanId?: string | undefined;
  readonly toolApprovals?: readonly ToolApprovalItem[] | undefined;
  readonly onApprovalResolved?: ((approval: ToolApprovalItem) => void) | undefined;
}

type RunStatus = AgentRunResponseDto['status'];
type SpanStatus = SubAgentSpanItem['status'];
type StepType = AgentRunStepItem['step_type'];

function runStatusLabel(status: RunStatus): string {
  switch (status) {
    case 'queued':
      return m.agents_trace_run_status_queued();
    case 'running':
      return m.agents_trace_run_status_running();
    case 'awaiting_approval':
      return m.agents_trace_run_status_awaiting_approval();
    case 'completed':
      return m.agents_trace_run_status_completed();
    case 'failed':
      return m.agents_trace_run_status_failed();
    case 'cancelled':
      return m.agents_trace_run_status_cancelled();
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

function runStatusVariant(
  status: RunStatus,
): 'default' | 'secondary' | 'destructive' | 'outline' | 'success' | 'warning' {
  switch (status) {
    case 'completed':
      return 'success';
    case 'running':
    case 'queued':
      return 'default';
    case 'awaiting_approval':
      return 'warning';
    case 'failed':
      return 'destructive';
    case 'cancelled':
      return 'outline';
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

function spanStatusLabel(status: SpanStatus): string {
  switch (status) {
    case 'queued':
      return m.agents_trace_span_status_queued();
    case 'running':
      return m.agents_trace_span_status_running();
    case 'completed':
      return m.agents_trace_span_status_completed();
    case 'failed':
      return m.agents_trace_span_status_failed();
    case 'cancelled':
      return m.agents_trace_span_status_cancelled();
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

function spanStatusVariant(
  status: SpanStatus,
): 'default' | 'secondary' | 'destructive' | 'outline' | 'success' | 'warning' {
  switch (status) {
    case 'completed':
      return 'success';
    case 'running':
      return 'warning';
    case 'queued':
      return 'secondary';
    case 'failed':
      return 'destructive';
    case 'cancelled':
      return 'outline';
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

function stepTypeLabel(stepType: StepType): string {
  switch (stepType) {
    case 'agent_turn':
      return m.agents_trace_step_type_agent_turn();
    case 'handoff':
      return m.agents_trace_step_type_handoff();
    case 'sub_agent_fanout':
      return m.agents_trace_step_type_sub_agent_fanout();
    case 'tool_call':
      return m.agents_trace_step_type_tool_call();
    case 'approval_gate':
      return m.agents_trace_step_type_approval_gate();
    case 'guardrail':
      return m.agents_trace_step_type_guardrail();
    case 'error':
      return m.agents_trace_step_type_error();
    default: {
      const _exhaustive: never = stepType;
      return _exhaustive;
    }
  }
}

function extractStepSkills(input: Readonly<Record<string, unknown>>): string[] {
  const raw = input['skills'];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

const EMPTY_APPROVALS: readonly ToolApprovalItem[] = [];

export function LiveTracePanel({
  run,
  steps,
  subAgentSpans,
  selectedSpanId,
  toolApprovals = EMPTY_APPROVALS,
  onApprovalResolved,
}: LiveTracePanelProps) {
  const [expandedSpans, setExpandedSpans] = useState<Readonly<Record<string, boolean>>>({});

  const totalTokens = steps.reduce((sum, step) => sum + step.token_count, 0);
  const totalLatencyMs = steps.reduce((sum, step) => sum + step.latency_ms, 0);

  function toggleSpan(spanId: string): void {
    setExpandedSpans((prev) => ({
      ...prev,
      [spanId]: !(prev[spanId] ?? false),
    }));
  }

  return (
    <Card className="flex flex-col">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{m.agents_trace_heading()}</CardTitle>
          {run ? (
            <Badge variant={runStatusVariant(run.status)} dot>
              {runStatusLabel(run.status)}
            </Badge>
          ) : null}
        </div>
        <CardDescription>{m.agents_trace_description()}</CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        {run === undefined ? (
          <Empty>
            <EmptyTitle>{m.agents_trace_empty_title()}</EmptyTitle>
            <EmptyDescription>{m.agents_trace_empty_description()}</EmptyDescription>
          </Empty>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="outline">
                {m.agents_trace_hops_counter({ used: run.hop_count, max: run.max_hops })}
              </Badge>
              <Badge variant="outline">
                {m.agents_trace_steps_counter({ used: run.step_count, max: run.max_steps })}
              </Badge>
              <Badge variant="secondary">
                {m.agents_trace_tokens_counter({ tokens: totalTokens })}
              </Badge>
              <Badge variant="secondary">{m.agents_trace_latency_ms({ ms: totalLatencyMs })}</Badge>
            </div>

            {run.active_skill_handles.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted-foreground text-xs font-medium">
                  {m.agents_trace_active_skills_label()}
                </span>
                {run.active_skill_handles.map((handle) => (
                  <Badge key={handle} variant="default" className="font-mono text-xs">
                    /{handle}
                  </Badge>
                ))}
              </div>
            ) : null}

            {run.error_message !== '' ? (
              <p className="text-destructive bg-destructive/5 border-destructive/30 rounded-lg border px-3 py-2 text-xs">
                {run.error_message}
              </p>
            ) : null}

            <Separator />

            <section aria-labelledby="sub-agent-tree-heading" className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 id="sub-agent-tree-heading" className="text-sm font-semibold">
                  {m.agents_trace_subagents_heading()}
                </h3>
                <Badge variant="secondary">
                  {m.agents_trace_subagents_count({ count: subAgentSpans.length })}
                </Badge>
              </div>

              {subAgentSpans.length === 0 ? (
                <p className="text-muted-foreground text-xs">{m.agents_trace_subagents_empty()}</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {subAgentSpans.map((span) => {
                    const isSelected = selectedSpanId === span.id;
                    const expanded = expandedSpans[span.id] ?? isSelected;
                    return (
                      <li
                        key={span.id}
                        className={`flex list-none flex-col gap-2 rounded-xl border p-3 ${
                          isSelected ? 'border-primary bg-primary/5' : 'border-border/70'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold">{span.label}</p>
                            {span.parent_agent_handle ? (
                              <p className="text-muted-foreground font-mono text-xs">
                                {m.agents_trace_subagent_parent({
                                  handle: span.parent_agent_handle,
                                })}
                              </p>
                            ) : null}
                          </div>
                          <Badge variant={spanStatusVariant(span.status)} dot>
                            {spanStatusLabel(span.status)}
                          </Badge>
                        </div>

                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          aria-expanded={expanded}
                          onClick={() => toggleSpan(span.id)}
                          className="h-7 justify-between px-2 text-xs"
                        >
                          <span>
                            {expanded
                              ? m.agents_trace_subagent_collapse()
                              : m.agents_trace_subagent_expand()}
                          </span>
                          <ChevronDownIcon
                            className={`transition-transform ${expanded ? 'rotate-180' : ''}`}
                          />
                        </Button>

                        {expanded ? (
                          <div className="bg-muted/30 flex flex-col gap-2 rounded-lg p-2.5 text-xs">
                            <div>
                              <p className="text-muted-foreground font-medium">
                                {m.agents_trace_subagent_task_label()}
                              </p>
                              <p className="leading-relaxed">{span.task}</p>
                            </div>
                            {span.result_text !== '' ? (
                              <div>
                                <p className="text-muted-foreground font-medium">
                                  {m.agents_trace_subagent_output_label()}
                                </p>
                                <p className="leading-relaxed">{span.result_text}</p>
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <Separator />

            <section aria-labelledby="tool-approvals-heading" className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 id="tool-approvals-heading" className="text-sm font-semibold">
                  {m.agents_approval_section_heading()}
                </h3>
                <Badge variant="secondary">
                  {m.agents_approval_section_count({ count: toolApprovals.length })}
                </Badge>
              </div>

              {toolApprovals.length === 0 ? (
                <p className="text-muted-foreground text-xs">{m.agents_approval_section_empty()}</p>
              ) : (
                <div className="flex flex-col gap-2">
                  {toolApprovals.map((approval) => (
                    <ToolApprovalCard
                      key={approval.id}
                      approval={approval}
                      onResolved={onApprovalResolved}
                    />
                  ))}
                </div>
              )}
            </section>

            <Separator />

            <section aria-labelledby="execution-steps-heading" className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 id="execution-steps-heading" className="text-sm font-semibold">
                  {m.agents_trace_steps_heading()}
                </h3>
                <Badge variant="secondary">
                  {m.agents_trace_steps_count({ count: steps.length })}
                </Badge>
              </div>

              {steps.length === 0 ? (
                <p className="text-muted-foreground text-xs">{m.agents_trace_steps_empty()}</p>
              ) : (
                <ol className="flex max-h-72 flex-col gap-2 overflow-y-auto">
                  {steps.map((step) => {
                    const stepSkills = extractStepSkills(step.input);
                    const blockedBySkillScope = step.output['blocked_by_skill_scope'] === true;
                    const hasInput = Object.keys(step.input).length > 0;
                    const hasOutput = Object.keys(step.output).length > 0;
                    return (
                      <li
                        key={step.id}
                        className="border-border/70 flex list-none flex-col gap-1.5 rounded-xl border p-2.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-muted-foreground font-mono">
                              {m.agents_trace_step_sequence({ seq: step.sequence + 1 })}
                            </span>
                            <Badge
                              variant={
                                step.step_type === 'guardrail' || blockedBySkillScope
                                  ? 'destructive'
                                  : 'secondary'
                              }
                            >
                              {stepTypeLabel(step.step_type)}
                            </Badge>
                            {step.agent_handle ? (
                              <span className="font-mono font-medium">@{step.agent_handle}</span>
                            ) : null}
                            {step.target_agent_handle ? (
                              <span className="text-muted-foreground font-mono">
                                {m.agents_chat_target_badge({ handle: step.target_agent_handle })}
                              </span>
                            ) : null}
                            {step.tool_name !== '' && step.step_type !== 'handoff' ? (
                              <span className="text-muted-foreground font-mono">
                                {step.tool_name}
                              </span>
                            ) : null}
                          </div>
                          <div className="text-muted-foreground flex items-center gap-2 font-mono">
                            <span>{m.agents_trace_latency_ms({ ms: step.latency_ms })}</span>
                            {step.token_count > 0 ? (
                              <span>
                                {m.agents_trace_tokens_counter({ tokens: step.token_count })}
                              </span>
                            ) : null}
                          </div>
                        </div>
                        {stepSkills.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1">
                            {stepSkills.map((skillHandle) => (
                              <Badge
                                key={skillHandle}
                                variant="outline"
                                className="font-mono text-xs"
                              >
                                /{skillHandle}
                              </Badge>
                            ))}
                          </div>
                        ) : null}
                        {blockedBySkillScope && step.tool_name !== '' ? (
                          <p className="text-destructive text-xs">
                            {m.agents_trace_step_tool_blocked({ tool: step.tool_name })}
                          </p>
                        ) : null}
                        {hasInput || hasOutput ? (
                          <details className="border-border/60 bg-muted/20 mt-0.5 rounded-lg border px-2.5 py-1.5">
                            <summary className="text-muted-foreground cursor-pointer font-medium select-none">
                              {m.agents_trace_step_io_summary()}
                            </summary>
                            <div className="mt-2 flex flex-col gap-2">
                              {hasInput ? (
                                <div className="flex flex-col gap-1">
                                  <span className="text-muted-foreground font-medium">
                                    {m.agents_trace_step_input_label()}
                                  </span>
                                  <pre className="bg-background/80 border-border/60 max-h-36 overflow-auto rounded-md border p-2 font-mono text-xs leading-relaxed">
                                    {JSON.stringify(step.input, null, 2)}
                                  </pre>
                                </div>
                              ) : null}
                              {hasOutput ? (
                                <div className="flex flex-col gap-1">
                                  <span className="text-muted-foreground font-medium">
                                    {m.agents_trace_step_output_label()}
                                  </span>
                                  <pre className="bg-background/80 border-border/60 max-h-36 overflow-auto rounded-md border p-2 font-mono text-xs leading-relaxed">
                                    {JSON.stringify(step.output, null, 2)}
                                  </pre>
                                </div>
                              ) : null}
                            </div>
                          </details>
                        ) : null}
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          </>
        )}
      </CardContent>
    </Card>
  );
}
