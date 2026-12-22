import type { OwnerId } from '../../note/domain/note.model';

import {
  type AgentRunEvent,
  type AgentRunId,
  isTerminalAgentRunEvent,
} from './agent-orchestration.model';

export interface AgentRunEventSubscriber {
  readonly onEvent: (event: AgentRunEvent) => void;
  readonly onClose?: (() => void) | undefined;
}

export interface AgentRunEventBus {
  publish(ownerId: OwnerId, runId: AgentRunId, event: AgentRunEvent): void;
  getBufferedEvents(ownerId: OwnerId, runId: AgentRunId, afterSeq?: number): AgentRunEvent[];
  subscribe(ownerId: OwnerId, runId: AgentRunId, subscriber: AgentRunEventSubscriber): () => void;
  closeRun(runId: AgentRunId): void;
  closeAll(): void;
}

export const AGENT_RUN_EVENT_BUS_TOKEN = Symbol('AGENT_RUN_EVENT_BUS');

const MAX_BUFFERED_EVENTS_PER_RUN = 600;
const MAX_RETAINED_TERMINAL_RUNS = 128;

interface RunChannel {
  readonly ownerId: OwnerId;
  readonly subscribers: Set<AgentRunEventSubscriber>;
  readonly events: AgentRunEvent[];
  terminal: boolean;
}

/**
 * In-memory Owner-scoped pub/sub + bounded event replay buffer per Agent Run.
 * Replays buffered events to SSE clients connecting shortly after run creation so
 * fast mock runs or reconnecting browsers never miss early frames.
 */
export class InMemoryAgentRunEventBus implements AgentRunEventBus {
  private readonly channels = new Map<AgentRunId, RunChannel>();
  private readonly terminalOrder: AgentRunId[] = [];

  publish(ownerId: OwnerId, runId: AgentRunId, event: AgentRunEvent): void {
    let channel = this.channels.get(runId);
    if (!channel) {
      channel = {
        ownerId,
        subscribers: new Set<AgentRunEventSubscriber>(),
        events: [],
        terminal: false,
      };
      this.channels.set(runId, channel);
    }
    if (channel.ownerId !== ownerId) {
      return;
    }

    if (channel.events.length >= MAX_BUFFERED_EVENTS_PER_RUN) {
      // Keep the earliest run_started event and drop oldest token_delta if buffer saturates.
      const dropIndex = channel.events.findIndex((e, idx) => idx > 0 && e.type === 'token_delta');
      if (dropIndex >= 0) {
        channel.events.splice(dropIndex, 1);
      } else {
        channel.events.shift();
      }
    }
    channel.events.push(event);

    const terminal = isTerminalAgentRunEvent(event);
    if (terminal) {
      channel.terminal = true;
      this.recordTerminalRun(runId);
    }

    for (const subscriber of channel.subscribers) {
      try {
        subscriber.onEvent(event);
        if (terminal) {
          subscriber.onClose?.();
        }
      } catch {
        channel.subscribers.delete(subscriber);
      }
    }

    if (terminal) {
      channel.subscribers.clear();
    }
  }

  getBufferedEvents(ownerId: OwnerId, runId: AgentRunId, afterSeq = 0): AgentRunEvent[] {
    const channel = this.channels.get(runId);
    if (channel?.ownerId !== ownerId) {
      return [];
    }
    return channel.events.filter((event) => event.seq > afterSeq);
  }

  subscribe(ownerId: OwnerId, runId: AgentRunId, subscriber: AgentRunEventSubscriber): () => void {
    let channel = this.channels.get(runId);
    if (!channel) {
      channel = {
        ownerId,
        subscribers: new Set<AgentRunEventSubscriber>(),
        events: [],
        terminal: false,
      };
      this.channels.set(runId, channel);
    }
    if (channel.ownerId !== ownerId) {
      return () => {};
    }
    if (channel.terminal) {
      return () => {};
    }
    channel.subscribers.add(subscriber);
    return () => {
      channel?.subscribers.delete(subscriber);
    };
  }

  closeRun(runId: AgentRunId): void {
    const channel = this.channels.get(runId);
    if (!channel) {
      return;
    }
    for (const subscriber of channel.subscribers) {
      try {
        subscriber.onClose?.();
      } catch {
        // Ignore subscriber teardown errors.
      }
    }
    channel.subscribers.clear();
  }

  closeAll(): void {
    for (const runId of this.channels.keys()) {
      this.closeRun(runId);
    }
    this.channels.clear();
    this.terminalOrder.length = 0;
  }

  private recordTerminalRun(runId: AgentRunId): void {
    this.terminalOrder.push(runId);
    while (this.terminalOrder.length > MAX_RETAINED_TERMINAL_RUNS) {
      const oldest = this.terminalOrder.shift();
      if (oldest !== undefined) {
        const ch = this.channels.get(oldest);
        if (ch !== undefined && ch.subscribers.size === 0) {
          this.channels.delete(oldest);
        }
      }
    }
  }
}
