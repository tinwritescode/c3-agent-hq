import {
  type AgentRunEventDto,
  type AgentRunResponseDto,
  type AgentThreadDetailResponseDto,
  getAgentRun,
  streamAgentRunEvents,
} from '@c3/api-contract';
import { zAgentRunEventDto } from '@c3/api-contract/zod';
import { useApiClient } from '@c3/web-data-access/api-client';
import { useEffect, useReducer, useRef } from 'react';

import { formatAgentHqError, type FormattedAgentHqError } from './agent-hq-error';

export type AgentMessageItem = AgentThreadDetailResponseDto['messages'][number];
export type AgentRunStepItem = AgentThreadDetailResponseDto['steps'][number];
export type SubAgentSpanItem = AgentThreadDetailResponseDto['sub_agent_spans'][number];
export type ToolApprovalItem = AgentThreadDetailResponseDto['tool_approvals'][number];

export type AgentLivePhase = Extract<AgentRunEventDto, { type: 'agent_state' }>['state'];

export interface AgentLiveStatus {
  readonly state: AgentLivePhase;
  readonly detail: string;
}

export interface AgentLiveHandoff {
  readonly fromHandle: string;
  readonly toHandle: string;
  readonly reason: string;
  readonly hopCount: number;
}

export type AgentLiveToolCallStatus = Extract<AgentRunEventDto, { type: 'tool_call' }>['status'];
export type AgentLiveConnectorKind = 'c3_workspace' | 'mcp_http' | 'http_webhook';

export interface AgentLiveToolCall {
  readonly agentHandle: string;
  readonly connectorSlug: string;
  readonly connectorKind?: AgentLiveConnectorKind | undefined;
  readonly toolName: string;
  readonly status: AgentLiveToolCallStatus;
  readonly summary: string;
}

export interface StreamingDraftMessage {
  readonly messageId: string;
  readonly agentHandle: string;
  readonly content: string;
}

/**
 * Clean camelCase live snapshot of an Agent Run exposed to Mission Chat, Live Trace,
 * and downstream Pixel Agent HQ Canvas (#6).
 */
export interface AgentLiveSnapshot {
  readonly run: AgentRunResponseDto | undefined;
  readonly isStreaming: boolean;
  readonly streamError: FormattedAgentHqError | undefined;
  readonly activeAgentHandle: string | undefined;
  readonly agentStates: Readonly<Record<string, AgentLiveStatus>>;
  readonly activeHandoff: AgentLiveHandoff | undefined;
  readonly activeToolCall: AgentLiveToolCall | undefined;
  readonly streamingMessage: StreamingDraftMessage | undefined;
  readonly messages: readonly AgentMessageItem[];
  readonly steps: readonly AgentRunStepItem[];
  readonly subAgentSpans: readonly SubAgentSpanItem[];
  readonly toolApprovals: readonly ToolApprovalItem[];
}

interface StreamReducerState extends AgentLiveSnapshot {
  readonly boundThreadId: string | undefined;
  readonly boundRunId: string | undefined;
}

type ParsedAgentRunEvent = ReturnType<typeof zAgentRunEventDto.parse>;

type StreamAction =
  | {
      readonly type: 'hydrate_thread';
      readonly threadId: string | undefined;
      readonly detail: AgentThreadDetailResponseDto | undefined;
    }
  | {
      readonly type: 'optimistic_start';
      readonly run: AgentRunResponseDto;
      readonly ownerMessage: AgentMessageItem;
    }
  | {
      readonly type: 'run_updated';
      readonly run: AgentRunResponseDto;
    }
  | {
      readonly type: 'approval_resolved_local';
      readonly approval: ToolApprovalItem;
    }
  | {
      readonly type: 'stream_open';
      readonly runId: string;
    }
  | {
      readonly type: 'event';
      readonly event: ParsedAgentRunEvent;
    }
  | {
      readonly type: 'hydrate_run';
      readonly run: AgentRunResponseDto;
      readonly messages: readonly AgentMessageItem[];
      readonly steps: readonly AgentRunStepItem[];
      readonly subAgentSpans: readonly SubAgentSpanItem[];
      readonly toolApprovals: readonly ToolApprovalItem[];
    }
  | {
      readonly type: 'stream_closed';
      readonly error?: FormattedAgentHqError | undefined;
    };

function isTerminalStatus(status: AgentRunResponseDto['status'] | undefined): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}

