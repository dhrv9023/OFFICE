import type { Clock } from '@/domain/clock';
import type { OrganizationId } from '@/domain/ids';
import { claimOrganization, keepOrganization } from '@/domain/rules/organization';
import { err, ok, type Result } from '@/domain/result';
import {
  createExport,
  createSnapshot,
  exportFilename,
  serializeExport,
  summarize,
  type WorkspaceSummary,
} from '@/domain/snapshot/format';
import { decodeRun } from '@/domain/snapshot/decode';
import type { MigrationConfig } from '@/domain/snapshot/migrations';
import {
  parseSnapshotJson,
  planWorkspaceRepair,
  restoreWorkspace,
  type SnapshotErrorKind,
} from '@/domain/snapshot/restore';
import type { RunId } from '@/domain/ids';
import type { OfficeLayout, Run, WorkspaceState } from '@/domain/types';
import { validateRunInWorkspace } from '@/domain/rules/runs';
import { createAutosaver } from '@/services/storage/autosave';
import { createRunPersister } from '@/services/storage/runPersister';
import {
  describeStorageError,
  readRevision,
  readVersion,
  StorageError,
  type RunQuery,
  type RunStoreStats,
  type StorageErrorKind,
  type StorageService,
} from '@/services/storage/types';
import type { AppState } from '@/stores/internal/appStore';
import type { RunCachePort, WorkspaceStorePort } from './createCommands';

export interface LifecycleError {
  readonly kind: 'not_available' | SnapshotErrorKind | StorageErrorKind;
  readonly message: string;
  readonly details: readonly string[];
}

export interface FileDownload {
  readonly filename: string;
  readonly contents: string;
}

/** An export (Phase 2.3): the file, and how many stored runs could not be included. */
export interface WorkspaceExportFile extends FileDownload {
  /** Stored runs that failed validation; not in the file (they are in recovery data). */
  readonly skippedRuns: number;
}

export interface ImportOutcome {
  readonly summary: WorkspaceSummary;
  /** True when the file was written by an older version and was upgraded. */
  readonly migrated: boolean;
}

export interface ImportPreview {
  readonly summary: WorkspaceSummary;
  /** The schema version the file was written with. */
  readonly sourceVersion: number;
  /** True when the file is from an older version and will be upgraded on import. */
  readonly migrated: boolean;
}

export interface LifecycleDependencies {
  readonly workspace: WorkspaceStorePort;
  readonly app: {
    getState(): AppState;
    update(patch: Partial<AppState>): void;
  };
  readonly storage: StorageService;
  readonly clock: Clock;
  readonly layout: OfficeLayout;
  /** Builds the deterministic first-run workspace. */
  readonly createSeed: () => WorkspaceState;
  /**
   * Phase 2.8: a new organization identity for a workspace that has none yet
   * (first run, or data from before Phase 2.8). Random in the app.
   */
  readonly newOrganizationId?: () => OrganizationId;
  /** Subscribes to workspace changes; returns an unsubscribe function. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Called after the whole workspace was swapped, so selections can be cleared. */
  readonly onWorkspaceReplaced?: () => void;
  /** Overridable for tests; defaults to the app's real migrations. */
  readonly migrations?: MigrationConfig;
  /** After every successful save (Phase 2.2: other tabs are told the new revision). */
  readonly onSaved?: (revision: number) => void;
  /** This tab's agent runs (Phase 2.3: their own store). */
  readonly runs: RunCachePort;
  /** Subscribes to run changes; returns an unsubscribe function. */
  readonly subscribeRuns: (listener: () => void) => () => void;
  /** After runs were written (Phase 2.3: other tabs are told which). */
  readonly onRunsSaved?: (ids: readonly RunId[]) => void;
  /** After an import or reset replaced both stores (other tabs reload everything). */
  readonly onReplaced?: () => void;
}

