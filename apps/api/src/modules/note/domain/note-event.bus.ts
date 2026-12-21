import type { NoteEvent } from './note-event';
import type { OwnerId } from './note.model';

export const NOTE_EVENT_BUS_TOKEN = Symbol('NOTE_EVENT_BUS_TOKEN');

export type NoteEventListener = (event: NoteEvent) => void;

export interface NoteEventSubscriptionHandlers {
  readonly onEvent: NoteEventListener;
  readonly onClose?: (() => void) | undefined;
}

/** Write-side domain port used by services to broadcast live Note Events for one Owner. */
export interface NoteEventPublisher {
  publish(event: NoteEvent): void;
}

/** Read-side domain port used by SSE endpoints to subscribe a single Owner's stream. */
export interface NoteEventSubscriber {
  subscribe(ownerId: OwnerId, handlers: NoteEventSubscriptionHandlers): () => void;
  closeAll(): void;
}

export interface NoteEventBus extends NoteEventPublisher, NoteEventSubscriber {}

interface SubscriptionEntry {
  readonly onEvent: NoteEventListener;
  readonly onClose?: (() => void) | undefined;
}

/**
 * In-process Owner-scoped Note Event bus.
 * Keeps no replay store (ADR 0009): events are delivered only to active connections
 * belonging to `event.ownerId`, and reconnecting clients invalidate their query cache.
 */
export class InMemoryNoteEventBus implements NoteEventBus {
  private readonly subscriptionsByOwner = new Map<OwnerId, Set<SubscriptionEntry>>();

  publish(event: NoteEvent): void {
    const subscribers = this.subscriptionsByOwner.get(event.ownerId);
    if (!subscribers || subscribers.size === 0) {
      return;
    }

    for (const entry of Array.from(subscribers)) {
      try {
        entry.onEvent(event);
      } catch {
        // Isolate subscriber write failures so one broken stream never blocks sibling devices
        // or aborts the originating Note mutation.
      }
    }
  }

  subscribe(ownerId: OwnerId, handlers: NoteEventSubscriptionHandlers): () => void {
    const entry: SubscriptionEntry = {
      onEvent: handlers.onEvent,
      onClose: handlers.onClose,
    };

    let subscribers = this.subscriptionsByOwner.get(ownerId);
    if (!subscribers) {
      subscribers = new Set();
      this.subscriptionsByOwner.set(ownerId, subscribers);
    }
    subscribers.add(entry);

    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;
      const current = this.subscriptionsByOwner.get(ownerId);
      if (!current) {
        return;
      }
      current.delete(entry);
      if (current.size === 0) {
        this.subscriptionsByOwner.delete(ownerId);
      }
    };
  }

  closeAll(): void {
    const entries: SubscriptionEntry[] = [];
    for (const subscribers of this.subscriptionsByOwner.values()) {
      for (const entry of subscribers) {
        entries.push(entry);
      }
    }
    this.subscriptionsByOwner.clear();

    for (const entry of entries) {
      try {
        entry.onClose?.();
      } catch {
        // Ignore individual close failures during shutdown.
      }
    }
  }

  /** Helper for unit tests inspecting active subscriptions for an Owner. */
  subscriberCount(ownerId?: OwnerId): number {
    if (ownerId !== undefined) {
      return this.subscriptionsByOwner.get(ownerId)?.size ?? 0;
    }
    let total = 0;
    for (const subscribers of this.subscriptionsByOwner.values()) {
      total += subscribers.size;
    }
    return total;
  }
}
