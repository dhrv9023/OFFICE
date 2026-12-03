import type { RunId } from '@/domain/ids';
import { isTerminalRunStatus, type Run } from '@/domain/types';
import type { SaveStatus } from './autosave';
import { describeStorageError, type StorageService } from './types';

/*
 * Writes agent runs to their own store (Phase 2.3), independently of the
 * workspace autosaver: a run update never saves the business workspace, and a
 * workspace save never rewrites run history.
 *
 *  - PER-RUN COMPARE-AND-SWAP: every write names the version this tab last saw.
 *    If another writer got there first, storage refuses and nothing is
 *    overwritten; the run is reported as conflicting and left to be re-read.
 *  - SINGLE FLIGHT, LATEST WINS PER RUN: one write at a time; each write takes the
 *    newest copy of the run, intermediate copies are skipped.
 *  - INDEPENDENT RUNS: a conflict or failure on one run does not hold back others.
 *  - WRITE ORDER: before writing, `beforeWrite` must confirm that the business
 *    changes these runs refer to (an action's execution record) are on disk. If
 *    the workspace has unsaved changes it cannot write, runs wait, so a run step
 *    never reaches disk before the action it records.
 *  - HISTORY CAP: runs that left this tab's list (pruned, oldest finished first)
 *    are deleted from the store, only if unchanged and ended.
 */

export interface RunPersisterDependencies {
  readonly storage: StorageService;
  /** This tab's current runs (the in-memory read model). */
  readonly getRuns: () => readonly Run[];
  readonly subscribe: (listener: () => void) => () => void;
  readonly onStatus: (status: SaveStatus) => void;
  readonly now: () => string;
  /**
   * Resolves true when the business workspace these runs refer to is saved
   * (flushing it first), false when it has unsaved changes it cannot write.
   */
  readonly beforeWrite: () => Promise<boolean>;
  /** After runs were written (tell other tabs which). */
  readonly onSaved?: (ids: readonly RunId[]) => void;
}

export interface RunPersister {
  /** Begin. `baseline`: runs known to be on disk, at `versions`. */
  start(baseline: readonly Run[], versions: ReadonlyMap<RunId, number>): void;
  pause(): Promise<void>;
  resume(): void;
  /** Resolves once every run change so far was written (or a write failed). */
  flush(): Promise<void>;
  retry(): Promise<void>;
  /** Whether every run in memory is on disk, and the versions this tab knows. */
  current(): {
    readonly clean: boolean;
    readonly saved: ReadonlyMap<RunId, Run>;
    readonly versions: ReadonlyMap<RunId, number>;
    readonly conflicts: ReadonlySet<RunId>;
  };
  /** Another tab's copy of a run, read from disk, is now this tab's baseline for it. */
  adopt(run: Run, version: number): void;
  /** A run is gone from disk (pruned elsewhere, or replaced by an import or reset). */
  forget(id: RunId): void;
}

export function createRunPersister(dependencies: RunPersisterDependencies): RunPersister {
  const { storage, getRuns, subscribe, onStatus } = dependencies;
  let saved = new Map<RunId, Run>();
  let versions = new Map<RunId, number>();
  /** Runs whose last write was refused as stale; not retried until re-read. */
  const conflicts = new Set<RunId>();
  let unsubscribe: (() => void) | null = null;
  let draining = false;
  let settled: Promise<void> = Promise.resolve();

  const dirty = (): { writes: Run[]; deletes: RunId[] } => {
    const runs = getRuns();
    const present = new Set<RunId>();
    const writes: Run[] = [];
    for (const run of runs) {
      present.add(run.id);
      if (saved.get(run.id) !== run && !conflicts.has(run.id)) writes.push(run);
    }
    const deletes = [...saved.keys()].filter((id) => !present.has(id) && !conflicts.has(id));
    return { writes, deletes };
  };

  const drain = async (): Promise<void> => {
    try {
      while (unsubscribe !== null) {
        const { writes, deletes } = dirty();
        if (writes.length === 0 && deletes.length === 0) {
          if (conflicts.size === 0) onStatus({ state: 'saved', at: dependencies.now() });
          return;
        }
        onStatus({ state: 'saving' });
        if (writes.length > 0 && !(await dependencies.beforeWrite())) {
          onStatus({
            state: 'error',
            kind: 'write_failed',
            message:
              'Agent run history is waiting: the workspace changes it refers to are not saved yet. Resolve the workspace save message first.',
          });
          return;
        }
        const written: RunId[] = [];
        let failure: SaveStatus | null = null;
        for (const run of writes) {
          try {
            const version = await storage.putRun(run, {
              expectedVersion: versions.get(run.id) ?? null,
            });
            versions.set(run.id, version);
            saved.set(run.id, run);
            written.push(run.id);
          } catch (error) {
            const described = describeStorageError(error);
            if (described.kind === 'conflict') conflicts.add(run.id);
            failure = { state: 'error', ...described };
            if (described.kind !== 'conflict') break; // storage itself failing: stop
          }
        }
        for (const id of failure?.state === 'error' && failure.kind !== 'conflict' ? [] : deletes) {
          const version = versions.get(id);
          const run = saved.get(id);
          if (version !== undefined && run && isTerminalRunStatus(run.status)) {
            try {
              await storage.deleteRun(id, { expectedVersion: version });
            } catch {
              // Housekeeping only: a failed delete leaves an old finished run on disk.
            }
          }
          saved.delete(id);
          versions.delete(id);
        }
        if (written.length > 0) dependencies.onSaved?.(written);
        if (failure) {
          onStatus(failure);
          return;
        }
      }
    } finally {
      draining = false;
    }
  };

  const schedule = (): void => {
    if (draining || unsubscribe === null) return;
    draining = true;
    settled = drain();
  };
  const listen = (): void => {
    unsubscribe ??= subscribe(schedule);
  };
  const waitUntilSettled = async (): Promise<void> => {
    do {
      await settled;
    } while (draining);
  };

  return {
    start(baseline, baselineVersions) {
      saved = new Map(baseline.map((run) => [run.id, run]));
      versions = new Map(baselineVersions);
      conflicts.clear();
      listen();
      schedule();
    },
    async pause() {
      unsubscribe?.();
      unsubscribe = null;
      await waitUntilSettled();
    },
    resume() {
      listen();
      schedule();
    },
    flush: waitUntilSettled,
    async retry() {
      schedule();
      await waitUntilSettled();
    },
    current() {
      const runs = getRuns();
      const clean =
        !draining &&
        conflicts.size === 0 &&
        runs.every((run) => saved.get(run.id) === run) &&
        saved.size === runs.length;
      return { clean, saved, versions, conflicts };
    },
    adopt(run, version) {
      saved.set(run.id, run);
      versions.set(run.id, version);
      conflicts.delete(run.id);
    },
    forget(id) {
      saved.delete(id);
      versions.delete(id);
      conflicts.delete(id);
    },
  };
}
