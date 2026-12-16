/*
 * Web Lock requests that never leave a frozen page holding a lock (R1.1).
 *
 * A page kept in the back/forward cache (or frozen by the browser) still owns
 * its Web Locks, and a request it had queued can be granted while it is frozen:
 * the lock is then held for good, `navigator.locks.query()` does not even list
 * the holder, and every other tab waits forever. R1.1 found this stalling both
 * the workforce leader and the per-employee run locks (phase-2-6 and phase-2-7).
 *
 * So while the page is hidden in that way (`pagehide`/`freeze`), every request
 * that is still waiting is withdrawn and no new one is made. Queued requests
 * are made again when the page returns (`pageshow`/`resume`); timed attempts
 * simply report "not acquired", which callers already handle.
 *
 * Issue #24: a lock already HELD when the page is put away (`pagehide`) is given
 * up too, by ending its callback. Left with the frozen page it could stall that
 * lock's queue for every tab (docs/ISSUE_24_INVESTIGATION.md). The work that was
 * under way no longer owns anything, so the page must not carry on if it comes back
 * from the history cache: it stays suspended and `onLost` is told once (the app
 * reloads it). `freeze` alone gives up nothing held: a background tab that is only
 * frozen still owns the run it is executing, and switching tabs fires neither.
 */

/** The part of `navigator.locks` used here. */
export interface LockRequests {
  request<T>(
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    callback: (lock: unknown) => Promise<T>,
  ): Promise<T>;
}

/** Where `pagehide`, `pageshow`, `freeze` and `resume` are heard. */
export interface PageLifecycle {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export type Attempt<T> =
  { readonly acquired: true; readonly value: T } | { readonly acquired: false };

export interface PausableLocks {
  /** Runs `fn` holding the lock if it is free now (or within `waitMs`). */
  tryExclusive<T>(name: string, fn: () => Promise<T>, waitMs?: number): Promise<Attempt<T>>;
  /** Runs `fn` once, when the lock is next free. Returns a withdraw function. */
  whenFree(name: string, fn: () => Promise<void>): () => void;
  /** Whether requests are currently withheld (the page is cached or frozen). */
  suspended(): boolean;
  /** Whether the page was put away while holding a lock: its work may not continue. */
  lost(): boolean;
  dispose(): void;
}

const isAbort = (error: unknown) =>
  error instanceof DOMException && (error.name === 'AbortError' || error.name === 'TimeoutError');

export function createPausableLocks(
  locks: LockRequests,
  lifecycle: readonly PageLifecycle[],
  onError: (error: unknown) => void = () => undefined,
  /** The page came back after losing a lock it held: called once, instead of resuming. */
  onLost: () => void = () => undefined,
): PausableLocks {
  let suspended = false;
  let lost = false;
  let reported = false;
  /** Ends each hold of this page. */
  const holds = new Set<() => void>();
  /** Queued `whenFree` requests: withdrawn while suspended, made again afterwards. */
  const queued = new Set<{ start(): void; stop(): void }>();
  /** Timed attempts still waiting. */
  const waiting = new Set<AbortController>();

  /**
   * Runs `fn` as the holder. Settles when `fn` does, or at once when the page is put
   * away: settling is what releases a Web Lock, and it needs no further task.
   */
  const hold = async <T>(fn: () => Promise<T>): Promise<Attempt<T>> => {
    // Granted while the page was already leaving: let go without starting.
    if (suspended) return { acquired: false };
    let end: () => void = () => undefined;
    const ended = new Promise<Attempt<T>>((resolve) => {
      end = () => {
        resolve({ acquired: false });
      };
    });
    holds.add(end);
    try {
      return await Promise.race([
        fn().then((value): Attempt<T> => ({ acquired: true, value })),
        ended,
      ]);
    } finally {
      holds.delete(end);
    }
  };

  const onHide = () => {
    suspended = true;
    for (const entry of queued) entry.stop();
    for (const controller of waiting) controller.abort();
  };
  const onPutAway = () => {
    if (holds.size === 0) return;
    lost = true;
    for (const end of [...holds]) end();
    holds.clear();
  };
  const onShow = () => {
    if (lost) {
      if (!reported) onLost();
      reported = true;
      return;
    }
    if (!suspended) return;
    suspended = false;
    for (const entry of [...queued]) entry.start();
  };
  for (const source of lifecycle) {
    source.addEventListener('pagehide', onHide);
    source.addEventListener('pagehide', onPutAway);
    source.addEventListener('freeze', onHide);
    source.addEventListener('pageshow', onShow);
    source.addEventListener('resume', onShow);
  }

  return {
    async tryExclusive<T>(name: string, fn: () => Promise<T>, waitMs = 0): Promise<Attempt<T>> {
      if (suspended) return { acquired: false };
      if (waitMs <= 0) {
        return locks.request(name, { ifAvailable: true }, async (lock) =>
          lock ? hold(fn) : { acquired: false as const },
        );
      }
      const controller = new AbortController();
      waiting.add(controller);
      const timer = setTimeout(() => {
        controller.abort(new DOMException('Timed out waiting for the lock.', 'TimeoutError'));
      }, waitMs);
      try {
        return await locks.request(name, { signal: controller.signal }, async () => {
          waiting.delete(controller);
          clearTimeout(timer);
          return hold(fn);
        });
      } catch (error) {
        if (isAbort(error)) return { acquired: false };
        throw error;
      } finally {
        waiting.delete(controller);
        clearTimeout(timer);
      }
    },

    whenFree(name, fn) {
      let controller: AbortController | null = null;
      let finished = false;
      const entry = {
        start() {
          if (finished || suspended || controller) return;
          const current = new AbortController();
          controller = current;
          locks
            .request(name, { signal: current.signal }, async () => {
              // Granted just as it was withdrawn: let go. If the entry is still queued,
              // it asks (or has asked) again when the page returns, and runs once.
              if (controller !== current) return;
              finished = true;
              queued.delete(entry);
              await hold(fn);
            })
            .catch((error: unknown) => {
              if (!isAbort(error)) onError(error);
            })
            .finally(() => {
              if (controller === current) controller = null;
            });
        },
        stop() {
          controller?.abort();
          controller = null;
        },
      };
      queued.add(entry);
      entry.start();
      return () => {
        finished = true;
        queued.delete(entry);
        entry.stop();
      };
    },

    suspended: () => suspended,
    lost: () => lost,

    dispose() {
      for (const source of lifecycle) {
        source.removeEventListener('pagehide', onHide);
        source.removeEventListener('pagehide', onPutAway);
        source.removeEventListener('freeze', onHide);
        source.removeEventListener('pageshow', onShow);
        source.removeEventListener('resume', onShow);
      }
      for (const entry of queued) entry.stop();
      queued.clear();
      for (const controller of waiting) controller.abort();
    },
  };
}
