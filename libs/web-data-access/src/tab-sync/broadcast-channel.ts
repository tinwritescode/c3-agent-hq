/** Minimal cross-tab messaging transport, backed by the browser's `BroadcastChannel`. */
export interface TabBroadcastChannel {
  publish(message: unknown): void;
  subscribe(listener: (message: unknown) => void): () => void;
  close(): void;
}

const NOOP_CHANNEL: TabBroadcastChannel = {
  publish: () => {},
  subscribe: () => () => {},
  close: () => {},
};

/**
 * Opens a same-origin `BroadcastChannel` for tab-to-tab sync. Degrades to a no-op during SSR or
 * when `BroadcastChannel` is unavailable, and swallows clone/closed-channel errors on send.
 */
export function createBroadcastChannel(name: string): TabBroadcastChannel {
  if (typeof BroadcastChannel === 'undefined') {
    return NOOP_CHANNEL;
  }
  const channel = new BroadcastChannel(name);
  return {
    publish(message: unknown): void {
      try {
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel is same-origin and accepts a single argument
        channel.postMessage(message);
      } catch {
        // Ignore DataCloneError on non-cloneable query payloads or sends after close.
      }
    },
    subscribe(listener: (message: unknown) => void): () => void {
      const handleMessage = (event: MessageEvent<unknown>): void => {
        listener(event.data);
      };
      channel.addEventListener('message', handleMessage);
      return () => {
        channel.removeEventListener('message', handleMessage);
      };
    },
    close(): void {
      channel.close();
    },
  };
}
