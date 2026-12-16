/*
 * Workforce leadership (R1.1). The workforce driver and notifier run in exactly
 * one tab at a time, the holder of a Web Lock (Phase 2.7). This module owns that
 * election and its lifecycle, with every browser dependency injected so it is
 * unit-tested without a browser.
 *
 * Two defects found in R1.1 (docs/PHASE_R1_1_REPORT.md) shape it:
 *
 *  1. A leader page that is FROZEN (kept in the back/forward cache after the tab
 *     navigated away; Chrome may also freeze background tabs) keeps holding the
 *     lock. `navigator.locks.query()` no longer lists it, but it is never
 *     released, so no other tab could lead again. So leadership is given up on
 *     `pagehide`/`freeze`, and a PENDING request is aborted too (if granted while
 *     frozen it would hold the lock just as fatally). It is requested again on
 *     `pageshow`/`resume`.
 *
 *  2. A leader whose saves fail (a revision conflict waits for a person to pick
 *     a version, which a hidden tab never gets) cannot start work or record
 *     notifications, yet kept the lock. So a tab leads only while it can
 *     persist: it steps down when it cannot, and asks again once it can. The
 *     conflict itself, and how it is resolved, do not change.
 *
 * Duplicate work across a hand-over is prevented where it always was: the agent
 * runtime refuses a second run for the same assignment, across tabs, and
 * notifications are keyed.
 */

export type LeadershipRole =
  /** Running the workforce services in this tab. */
  | 'leader'
  /** Asked for leadership; another tab leads. */
  | 'waiting'
  /** May not lead now (see `reason`); will ask again when it may. */
  | 'standby'
  /** The page is hidden in the back/forward cache or frozen. */
  | 'paused'
  /** Not started, or stopped. */
  | 'stopped';

export interface LeadershipStatus {
  readonly role: LeadershipRole;
  /** Why the tab is not leading, when it is in standby or paused. */
  readonly reason: string | null;
  /** When the role last changed (the injected clock). */
  readonly since: number;
  /** How many times this tab has become leader. */
  readonly terms: number;
}

/** The part of `navigator.locks` used here. */
export interface LockRequester {
  request(
    name: string,
    options: { signal: AbortSignal },
    callback: (lock: unknown) => Promise<void>,
  ): Promise<unknown>;
}

/** Where `pagehide`, `pageshow`, `freeze` and `resume` are heard (`window`/`document`). */
export interface LifecycleSource {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface LeadershipDeps {
  /** `navigator.locks`, or null without Web Locks (this tab then always leads). */
  readonly locks: LockRequester | null;
  readonly lockName: string;
  /** Why this tab may not lead right now, or null if it may. */
  readonly ineligibleReason: () => string | null;
  /** Calls `listener` whenever the answer to `ineligibleReason` may have changed. */
  readonly onEligibilityChange: (listener: () => void) => () => void;
  /** Page lifecycle event sources (both `window` and `document` in the browser). */
  readonly lifecycle: readonly LifecycleSource[];
  /** Starts the services; returns their stop function. Called once per term. */
  readonly run: () => () => void;
  readonly now: () => number;
  /** Unexpected errors (never AbortError). */
  readonly onError?: (error: unknown) => void;
}

export interface Leadership {
  /** Starts taking part in the election. Returns `stop`. Idempotent per start. */
  start(): () => void;
  status(): LeadershipStatus;
  subscribe(listener: (status: LeadershipStatus) => void): () => void;
}

const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

export function createLeadership(deps: LeadershipDeps): Leadership {
  let status: LeadershipStatus = { role: 'stopped', reason: null, since: deps.now(), terms: 0 };
  const listeners = new Set<(status: LeadershipStatus) => void>();
  const set = (role: LeadershipRole, reason: string | null = null, newTerm = false) => {
    if (status.role === role && status.reason === reason && !newTerm) return;
    status = {
      role,
      reason,
      since: deps.now(),
      terms: status.terms + (newTerm ? 1 : 0),
    };
    for (const listener of [...listeners]) listener(status);
  };

  /** One start() call. Everything below belongs to the current session only. */
  let session: { readonly id: number } | null = null;
  let sessions = 0;
  let paused = false;
  /** The current request: pending, or held (then `term` is set). */
  let current: AbortController | null = null;

  /** Gives up the current request or term, if any. */
  const drop = () => {
    current?.abort();
    current = null;
  };

  const request = (owner: { readonly id: number }) => {
    const controller = new AbortController();
    current = controller;
    const live = () => session === owner && current === controller && !controller.signal.aborted;
    if (!deps.locks) {
      // No Web Locks: a single tab, which simply leads.
      set('leader', null, true);
      const stop = deps.run();
      controller.signal.addEventListener('abort', stop, { once: true });
      return;
    }
    set('waiting');
    deps.locks
      .request(deps.lockName, { signal: controller.signal }, async () => {
        // Granted after this request was dropped (or a newer session began): let go.
        if (!live()) return;
        set('leader', null, true);
        let stop: () => void;
        try {
          stop = deps.run();
        } catch (error) {
          // Do not retry in a loop: wait in standby for the next change.
          deps.onError?.(error);
          controller.abort();
          current = null;
          set('standby', 'The workforce services failed to start.');
          return;
        }
        try {
          await new Promise<void>((resolve) => {
            controller.signal.addEventListener(
              'abort',
              () => {
                resolve();
              },
              { once: true },
            );
          });
        } finally {
          stop();
        }
      })
      .catch((error: unknown) => {
        if (!isAbort(error)) deps.onError?.(error);
      })
      .finally(() => {
        // The term or request ended without being dropped: ask again.
        if (live()) {
          current = null;
          reconsider();
        }
      });
  };

  /** Brings this tab's part in the election in line with its situation. */
  const reconsider = () => {
    const owner = session;
    if (!owner) return;
    if (paused) {
      drop();
      set('paused', 'The page is hidden in the browser’s history cache or frozen.');
      return;
    }
    const reason = deps.ineligibleReason();
    if (reason !== null) {
      drop();
      set('standby', reason);
      return;
    }
    if (current) return; // already waiting or leading
    request(owner);
  };

  const onHide = () => {
    paused = true;
    reconsider();
  };
  const onShow = () => {
    paused = false;
    reconsider();
  };

  return {
    start() {
      if (session) return () => undefined;
      const owner = { id: ++sessions };
      session = owner;
      paused = false;
      for (const source of deps.lifecycle) {
        source.addEventListener('pagehide', onHide);
        source.addEventListener('freeze', onHide);
        source.addEventListener('pageshow', onShow);
        source.addEventListener('resume', onShow);
      }
      const stopWatching = deps.onEligibilityChange(reconsider);
      reconsider();
      return () => {
        if (session !== owner) return;
        session = null;
        stopWatching();
        for (const source of deps.lifecycle) {
          source.removeEventListener('pagehide', onHide);
          source.removeEventListener('freeze', onHide);
          source.removeEventListener('pageshow', onShow);
          source.removeEventListener('resume', onShow);
        }
        drop();
        set('stopped');
      };
    },
    status: () => status,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
