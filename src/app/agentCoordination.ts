import { workspaceLifecycle } from '@/commands';
import {
  createLocalCoordinationHub,
  type Exclusive,
  type RunCoordination,
} from '@/runtime/coordination';
import { tabChannel } from '@/services/tabChannel';
import { createPausableLocks } from './pausableLocks';

/*
 * Browser implementation of run coordination (Phase 2.2).
 *
 *  - Locks: the Web Locks API. One exclusive lock per employee, shared by every
 *    tab of this origin. The browser releases a tab's locks when it closes or
 *    crashes, which is what lets another tab take over a stranded run.
 *  - Sync: before acting, the lock holder reads the copy on disk
 *    (workspaceLifecycle.syncFromDisk); after acting, it waits until its own
 *    writes are on disk before releasing the lock.
 *  - Cancel: a BroadcastChannel message to the tab executing the run.
 *
 * Without Web Locks (very old browsers) locks are local to this tab: a single tab
 * stays correct, and across tabs the revision-checked save still refuses stale
 * writes, but two tabs could both call the model for the same decision.
 */

const PREFIX = 'project-hq:agent:';
const locks: LockManager | null =
  typeof navigator !== 'undefined' && 'locks' in navigator ? navigator.locks : null;

/** The business workspace first (runs refer to it), then this employee's runs (Phase 2.3). */
const sync = async (employeeId: string) =>
  ['current', 'updated'].includes(await workspaceLifecycle.syncFromDisk()) &&
  (await workspaceLifecycle.syncRuns({ employeeId }));
const persisted = async () => {
  await workspaceLifecycle.flush();
  return workspaceLifecycle.isPersisted();
};

let lostRunLock = () => false;
/**
 * Whether this page was put away while holding a run lock (issue #24). Until it is
 * reloaded it may not record anything about a run: it no longer owns one.
 */
export const pageLostRunLock = (): boolean => lostRunLock();

function webLocksCoordination(manager: LockManager): RunCoordination {
  // R1.1: requests are withdrawn while this page is cached or frozen, so a frozen
  // page can never be granted (and then hold forever) an employee's lock.
  const pausable = createPausableLocks(
    manager,
    typeof window === 'undefined' ? [] : [window, document],
    (error) => {
      console.warn('Run watcher failed', error);
    },
    // Issue #24: this page came back after giving up a run lock it held. Another tab may
    // have moved that run on, so start again from what is saved. A reload is a new page
    // that has lost nothing, so this cannot repeat.
    () => {
      window.location.reload();
    },
  );
  lostRunLock = () => pausable.lost();
  return {
    tryExclusive<T>(employeeId: string, fn: () => Promise<T>, waitMs = 0): Promise<Exclusive<T>> {
      return pausable.tryExclusive(`${PREFIX}${employeeId}`, fn, waitMs);
    },
    whenFree(employeeId, fn) {
      return pausable.whenFree(`${PREFIX}${employeeId}`, fn);
    },
    // Work that was under way when the page was put away stops here.
    sync: async (employeeId) => (await sync(employeeId)) && !pausable.lost(),
    persisted,
    requestCancel(runId) {
      tabChannel.post({ type: 'cancel', runId });
    },
    onCancelRequest(listener) {
      return tabChannel.listen((message) => {
        if (message.type === 'cancel') listener(message.runId);
      });
    },
  };
}

export const agentCoordination: RunCoordination = locks
  ? webLocksCoordination(locks)
  : createLocalCoordinationHub().tab({ sync, persisted }).coordination;

/** Whether runs are coordinated across tabs in this browser. */
export const crossTabLocks = locks !== null;

/**
 * Keeps this tab on the latest saved copy: when another tab announces a save,
 * and (as a fallback) when the tab becomes visible or focused again. After each
 * catch-up `afterCatchUp` runs (the runtime re-checks its runs).
 */
export function startTabSync(afterCatchUp: () => void = () => undefined): () => void {
  const catchUp = () => {
    void workspaceLifecycle.syncFromDisk().then(afterCatchUp);
  };
  // Without BroadcastChannel nothing announces run writes: re-read them all too.
  const catchUpAll = () => {
    void workspaceLifecycle
      .syncFromDisk()
      .then(() => workspaceLifecycle.syncRuns())
      .then(afterCatchUp);
  };
  const stopListening = tabChannel.listen((message) => {
    if (message.type === 'saved') catchUp();
    // Phase 2.3: runs another tab wrote are read from the run store; after an
    // import or reset elsewhere, everything is re-read.
    if (message.type === 'runs') {
      void workspaceLifecycle.syncRuns({ ids: message.ids }).then(afterCatchUp);
    }
    if (message.type === 'replaced') {
      void workspaceLifecycle
        .syncFromDisk()
        .then(() => workspaceLifecycle.syncRuns({ reload: true }))
        .then(afterCatchUp);
    }
  });
  const onVisible = () => {
    if (document.visibilityState === 'visible') catchUpAll();
  };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', catchUpAll);
  // Without BroadcastChannel, also look now and then while visible.
  const timer = tabChannel.available ? null : setInterval(onVisible, 4_000);
  return () => {
    stopListening();
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('focus', catchUpAll);
    if (timer) clearInterval(timer);
  };
}
