import {
  ACTIVE_STORED_STATUSES,
  conflictError,
  MAX_BACKUPS,
  readRevision,
  readVersion,
  runConflictError,
  type BackupRecord,
  type StorageService,
} from './types';

/**
 * A StorageService that keeps everything in memory, with the same revision,
 * per-run version and conflict semantics as the IndexedDB one. Used by tests, and
 * proof that the persistence layer is replaceable. Data is copied on the way in
 * and out, like a real database, so callers can never share object references
 * with "disk".
 */
export function createMemoryStorage(): StorageService {
  let record: unknown = null;
  let backups: BackupRecord[] = [];
  /** Run store (Phase 2.3): id → stored record (with `version`). */
  let runs = new Map<string, Record<string, unknown>>();

  const sorted = (items: Iterable<Record<string, unknown>>) =>
    [...items].sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));

  return {
    kind: 'memory',

    open: () => Promise.resolve(),

    checkAvailability: () => Promise.resolve({ available: true }),

    load: () => Promise.resolve(structuredClone(record)),

    save(snapshot, { expectedRevision, clearBackups, replaceRuns }) {
      const currentRevision = readRevision(record);
      if (expectedRevision !== 'any' && currentRevision !== expectedRevision) {
        return Promise.reject(conflictError(expectedRevision, currentRevision));
      }
      const revision = (currentRevision ?? 0) + 1;
      record = structuredClone({ id: 'current', ...snapshot, revision });
      if (clearBackups === true) backups = [];
      if (replaceRuns) {
        runs = new Map(replaceRuns.map((run) => [run.id, structuredClone({ ...run, version: 1 })]));
      }
      return Promise.resolve(revision);
    },

    clear() {
      record = null;
      backups = [];
      runs = new Map();
      return Promise.resolve();
    },

    saveBackup(backup) {
      backups = [...backups, structuredClone(backup)].slice(-MAX_BACKUPS);
      return Promise.resolve();
    },

    listBackups: () => Promise.resolve(structuredClone(backups)),

    loadRuns(query = {}) {
      let found = sorted(runs.values());
      if (query.ids) {
        const wanted = new Set(query.ids);
        found = found.filter((item) => wanted.has(String(item.id)));
      }
      if (query.employeeId !== undefined) {
        found = found.filter((item) => item.employeeId === query.employeeId);
      }
      if (query.status !== undefined) found = found.filter((item) => item.status === query.status);
      return Promise.resolve(structuredClone(found));
    },

    putRun(run, { expectedVersion }) {
      const current = readVersion(runs.get(run.id));
      if (current !== expectedVersion) {
        return Promise.reject(runConflictError(run.id, expectedVersion, current));
      }
      const version = (current ?? 0) + 1;
      runs.set(run.id, structuredClone({ ...run, version }));
      return Promise.resolve(version);
    },

    deleteRun(id, { expectedVersion }) {
      const stored = runs.get(id);
      if (
        !stored ||
        readVersion(stored) !== expectedVersion ||
        ACTIVE_STORED_STATUSES.has(String(stored.status))
      ) {
        return Promise.resolve(false);
      }
      runs.delete(id);
      return Promise.resolve(true);
    },

    loadAll: () => Promise.resolve(structuredClone({ record, runs: sorted(runs.values()) })),

    runStats() {
      const all = [...runs.values()];
      return Promise.resolve({
        total: all.length,
        active: all.filter((item) => ACTIVE_STORED_STATUSES.has(String(item.status))).length,
      });
    },

    close: () => undefined,
  };
}