/** What `syncFromDisk` found. */
export type SyncOutcome =
  /** This tab already has what is on disk. */
  | 'current'
  /** Another tab saved newer data; this tab now shows it. */
  | 'updated'
  /** This tab has changes not yet on disk (a save is failing or conflicting). */
  | 'dirty'
  /** Not ready, temporary storage, or the saved copy could not be used as is. */
  | 'unavailable';

/**
 * Operations that load or replace the WHOLE workspace: start-up hydration, import,
 * reset and recovery. They sit beside the business commands as the only other
 * writer of the workspace store, with one hard rule: a workspace only ever enters
 * the store after passing `restoreWorkspace` (or being fresh seed data).
 *
 * They are deliberately not part of `Commands`: they take no Actor and are meant
 * for the human operator only — an AI agent must never be able to reset or
 * replace the company.
 */
export interface WorkspaceLifecycle {
  /** Opens storage and loads (or first-time seeds) the workspace. Idempotent. */
  initialize(): Promise<void>;
  /** Runs initialisation again after `error` or `recovery_required`. */
  retry(): Promise<void>;
  /** From `error` only: work on fresh seed data in memory. Nothing is saved or overwritten. */
  continueWithoutSaving(): Result<void, LifecycleError>;
  /**
   * The workspace AND its agent run history as one human-readable JSON file
   * (Phase 2.3: a consistent read of both stores in one transaction).
   */
  exportWorkspace(): Promise<Result<WorkspaceExportFile, LifecycleError>>;
  /** The saved record and stored runs exactly as stored, for manual recovery. */
  exportRecoveryData(): Promise<Result<FileDownload, LifecycleError>>;
  /**
   * Backups kept in this browser (before a migration, repair or overwrite), newest
   * first, each ready to download. They are never restored automatically.
   */
  listBackups(): Promise<
    Result<readonly { createdAt: string; reason: string; download: FileDownload }[], LifecycleError>
  >;
  /** Validates an export file exactly as import would, without changing anything. */
  previewImport(json: string): Result<ImportPreview, LifecycleError>;
  /** Replaces the workspace with the contents of an export file, or changes nothing. */
  importWorkspace(json: string): Promise<Result<ImportOutcome, LifecycleError>>;
  /**
   * From `recovery_required` only: applies the repairs listed in the phase to the
   * saved data. The original record is kept as a backup first, and nothing is
   * written if the saved data changed since it was checked. The caller must have
   * confirmed with the user.
   */
  repairWorkspace(): Promise<Result<{ repaired: readonly string[] }, LifecycleError>>;
  /** Replaces the workspace with fresh seed data. The caller must have confirmed with the user. */
  resetWorkspace(): Promise<Result<void, LifecycleError>>;
  /** Retries a failed save. */
  retrySave(): Promise<void>;
  /**
   * After a save conflict (another tab saved newer data), on the user's explicit
   * choice: keep this tab's workspace. The newer saved copy is kept as a backup.
   */
  keepThisVersion(): Promise<void>;
  /** Resolves when all changes so far (workspace and runs) have been written. */
  flush(): Promise<void>;
  /** Whether everything this tab changed (workspace and runs) is on disk. */
  isPersisted(): boolean;
  /**
   * Phase 2.3: reads runs other tabs wrote (newer versions) into this tab: all of
   * them, one employee's, or some by ID. A run this tab changed but has not saved
   * is never replaced (its own write will be refused if it is stale). With
   * `reload`, everything is re-read regardless of version (after an import or
   * reset elsewhere). Resolves false if this tab's view may still be behind.
   */
  syncRuns(query?: RunQuery & { readonly reload?: boolean }): Promise<boolean>;
  /** Counts of the run store on disk, for Settings → Storage. */
  runStats(): Promise<Result<RunStoreStats, LifecycleError>>;
  /**
   * Phase 2.2: brings this tab onto the copy on disk when another tab saved newer
   * data and this tab has nothing unsaved. Never overwrites anything and never
   * adopts data that fails `restoreWorkspace`.
   */
  syncFromDisk(): Promise<SyncOutcome>;
}

