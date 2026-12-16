import type { LockRequests, PageLifecycle } from '@/app/pausableLocks';

/*
 * Issue #24: the Web Locks of one browser with several PAGES, including what Chrome 158
 * does with a page kept in its history cache (docs/ISSUE_24_INVESTIGATION.md §7):
 *  - a frozen page keeps the locks it holds, and nothing it does can release them;
 *  - the next request for such a lock discards the frozen page. If nobody was waiting the
 *    lock is granted; if somebody was, the lock is free but its queue STALLS: nobody is
 *    served until a waiting request is withdrawn.
 * Frozen pages keep running their own code here (a test cannot stop it), which is the
 * harder case: whatever a stale page still tries must do no harm.
 */

interface Waiting {
  readonly page: FakePage;
  readonly start: () => void;
}
interface LockState {
  holder: FakePage | null;
  queue: Waiting[];
  stalled: boolean;
}

export interface FakePage {
  readonly manager: LockRequests;
  readonly lifecycle: PageLifecycle;
  /** Listeners registered now (leak checks). */
  listeners(): number;
  fire(type: string): void;
  /** Leaves by a full page load: `pagehide`, then frozen in the history cache. */
  putAway(): Promise<void>;
  /** Back: the same page again, as it was. */
  comeBack(): void;
}

const microtasks = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

export function fakeBrowserLocks() {
  const locks = new Map<string, LockState>();
  const frozen = new Set<FakePage>();
  const stateOf = (name: string): LockState => {
    const state = locks.get(name) ?? { holder: null, queue: [], stalled: false };
    locks.set(name, state);
    return state;
  };
  const serve = (state: LockState) => {
    if (state.holder || state.stalled) return;
    const next = state.queue.shift();
    if (next) {
      state.holder = next.page;
      next.start();
    }
  };
  /** A request reaches the browser: a frozen holder is discarded now. */
  const contend = (state: LockState) => {
    if (!state.holder || !frozen.has(state.holder)) return;
    state.holder = null;
    if (state.queue.length > 0) state.stalled = true;
  };

  function page(): FakePage {
    const listeners = new Map<string, Set<() => void>>();
    const manager: LockRequests = {
      request<T>(
        name: string,
        options: { ifAvailable?: boolean; signal?: AbortSignal },
        callback: (lock: unknown) => Promise<T>,
      ): Promise<T> {
        const state = stateOf(name);
        contend(state);
        const run = async () => {
          try {
            await Promise.resolve();
            return await callback({});
          } finally {
            // A frozen page's release never reaches the browser.
            if (state.holder === self && !frozen.has(self)) {
              state.holder = null;
              serve(state);
            }
          }
        };
        if (options.ifAvailable) {
          if (state.holder || state.queue.length > 0) return callback(null);
          state.holder = self;
          return run();
        }
        return new Promise<T>((resolve, reject) => {
          const { signal } = options;
          const reason = () =>
            signal?.reason instanceof DOMException
              ? signal.reason
              : new DOMException('Aborted', 'AbortError');
          if (signal?.aborted) {
            reject(reason());
            return;
          }
          const entry: Waiting = {
            page: self,
            start: () => {
              run().then(resolve, reject);
            },
          };
          signal?.addEventListener('abort', () => {
            const index = state.queue.indexOf(entry);
            if (index < 0) return;
            state.queue.splice(index, 1);
            reject(reason());
            state.stalled = false;
            serve(state);
          });
          state.queue.push(entry);
          serve(state);
        });
      },
    };
    const self: FakePage = {
      manager,
      lifecycle: {
        addEventListener(type, listener) {
          listeners.set(type, (listeners.get(type) ?? new Set()).add(listener));
        },
        removeEventListener(type, listener) {
          listeners.get(type)?.delete(listener);
        },
      },
      listeners: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
      fire(type) {
        for (const listener of [...(listeners.get(type) ?? [])]) listener();
      },
      async putAway() {
        self.fire('pagehide');
        await microtasks(); // what is settled at once still gets out
        frozen.add(self);
        self.fire('freeze');
      },
      comeBack() {
        frozen.delete(self);
        self.fire('resume');
        self.fire('pageshow');
      },
    };
    return self;
  }

  return {
    page,
    holder: (name: string) => stateOf(name).holder,
    pending: (name: string) => stateOf(name).queue.length,
    stalled: (name: string) => stateOf(name).stalled,
  };
}
