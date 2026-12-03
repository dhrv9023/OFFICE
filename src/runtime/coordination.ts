/*
 * Run coordination across browser tabs (Phase 2.2).
 *
 * Every tab runs its own agent runtime over its own copy of the workspace. To
 * keep them from executing the same run twice, an employee's runs are executed
 * only while holding that employee's EXCLUSIVE lock (one name per employee, so
 * "one active run per employee" also holds across tabs). Whoever holds the lock:
 *
 *   1. syncs its workspace with the copy on disk (another tab may have moved on),
 *   2. re-reads the run and acts only on what is actually there,
 *   3. releases the lock only after its writes are on disk.
 *
 * The runtime depends on this interface only. The browser implementation uses
 * the Web Locks API and a BroadcastChannel (app/agentCoordination.ts); the local
 * one below serves a single tab and the tests (which use several "tabs" sharing
 * one hub to exercise contention, hand-over and crashes).
 */

export type Exclusive<T> =
  { readonly acquired: true; readonly value: T } | { readonly acquired: false };

export interface RunCoordination {
  /**
   * Runs `fn` holding the employee's lock if it can be had now, or within
   * `waitMs` (user actions wait briefly for another tab's short checks; automatic
   * attempts never wait).
   */
  tryExclusive<T>(employeeId: string, fn: () => Promise<T>, waitMs?: number): Promise<Exclusive<T>>;
  /**
   * Queues for the employee's lock and runs `fn` holding it once it is free
   * (when the owner finishes, or when its tab closes or crashes). Returns a
   * function that withdraws the request if it has not been granted yet.
   */
  whenFree(employeeId: string, fn: () => Promise<void>): () => void;
  /**
   * Brings this tab up to date with disk for one employee: the business
   * workspace, and that employee's runs from the run store (Phase 2.3). False: do
   * not act on it.
   */
  sync(employeeId: string): Promise<boolean>;
  /** Resolves once this tab's changes are on disk; false if saving failed. */
  persisted(): Promise<boolean>;
  /** Asks the tab executing `runId` to stop it. */
  requestCancel(runId: string): void;
  onCancelRequest(listener: (runId: string) => void): () => void;
}

interface LockState {
  holder: string | null;
  queue: { tab: string; grant: () => void }[];
}

/**
 * In-process coordination. One hub = one "browser"; each `tab()` is a tab. Locks
 * are exclusive per name and handed to queued waiters in order; `crash(tab)`
 * releases everything a tab held and silences it, like closing it.
 */
export function createLocalCoordinationHub() {
  const locks = new Map<string, LockState>();
  const cancelListeners = new Map<string, Set<(runId: string) => void>>();
  const crashed = new Set<string>();
  let tabs = 0;

  const stateOf = (name: string): LockState => {
    let state = locks.get(name);
    if (!state) {
      state = { holder: null, queue: [] };
      locks.set(name, state);
    }
    return state;
  };
  const release = (name: string) => {
    const state = stateOf(name);
    state.holder = null;
    const next = state.queue.shift();
    if (next) next.grant();
  };

  function tab(
    options: {
      sync?: (employeeId: string) => Promise<boolean>;
      persisted?: () => Promise<boolean>;
    } = {},
  ) {
    tabs += 1;
    const id = `tab${String(tabs)}`;
    const listeners = new Set<(runId: string) => void>();
    cancelListeners.set(id, listeners);

    const hold = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
      try {
        return await fn();
      } finally {
        if (stateOf(name).holder === id) release(name);
      }
    };

    const coordination: RunCoordination = {
      async tryExclusive(employeeId, fn, waitMs = 0) {
        const name = `agent:${employeeId}`;
        const state = stateOf(name);
        if (crashed.has(id)) return { acquired: false };
        if (state.holder !== null) {
          if (waitMs <= 0) return { acquired: false };
          const granted = await new Promise<boolean>((resolve) => {
            const entry = {
              tab: id,
              grant: () => {
                clearTimeout(timer);
                resolve(true);
              },
            };
            const timer = setTimeout(() => {
              state.queue = state.queue.filter((item) => item !== entry);
              resolve(false);
            }, waitMs);
            state.queue.push(entry);
          });
          if (!granted) return { acquired: false };
        }
        state.holder = id;
        return { acquired: true, value: await hold(name, fn) };
      },
      whenFree(employeeId, fn) {
        const name = `agent:${employeeId}`;
        const state = stateOf(name);
        let withdrawn = false;
        const grant = () => {
          if (withdrawn || crashed.has(id)) {
            release(name);
            return;
          }
          state.holder = id;
          void hold(name, fn);
        };
        if (state.holder === null) grant();
        else state.queue.push({ tab: id, grant });
        return () => {
          withdrawn = true;
          state.queue = state.queue.filter((entry) => entry.grant !== grant);
        };
      },
      sync: options.sync ?? (() => Promise.resolve(!crashed.has(id))),
      persisted: options.persisted ?? (() => Promise.resolve(true)),
      requestCancel(runId) {
        for (const [other, set] of cancelListeners) {
          if (other === id || crashed.has(other)) continue;
          for (const listener of set) listener(runId);
        }
      },
      onCancelRequest(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
    return { id, coordination };
  }

  return {
    tab,
    /** The tab is gone: its locks are released (as the browser does) and it hears nothing more. */
    crash(tabId: string) {
      crashed.add(tabId);
      for (const [name, state] of locks) {
        state.queue = state.queue.filter((entry) => entry.tab !== tabId);
        if (state.holder === tabId) release(name);
      }
    },
    holderOf: (employeeId: string) => stateOf(`agent:${employeeId}`).holder,
  };
}

/** A single tab with nothing else to coordinate with (the default). */
export function createLocalCoordination(): RunCoordination {
  return createLocalCoordinationHub().tab().coordination;
}
