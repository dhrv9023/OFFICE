/*
 * Messages between tabs of the same workspace (Phase 2.2). Framework-free.
 *
 * Signals only, never data: "a new revision was saved", "these runs were written"
 * and "everything was replaced" (other tabs then read from IndexedDB through the
 * normal validation), and "please stop run X" (only the tab executing it acts). A tab never trusts a message for anything
 * else: the disk copy and the employee's lock decide.
 */

export type TabMessage =
  | { readonly type: 'saved'; readonly revision: number }
  | { readonly type: 'cancel'; readonly runId: string }
  /** Phase 2.3: these runs were written to the run store (read them from disk). */
  | { readonly type: 'runs'; readonly ids: readonly string[] }
  /** Phase 2.3: an import or reset replaced the workspace and every run. */
  | { readonly type: 'replaced' };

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
      if (
        data?.type === 'runs' &&
        Array.isArray(data.ids) &&
        data.ids.every((id) => typeof id === 'string')
      ) {
        listener(data as TabMessage);
      }
      if (data?.type === 'replaced') listener(data);
    };
    channel.addEventListener('message', handler);
    return () => {
      channel.removeEventListener('message', handler);
    };
  },
};