const storageFailure = (error: unknown): LifecycleError => ({
  ...describeStorageError(error),
  details: [],
});

const notAvailable = (message: string): LifecycleError => ({
  kind: 'not_available',
  message,
  details: [],
});

export function createWorkspaceLifecycle(dependencies: LifecycleDependencies): WorkspaceLifecycle {
  const { workspace, app, storage, clock, layout, createSeed, migrations } = dependencies;
  const runCache = dependencies.runs;

  /** The saved copy, validated; null when it cannot be used as is (or is unchanged). */
  const readDisk = async (): Promise<{ state: WorkspaceState; revision: number | null } | null> => {
    const stored = await storage.load();
    const restored = restoreWorkspace(stored, layout, migrations);
    // A copy that needed migrating was written by another version: never adopt it silently.
    if (!restored.ok || restored.value.migrated) return null;
    return { state: restored.value.state, revision: readRevision(stored) };
  };

  /**
   * Stored runs checked one by one against `state` (Phase 2.3). A run that fails
   * is left on disk untouched and reported, never silently dropped or rewritten.
   */
  const checkStoredRuns = (raw: readonly unknown[], state: WorkspaceState) => {
    const runs: Run[] = [];
    const versions = new Map<RunId, number>();
    const unreadable: string[] = [];
    for (const record of raw) {
      const decoded = decodeRun(record);
      const valid = decoded.ok ? validateRunInWorkspace(decoded.value, state) : null;
      const version = readVersion(record);
      if (decoded.ok && valid?.ok && version !== null) {
        runs.push(decoded.value);
        versions.set(decoded.value.id, version);
      } else {
        const id = (record as { id?: unknown } | null)?.id;
        unreadable.push(typeof id === 'string' ? id : '(no id)');
      }
    }
    return { runs, versions, unreadable };
  };

  /** A complete, importable snapshot of what is on disk: the record plus every stored run. */
  const diskSnapshot = async (): Promise<unknown> => {
    const { record, runs } = await storage.loadAll();
    if (record === null) return null;
    // Runs beside the workspace (like an export); `version` is ignored on import.
    return { ...(record as Record<string, unknown>), runs };
  };

  const autosaver = createAutosaver({
    storage,
    clock,
    getState: () => workspace.getState(),
    subscribe: dependencies.subscribe,
    onStatus: (save) => {
      app.update({ save });
    },
    onSaved: (revision) => {
      dependencies.onSaved?.(revision);
      // Runs held back until the workspace changes they refer to were saved.
      void runPersister.retry();
    },
    backupPayload: diskSnapshot,
  });

  const runPersister = createRunPersister({
    storage,
    getRuns: () => runCache.getState(),
    subscribe: dependencies.subscribeRuns,
    onStatus: (runSave) => {
      app.update({ runSave });
    },
    now: () => clock.now(),
    // Write order (Phase 2.3): the business changes a run step records are saved first.
    beforeWrite: async () => {
      await autosaver.flush();
      return autosaver.current().clean;
    },
    onSaved: (ids) => {
      dependencies.onRunsSaved?.(ids);
    },
  });

  let initialization: Promise<void> | null = null;
  const organizationId =
    dependencies.newOrganizationId ??
    (() => `org_${globalThis.crypto.randomUUID()}` as OrganizationId);
  const claim = (state: WorkspaceState) => claimOrganization(state, organizationId, clock.now());

  interface LoadedRuns {
    readonly runs: readonly Run[];
    readonly versions: ReadonlyMap<RunId, number>;
  }

  /**
   * Makes `state` (and `loaded` runs) live. `revision` is its revision on disk;
   * `'memory'` = not saved.
   */
  const adopt = (
    state: WorkspaceState,
    revision: number | null | 'memory',
    loaded: LoadedRuns = { runs: [], versions: new Map() },
  ): void => {
    // Phase 2.8: a workspace from before organizations gets its identity now; the
    // autosaver (whose baseline is what was loaded) then saves it.
    workspace.setState(claim(state));
    runCache.setState(loaded.runs);
    dependencies.onWorkspaceReplaced?.();
    if (revision === 'memory') {
      app.update({
        phase: { status: 'ready', storage: 'memory' },
        save: { state: 'idle' },
        runSave: { state: 'idle' },
        runStore: { state: 'ready', unreadable: [] },
      });
    } else {
      autosaver.start(state, revision);
      runPersister.start(loaded.runs, loaded.versions);
      app.update({
        phase: { status: 'ready', storage: 'persistent' },
        save: { state: 'saved', at: clock.now() },
      });
    }
  };

  /** Runs freshly written at version 1 (migration, import, reset). */
  const fresh = (runs: readonly Run[]): LoadedRuns => ({
    runs,
    versions: new Map(runs.map((run) => [run.id, 1])),
  });

  /** Reads the run store for a just-loaded workspace. The workspace stays usable if it fails. */
  const loadRuns = async (state: WorkspaceState): Promise<LoadedRuns> => {
    try {
      const checked = checkStoredRuns(await storage.loadRuns(), state);
      app.update({ runStore: { state: 'ready', unreadable: checked.unreadable } });
      return checked;
    } catch (error) {
      app.update({
        runStore: {
          state: 'unavailable',
          message: `Agent run history could not be read (${describeStorageError(error).message}). The workspace works; AI employees cannot start until it can be read. Reload to try again.`,
        },
      });
      return { runs: [], versions: new Map() };
    }
  };

  const failStartup = (error: unknown): void => {
    app.update({ phase: { status: 'error', ...describeStorageError(error) } });
  };

  /**
   * Moves the runs carried by an older record into the run store, in ONE
   * transaction with the rewritten (v7) workspace record, after keeping the
   * original as a backup. Then reads the run store back and checks that exactly
   * these runs arrived, unchanged. Interrupted at any point before the commit,
   * nothing changed and the next start repeats it; after the commit it is done.
   */
  const migrateRuns = async (
    stored: unknown,
    state: WorkspaceState,
    runs: readonly Run[],
    expectedRevision: number | null,
  ): Promise<number> => {
    await storage.saveBackup({ createdAt: clock.now(), reason: 'pre-migration', payload: stored });
    const revision = await storage.save(createSnapshot(state, clock.now()), {
      expectedRevision,
      replaceRuns: runs,
    });
    const back = await storage.loadRuns();
    const moved = new Map(
      back.map((record) => {
        const run: Run & { version?: number } = { ...(record as Run & { version?: number }) };
        delete run.version;
        return [run.id, run] as const;
      }),
    );
    const intact =
      moved.size === runs.length && runs.every((run) => sameValue(moved.get(run.id), run));
    if (!intact) {
      throw new StorageError(
        'write_failed',
        `Moving the agent run history into its own store could not be verified (${String(moved.size)} of ${String(runs.length)} runs read back). The original data is kept as a backup in this browser (Settings → Storage); download it before doing anything else.`,
      );
    }
    return revision;
  };

  const runInitialization = async (): Promise<void> => {
    app.update({
      phase: { status: 'initializing' },
      operation: null,
      save: { state: 'idle' },
      runSave: { state: 'idle' },
      runStore: { state: 'loading' },
    });

    let stored: unknown;
    try {
      await storage.open();
      stored = await storage.load();

      if (stored === null) {
        // First run: seed, and make sure the seed is on disk before going live.
        const seed = claim(createSeed());
        try {
          const revision = await storage.save(createSnapshot(seed, clock.now()), {
            expectedRevision: null,
            replaceRuns: [],
          });
          app.update({ runStore: { state: 'ready', unreadable: [] } });
          adopt(seed, revision, fresh([]));
          return;
        } catch (error) {
          // Another tab seeded at the same moment: use what it saved instead.
          if (!(error instanceof StorageError) || error.kind !== 'conflict') throw error;
          stored = await storage.load();
        }
      }
    } catch (error) {
      failStartup(error);
      return;
    }

    const restored = restoreWorkspace(stored, layout, migrations);
    if (!restored.ok) {
      // The saved record is left exactly as it is. Nothing is seeded or overwritten.
      // If the only problems are ones the user may choose to repair, say so.
      const repair =
        restored.error.kind === 'invalid_relationships'
          ? planWorkspaceRepair(stored, layout, clock.now(), migrations)
          : null;
      app.update({
        phase: {
          status: 'recovery_required',
          reason: restored.error.kind,
          message: restored.error.message,
          details: restored.error.details,
          repairs: repair?.ok ? repair.value.changes.map((change) => change.description) : [],
        },
      });
      return;
    }

    let revision = readRevision(stored);
    const { state, runs: carried } = restored.value;
    if (carried !== null) {
      // An older record (schema v6 or earlier): its runs move to their own store.
      try {
        revision = await migrateRuns(stored, state, carried, revision);
      } catch (error) {
        failStartup(error);
        return;
      }
      app.update({ runStore: { state: 'ready', unreadable: [] } });
      adopt(state, revision, fresh(carried));
      return;
    }
    if (restored.value.migrated) {
      // Keep the pre-upgrade record, then write the upgraded one. If either step
      // fails we stop here rather than run on data that is not safely on disk.
      try {
        await storage.saveBackup({
          createdAt: clock.now(),
          reason: 'pre-migration',
          payload: stored,
        });
        revision = await storage.save(createSnapshot(state, clock.now()), {
          expectedRevision: revision,
        });
      } catch (error) {
        failStartup(error);
        return;
      }
    }

    adopt(state, revision, await loadRuns(state));
  };

  const initialize = (): Promise<void> => {
    initialization ??= runInitialization();
    return initialization;
  };

  /** Import and reset are possible with a live workspace or from the recovery screen. */
  const checkReplaceable = (): Result<{ persistent: boolean }, LifecycleError> => {
    const { phase, operation } = app.getState();
    if (operation !== null) {
      return err(notAvailable('Another workspace operation is still in progress.'));
    }
    if (phase.status === 'ready') return ok({ persistent: phase.storage === 'persistent' });
    if (phase.status === 'recovery_required') return ok({ persistent: true });
    return err(notAvailable('The workspace is not available yet.'));
  };

  /**
   * Swaps in a whole new workspace AND run history, storage first, in one
   * transaction: the new state only becomes live after both are safely written.
   * If the write fails, memory and disk both still hold the previous workspace
   * and runs, and saving carries on as before.
   */
  const replaceWorkspace = async (
    operation: 'importing' | 'resetting',
    next: WorkspaceState,
    runs: readonly Run[],
    persistent: boolean,
    clearBackups: boolean,
  ): Promise<Result<void, LifecycleError>> => {
    // Phase 2.8: reset and import keep this workspace's organization identity.
    next = keepOrganization(next, workspace.getState().organization, organizationId, clock.now());
    const wasReady = app.getState().phase.status === 'ready';
    app.update({ operation });
    try {
      if (!persistent) {
        adopt(next, 'memory', fresh(runs));
        return ok(undefined);
      }

      await autosaver.pause();
      await runPersister.pause();
      try {
        const revision = await storage.save(createSnapshot(next, clock.now()), {
          expectedRevision: 'any',
          clearBackups,
          replaceRuns: runs,
        });
        app.update({ runStore: { state: 'ready', unreadable: [] } });
        adopt(next, revision, fresh(runs));
        dependencies.onReplaced?.();
        return ok(undefined);
      } catch (error) {
        if (wasReady) {
          autosaver.resume();
          runPersister.resume();
        }
        return err(storageFailure(error));
      }
    } finally {
      app.update({ operation: null });
    }
  };

  /** A file with no run history would wipe the founder's history on import: refused. */
  const missingRuns = (): LifecycleError => ({
    kind: 'malformed',
    message:
      'This file has no agent run history, so importing it would erase the run history. Import a workspace export or a backup downloaded from Settings → Storage instead.',
    details: [
      'Since Project HQ stores agent runs separately, every export and backup includes a "runs" list.',
    ],
  });

  const flushAll = async (): Promise<void> => {
    await autosaver.flush();
    await runPersister.flush();
  };

  const exportFile = (state: WorkspaceState, runs: readonly Run[], skippedRuns: number) => {
    const exportedAt = clock.now();
    return ok({
      filename: exportFilename(exportedAt),
      contents: serializeExport(createExport(state, runs, exportedAt)),
      skippedRuns,
    });
  };

  return {
    initialize,

    retry() {
      const { status } = app.getState().phase;
      if (status === 'error' || status === 'recovery_required') initialization = null;
      return initialize();
    },

    continueWithoutSaving() {
      if (app.getState().phase.status !== 'error') {
        return err(notAvailable('This is only possible after a storage error.'));
      }
      adopt(createSeed(), 'memory');
      return ok(undefined);
    },

    async exportWorkspace() {
      const { phase } = app.getState();
      if (phase.status !== 'ready') {
        return err(notAvailable('The workspace is not loaded, so there is nothing to export.'));
      }
      await flushAll();
      // Unsaved changes in this tab (temporary storage, or a failing save): export
      // what this tab holds, so nothing it has is lost.
      if (
        phase.storage === 'memory' ||
        !autosaver.current().clean ||
        !runPersister.current().clean
      ) {
        return exportFile(workspace.getState(), runCache.getState(), 0);
      }
      try {
        // Both stores in ONE read transaction: a consistent snapshot.
        const { record, runs } = await storage.loadAll();
        const restored = restoreWorkspace(record, layout, migrations);
        if (!restored.ok || restored.value.migrated) {
          return exportFile(workspace.getState(), runCache.getState(), 0);
        }
        const checked = checkStoredRuns(runs, restored.value.state);
        return exportFile(restored.value.state, checked.runs, checked.unreadable.length);
      } catch (error) {
        return err(storageFailure(error));
      }
    },

    async exportRecoveryData() {
      try {
        const { record, runs } = await storage.loadAll();
        if (record === null && runs.length === 0) {
          return err(notAvailable('There is no saved data to export.'));
        }
        const exportedAt = clock.now();
        return ok({
          filename: `project-hq-recovery-${exportedAt.slice(0, 10)}.json`,
          contents: `${JSON.stringify({ format: 'project-hq-recovery', exportedAt, stored: record, runs }, null, 2)}\n`,
        });
      } catch (error) {
        return err(storageFailure(error));
      }
    },

    async listBackups() {
      try {
        const backups = await storage.listBackups();
        return ok(
          [...backups]
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
            .map((backup) => ({
              createdAt: backup.createdAt,
              reason: backup.reason,
              download: {
                filename: `project-hq-backup-${backup.reason}-${backup.createdAt.slice(0, 19).replace(/:/g, '-')}.json`,
                // The saved record itself (with its runs), so the file can be imported directly.
                contents: `${JSON.stringify(backup.payload, null, 2)}\n`,
              },
            })),
        );
      } catch (error) {
        return err(storageFailure(error));
      }
    },

    previewImport(json) {
      const parsed = parseSnapshotJson(json);
      if (!parsed.ok) return parsed;
      const restored = restoreWorkspace(parsed.value, layout, migrations);
      if (!restored.ok) return restored;
      if (restored.value.runs === null) return err(missingRuns());
      return ok({
        summary: summarize(restored.value.state, restored.value.runs),
        sourceVersion: restored.value.sourceVersion,
        migrated: restored.value.migrated,
      });
    },

    async importWorkspace(json) {
      const allowed = checkReplaceable();
      if (!allowed.ok) return allowed;

      // Everything up to here is pure: a rejected file has touched nothing.
      const parsed = parseSnapshotJson(json);
      if (!parsed.ok) return parsed;
      const restored = restoreWorkspace(parsed.value, layout, migrations);
      if (!restored.ok) return restored;
      const { state, runs } = restored.value;
      if (runs === null) return err(missingRuns());

      const replaced = await replaceWorkspace(
        'importing',
        state,
        runs,
        allowed.value.persistent,
        false,
      );
      if (!replaced.ok) return replaced;
      return ok({ summary: summarize(state, runs), migrated: restored.value.migrated });
    },

    async repairWorkspace() {
      const { phase, operation } = app.getState();
      if (
        phase.status !== 'recovery_required' ||
        phase.repairs.length === 0 ||
        operation !== null
      ) {
        return err(notAvailable('There is no repair to apply.'));
      }
      app.update({ operation: 'repairing' });
      try {
        const stored = await storage.load();
        const plan = planWorkspaceRepair(stored, layout, clock.now(), migrations);
        if (!plan.ok) return plan;
        // Keep the record (and stored runs) exactly as found, then write the repaired
        // workspace only if the saved copy is still the one that was checked.
        await storage.saveBackup({
          createdAt: clock.now(),
          reason: 'pre-repair',
          payload: await diskSnapshot(),
        });
        const { state, runs } = plan.value;
        const revision = await storage.save(createSnapshot(state, clock.now()), {
          expectedRevision: readRevision(stored),
          // An older record carries its runs: they move to the run store with it.
          ...(runs !== null ? { replaceRuns: runs } : {}),
        });
        if (runs !== null) app.update({ runStore: { state: 'ready', unreadable: [] } });
        adopt(state, revision, runs !== null ? fresh(runs) : await loadRuns(state));
        return ok({ repaired: plan.value.changes.map((change) => change.description) });
      } catch (error) {
        return err(storageFailure(error));
      } finally {
        app.update({ operation: null });
      }
    },

    async resetWorkspace() {
      const allowed = checkReplaceable();
      if (!allowed.ok) return allowed;
      return replaceWorkspace('resetting', createSeed(), [], allowed.value.persistent, true);
    },

    async retrySave() {
      await autosaver.retry();
      await runPersister.retry();
    },

    async keepThisVersion() {
      // Never take agent history backwards: if another tab recorded executions or
      // decisions this tab does not have, keeping this version would undo them.
      // (Runs are in their own store since Phase 2.3; this never touches them.)
      try {
        const disk = await readDisk();
        const mine = workspace.getState();
        if (disk && newerAgentHistory(disk.state, mine)) {
          app.update({
            save: {
              state: 'error',
              kind: 'conflict',
              message:
                'Another tab recorded AI employee activity (actions or approval decisions) that this tab does not have. Keeping this version would undo it, so reload this tab instead.',
            },
          });
          return;
        }
      } catch {
        // Unreadable: fall through to the normal overwrite, which keeps a backup first.
      }
      await autosaver.overwrite();
    },

    flush: flushAll,

    isPersisted() {
      const { phase, save, runSave } = app.getState();
      if (phase.status !== 'ready' || phase.storage !== 'persistent') return false;
      return (
        save.state !== 'error' &&
        runSave.state !== 'error' &&
        autosaver.current().clean &&
        runPersister.current().clean
      );
    },

    async syncFromDisk() {
      const { phase, operation } = app.getState();
      if (phase.status !== 'ready' || phase.storage !== 'persistent' || operation !== null) {
        return 'unavailable';
      }
      await autosaver.flush();
      const before = autosaver.current();
      if (!before.clean) return 'dirty';
      let disk: Awaited<ReturnType<typeof readDisk>>;
      try {
        disk = await readDisk();
      } catch {
        return 'unavailable';
      }
      if (!disk) return 'unavailable';
      if (disk.revision === before.revision) return 'current';
      const now = autosaver.current();
      if (!now.clean || now.revision !== before.revision) return 'dirty';
      // Rebase first, so adopting the newer copy is not written straight back.
      autosaver.rebase(disk.state, disk.revision);
      workspace.setState(disk.state);
      app.update({ save: { state: 'saved', at: clock.now() } });
      return 'updated';
    },

    async syncRuns(query = {}) {
      const { phase, operation } = app.getState();
      if (phase.status !== 'ready' || phase.storage !== 'persistent' || operation !== null) {
        return false;
      }
      await runPersister.flush();
      let raw: unknown[];
      try {
        raw = await storage.loadRuns({
          ...(query.employeeId === undefined ? {} : { employeeId: query.employeeId }),
          ...(query.status === undefined ? {} : { status: query.status }),
          ...(query.ids === undefined ? {} : { ids: query.ids }),
        });
      } catch {
        return false;
      }
      const state = workspace.getState();
      const known = runPersister.current();
      let next = [...runCache.getState()];
      let changed = false;
      let complete = true;
      const onDisk = new Set<string>();
      for (const record of raw) {
        const decoded = decodeRun(record);
        const version = readVersion(record);
        if (!decoded.ok || version === null) {
          complete = false;
          continue;
        }
        const run = decoded.value;
        onDisk.add(run.id);
        if (!query.reload && known.versions.get(run.id) === version) continue;
        const index = next.findIndex((item) => item.id === run.id);
        const local = index === -1 ? undefined : next[index];
        // This tab changed it and has not saved: never replaced here — unless storage
        // already refused that write as stale, in which case the copy on disk wins
        // and this tab's stale changes are dropped (a stale owner never overwrites).
        if (
          local &&
          known.saved.get(run.id) !== local &&
          !query.reload &&
          !known.conflicts.has(run.id)
        ) {
          complete = false;
          continue;
        }
        // Checked against this tab's workspace; if it refers to newer business data
        // this tab has not loaded yet, it is taken on a later sync.
        if (!validateRunInWorkspace(run, state).ok) {
          complete = false;
          continue;
        }
        next = local ? next.map((item, at) => (at === index ? run : item)) : [...next, run];
        runPersister.adopt(run, version);
        changed = true;
      }
      // A full read (everything, or one employee's): runs this tab saved that are no
      // longer on disk were pruned or replaced elsewhere.
      if (query.ids === undefined && query.status === undefined) {
        next = next.filter((run) => {
          const inScope = query.employeeId === undefined || run.employeeId === query.employeeId;
          if (!inScope || onDisk.has(run.id)) return true;
          const saved = known.saved.get(run.id);
          if (saved === run || query.reload) {
            runPersister.forget(run.id);
            changed = true;
            return false;
          }
          return true; // new in this tab, not written yet
        });
      }
      if (changed) {
        next.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
        runCache.setState(next);
        void runPersister.retry(); // clears a resolved conflict from the status
      }
      return complete;
    },

    async runStats() {
      try {
        return ok(await storage.runStats());
      } catch (error) {
        return err(storageFailure(error));
      }
    },
  };
}

/** Structural equality of JSON-like values; key order and `undefined` properties do not matter. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => sameValue(item, b[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = (value: Record<string, unknown>) =>
    Object.keys(value).filter((key) => value[key] !== undefined);
  const leftKeys = keys(left);
  return (
    leftKeys.length === keys(right).length &&
    leftKeys.every((key) => sameValue(left[key], right[key]))
  );
}

/** Whether `disk` has agent activity that `mine` lacks (so overwriting would lose it). */
function newerAgentHistory(disk: WorkspaceState, mine: WorkspaceState): boolean {
  const myExecutions = new Set(mine.executions.map((execution) => execution.id));
  const myApprovals = new Map(mine.approvals.map((approval) => [approval.id, approval]));
  return (
    disk.executions.some((execution) => !myExecutions.has(execution.id)) ||
    disk.approvals.some((approval) => {
      const own = myApprovals.get(approval.id);
      return !own || (own.status === 'pending' && approval.status !== 'pending');
    })
  );
}