function upsertById<T extends { readonly id: string }>(items: readonly T[], next: T): T[] {
  const index = items.findIndex((item) => item.id === next.id);
  if (index === -1) {
    return [...items, next];
  }
  const copy = [...items];
  copy[index] = next;
  return copy;
}

function mergeById<T extends { readonly id: string }>(
  existing: readonly T[],
  incoming: readonly T[],
): T[] {
  let result = [...existing];
  for (const item of incoming) {
    result = upsertById(result, item);
  }
  return result;
}

function emptyState(): StreamReducerState {
  return {
    boundThreadId: undefined,
    boundRunId: undefined,
    run: undefined,
    isStreaming: false,
    streamError: undefined,
    activeAgentHandle: undefined,
    agentStates: {},
    activeHandoff: undefined,
    activeToolCall: undefined,
    streamingMessage: undefined,
    messages: [],
    steps: [],
    subAgentSpans: [],
    toolApprovals: [],
  };
}

function applyRunEvent(state: StreamReducerState, event: ParsedAgentRunEvent): StreamReducerState {
  switch (event.type) {
    case 'run_started':
      return {
        ...state,
        isStreaming: true,
        streamError: undefined,
        activeAgentHandle: event.root_agent_handle,
        agentStates: {
          ...state.agentStates,
          [event.root_agent_handle]: { state: 'thinking', detail: '' },
        },
        run: state.run
          ? {
              ...state.run,
              status: 'running',
              max_hops: event.max_hops,
              max_steps: event.max_steps,
              active_skill_handles: event.active_skill_handles,
            }
          : state.run,
      };
    case 'agent_state':
      return {
        ...state,
        activeAgentHandle: event.agent_handle,
        agentStates: {
          ...state.agentStates,
          [event.agent_handle]: { state: event.state, detail: event.detail },
        },
      };
    case 'token_delta': {
      const sameDraft =
        state.streamingMessage !== undefined &&
        state.streamingMessage.messageId === event.message_id;
      const nextContent = sameDraft
        ? `${state.streamingMessage.content}${event.delta}`
        : event.delta;
      return {
        ...state,
        activeAgentHandle: event.agent_handle,
        streamingMessage: {
          messageId: event.message_id,
          agentHandle: event.agent_handle,
          content: nextContent,
        },
      };
    }
    case 'message_created': {
      const clearsDraft =
        state.streamingMessage !== undefined &&
        state.streamingMessage.messageId === event.message.id;
      return {
        ...state,
        messages: upsertById(state.messages, event.message),
        streamingMessage: clearsDraft ? undefined : state.streamingMessage,
      };
    }
    case 'handoff':
      return {
        ...state,
        activeAgentHandle: event.to_agent_handle,
        activeHandoff: {
          fromHandle: event.from_agent_handle,
          toHandle: event.to_agent_handle,
          reason: event.reason,
          hopCount: event.hop_count,
        },
        run: state.run ? { ...state.run, hop_count: event.hop_count } : state.run,
      };
    case 'sub_agent_spawned':
    case 'sub_agent_updated':
      return {
        ...state,
        subAgentSpans: upsertById(state.subAgentSpans, event.span),
      };
    case 'step_recorded': {
      const nextSteps = upsertById(state.steps, event.step).toSorted(
        (a, b) => a.sequence - b.sequence,
      );
      const turnCount = nextSteps.filter((step) => step.step_type === 'agent_turn').length;
      return {
        ...state,
        steps: nextSteps,
        run:
          state.run && event.step.step_type === 'agent_turn'
            ? { ...state.run, step_count: Math.max(state.run.step_count, turnCount) }
            : state.run,
      };
    }
    case 'tool_call':
      return {
        ...state,
        activeAgentHandle: event.agent_handle,
        activeToolCall:
          event.status === 'running' || event.status === 'awaiting_approval'
            ? {
                agentHandle: event.agent_handle,
                connectorSlug: event.connector_slug,
                ...(event.connector_kind !== undefined
                  ? { connectorKind: event.connector_kind }
                  : {}),
                toolName: event.tool_name,
                status: event.status,
                summary: event.summary,
              }
            : undefined,
      };
    case 'approval_requested':
      return {
        ...state,
        toolApprovals: upsertById(state.toolApprovals, event.approval),
        run: state.run ? { ...state.run, status: 'awaiting_approval' } : state.run,
      };
    case 'approval_resolved':
      return {
        ...state,
        toolApprovals: upsertById(state.toolApprovals, event.approval),
        run:
          state.run && state.run.status === 'awaiting_approval'
            ? { ...state.run, status: 'running' }
            : state.run,
      };
    case 'run_completed':
      return {
        ...state,
        run: event.run,
        isStreaming: false,
        streamingMessage: undefined,
        activeHandoff: undefined,
        activeToolCall: undefined,
      };
    case 'run_cancelled':
      return {
        ...state,
        run: event.run,
        isStreaming: false,
        streamingMessage: undefined,
        activeHandoff: undefined,
        activeToolCall: undefined,
      };
    case 'run_failed':
      return {
        ...state,
        run: event.run,
        isStreaming: false,
        streamingMessage: undefined,
        activeHandoff: undefined,
        activeToolCall: undefined,
      };
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
}

function streamReducer(state: StreamReducerState, action: StreamAction): StreamReducerState {
  switch (action.type) {
    case 'hydrate_thread': {
      if (action.threadId === undefined || action.detail === undefined) {
        return emptyState();
      }
      const latestRun = action.detail.runs[0];
      const sameThread = state.boundThreadId === action.threadId;
      // Avoid overwriting live SSE frames while actively streaming the same non-terminal run.
      if (
        sameThread &&
        state.isStreaming &&
        state.boundRunId !== undefined &&
        (latestRun === undefined ||
          (latestRun.id === state.boundRunId && !isTerminalStatus(latestRun.status)))
      ) {
        return {
          ...state,
          messages: mergeById(action.detail.messages, state.messages),
        };
      }
      return {
        boundThreadId: action.threadId,
        boundRunId: latestRun?.id,
        run: latestRun,
        isStreaming: false,
        streamError: undefined,
        activeAgentHandle: undefined,
        agentStates: {},
        activeHandoff: undefined,
        activeToolCall: undefined,
        streamingMessage: undefined,
        messages: action.detail.messages,
        steps: action.detail.steps,
        subAgentSpans: action.detail.sub_agent_spans,
        toolApprovals: action.detail.tool_approvals,
      };
    }
    case 'optimistic_start':
      return {
        ...state,
        boundThreadId: action.run.thread_id,
        boundRunId: action.run.id,
        run: action.run,
        isStreaming: true,
        streamError: undefined,
        activeAgentHandle: action.ownerMessage.target_agent_handle ?? undefined,
        agentStates: {},
        activeHandoff: undefined,
        activeToolCall: undefined,
        streamingMessage: undefined,
        messages: upsertById(state.messages, action.ownerMessage),
        steps: [],
        subAgentSpans: [],
        toolApprovals: [],
      };
    case 'run_updated': {
      const terminal = isTerminalStatus(action.run.status);
      return {
        ...state,
        run: action.run,
        isStreaming: terminal ? false : state.isStreaming,
        streamingMessage: terminal ? undefined : state.streamingMessage,
        activeHandoff: terminal ? undefined : state.activeHandoff,
        activeToolCall: terminal ? undefined : state.activeToolCall,
      };
    }
    case 'approval_resolved_local':
      return {
        ...state,
        toolApprovals: upsertById(state.toolApprovals, action.approval),
        run:
          state.run && state.run.status === 'awaiting_approval'
            ? { ...state.run, status: 'running' }
            : state.run,
      };
    case 'stream_open':
      return {
        ...state,
        boundRunId: action.runId,
        isStreaming: true,
        streamError: undefined,
      };
    case 'event':
      return applyRunEvent(state, action.event);
    case 'hydrate_run':
      return {
        ...state,
        boundRunId: action.run.id,
        run: action.run,
        isStreaming: !isTerminalStatus(action.run.status),
        streamingMessage: isTerminalStatus(action.run.status) ? undefined : state.streamingMessage,
        messages: mergeById(state.messages, action.messages),
        steps: action.steps,
        subAgentSpans: action.subAgentSpans,
        toolApprovals: action.toolApprovals,
      };
    case 'stream_closed':
      return {
        ...state,
        isStreaming: false,
        streamError: action.error,
      };
    default: {
      const _exhaustive: never = action;
      return _exhaustive;
    }
  }
}

export interface UseAgentRunStreamOptions {
  readonly threadId: string | undefined;
  readonly threadDetail: AgentThreadDetailResponseDto | undefined;
  readonly activeRunId: string | undefined;
  readonly onRunSettled?: ((runId: string) => void) | undefined;
}

export interface UseAgentRunStreamResult extends AgentLiveSnapshot {
  readonly recordRunStarted: (run: AgentRunResponseDto, ownerMessage: AgentMessageItem) => void;
  readonly recordRunUpdated: (run: AgentRunResponseDto) => void;
  readonly recordApprovalResolved: (approval: ToolApprovalItem) => void;
}

/**
 * Subscribes to `GET /api/v1/agent-runs/:runId/events` through the generated `@c3/api-contract`
 * SSE SDK, validates frames with `zAgentRunEventDto`, hydrates cleanly from `GET /api/v1/agent-runs/:runId`
 * on reconnect/reload, and aborts cleanly on unmount or thread switch.
 */
export function useAgentRunStream({
  threadId,
  threadDetail,
  activeRunId,
  onRunSettled,
}: UseAgentRunStreamOptions): UseAgentRunStreamResult {
  const client = useApiClient();
  const [state, dispatch] = useReducer(streamReducer, undefined, emptyState);
  const onRunSettledRef = useRef(onRunSettled);
  useEffect(() => {
    onRunSettledRef.current = onRunSettled;
  }, [onRunSettled]);

  useEffect(() => {
    dispatch({
      type: 'hydrate_thread',
      threadId,
      detail: threadDetail,
    });
  }, [threadId, threadDetail]);

  useEffect(() => {
    if (activeRunId === undefined) {
      return undefined;
    }

    const controller = new AbortController();
    dispatch({ type: 'stream_open', runId: activeRunId });

    const consume = async (): Promise<void> => {
      let sawTerminal = false;
      try {
        const { stream } = await streamAgentRunEvents({
          client,
          path: { runId: activeRunId },
          signal: controller.signal,
          sseMaxRetryAttempts: 1,
          headers: { Accept: 'text/event-stream' },
        });

        for await (const rawEvent of stream) {
          if (controller.signal.aborted) {
            break;
          }
          const parsed = zAgentRunEventDto.safeParse(rawEvent);
          if (!parsed.success) {
            continue;
          }
          const event = parsed.data;
          dispatch({ type: 'event', event });
          if (
            event.type === 'run_completed' ||
            event.type === 'run_cancelled' ||
            event.type === 'run_failed'
          ) {
            sawTerminal = true;
            onRunSettledRef.current?.(activeRunId);
            break;
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          dispatch({ type: 'stream_closed', error: formatAgentHqError(err) });
        }
      }

      if (!controller.signal.aborted && !sawTerminal) {
        // Hydrate from persisted run state on reconnect or early stream termination.
        try {
          const hydrated = await getAgentRun({
            client,
            path: { runId: activeRunId },
            signal: controller.signal,
            throwOnError: true,
          });
          if (!controller.signal.aborted) {
            dispatch({
              type: 'hydrate_run',
              run: hydrated.data.run,
              messages: hydrated.data.messages,
              steps: hydrated.data.steps,
              subAgentSpans: hydrated.data.sub_agent_spans,
              toolApprovals: hydrated.data.tool_approvals,
            });
            if (isTerminalStatus(hydrated.data.run.status)) {
              onRunSettledRef.current?.(activeRunId);
            }
          }
        } catch {
          if (!controller.signal.aborted) {
            dispatch({ type: 'stream_closed' });
          }
        }
      }
    };

    void consume();

    return () => {
      controller.abort();
    };
  }, [client, activeRunId]);

  const recordRunStarted = (run: AgentRunResponseDto, ownerMessage: AgentMessageItem): void => {
    dispatch({ type: 'optimistic_start', run, ownerMessage });
  };

  const recordRunUpdated = (run: AgentRunResponseDto): void => {
    dispatch({ type: 'run_updated', run });
  };

  const recordApprovalResolved = (approval: ToolApprovalItem): void => {
    dispatch({ type: 'approval_resolved_local', approval });
  };

  return {
    run: state.run,
    isStreaming: state.isStreaming,
    streamError: state.streamError,
    activeAgentHandle: state.activeAgentHandle,
    agentStates: state.agentStates,
    activeHandoff: state.activeHandoff,
    activeToolCall: state.activeToolCall,
    streamingMessage: state.streamingMessage,
    messages: state.messages,
    steps: state.steps,
    subAgentSpans: state.subAgentSpans,
    toolApprovals: state.toolApprovals,
    recordRunStarted,
    recordRunUpdated,
    recordApprovalResolved,
  };
}
