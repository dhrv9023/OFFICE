/*
 * Messages between tabs of the same workspace (Phase 2.2). Framework-free.
 *
 * Two kinds of message, never data: "a new revision was saved" (other tabs then
 * read it from IndexedDB through the normal validation) and "please stop run X"
 * (only the tab executing it acts). A tab never trusts a message for anything
 * else: the disk copy and the employee's lock decide.
 */

export type TabMessage =
  | { readonly type: 'saved'; readonly revision: number }
  | { readonly type: 'cancel'; readonly runId: string };

const NAME = 'project-hq';

const channel: BroadcastChannel | null =
  typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(NAME);

export const tabChannel = {
  /** Whether messages reach other tabs (false: fall back to checking on focus and a timer). */
  available: channel !== null,
  post(message: TabMessage): void {
    channel?.postMessage(message);
  },
  listen(listener: (message: TabMessage) => void): () => void {
    if (!channel) return () => undefined;
    const handler = (event: MessageEvent) => {
      const data = event.data as Partial<TabMessage> | null;
      if (data?.type === 'saved' && typeof data.revision === 'number') listener(data as TabMessage);
      if (data?.type === 'cancel' && typeof data.runId === 'string') listener(data as TabMessage);
    };
    channel.addEventListener('message', handler);
    return () => {
      channel.removeEventListener('message', handler);
    };
  },
};
