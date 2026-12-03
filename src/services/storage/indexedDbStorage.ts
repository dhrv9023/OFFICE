import { openDB, type IDBPDatabase, type IDBPTransaction } from 'idb';
import { upgradeRunRecord } from '@/domain/snapshot/migrations';
import {
  ACTIVE_STORED_STATUSES,
  conflictError,
  MAX_BACKUPS,
  readRevision,
  readVersion,
  runConflictError,
  StorageError,
  type BackupRecord,
  type RunQuery,
  type StorageErrorKind,
  type StorageService,
} from './types';

export const DATABASE_NAME = 'project-hq';

/**
 * Version of the database STRUCTURE (object stores and indexes). This is separate
 * from the snapshot schema version, which describes the shape of the data inside.
 * Bump it and add an entry to DATABASE_UPGRADES whenever a store is added or changed.
 */
export const DATABASE_VERSION = 3;

export const WORKSPACE_STORE = 'workspace';
export const BACKUP_STORE = 'backups';
/** Agent runs (Phase 2.3), keyed by run ID, one record per run with its own version. */
export const RUN_STORE = 'runs';
/** The single workspace record is stored under this key. */
export const WORKSPACE_KEY = 'current';

export type DatabaseUpgrade = (
  database: IDBPDatabase,
  transaction: IDBPTransaction<unknown, string[], 'versionchange'>,
) => void;

/**
 * One step per database version, applied in order from the version found on disk.
 * Steps only ever ADD or TRANSFORM: they never drop the workspace record. If a step
 * throws, the browser aborts the whole upgrade and the old database is left intact.
 */
export const DATABASE_UPGRADES: Readonly<Record<number, DatabaseUpgrade>> = {
  1: (database) => {
    database.createObjectStore(WORKSPACE_STORE, { keyPath: 'id' });
    database.createObjectStore(BACKUP_STORE, { keyPath: 'id', autoIncrement: true });
  },
  // Phase 2.3: an empty run store. Runs still embedded in the workspace record are
  // moved by the workspace lifecycle (validated, backed up, in one transaction
  // with the rewritten workspace record), never here.
  2: (database) => {
    const runs = database.createObjectStore(RUN_STORE, { keyPath: 'id' });
    runs.createIndex('employeeId', 'employeeId');
    runs.createIndex('status', 'status');
    runs.createIndex('startedAt', 'startedAt');
  },
  // Phase 2.4: every stored run gains a plan, a deliverable and a tool-call count
  // (upgradeRunRecord), inside the upgrade transaction: all or nothing. Also makes
  // a Phase 2.3 build refuse this database instead of dropping plans it cannot read.
  3: (_database, transaction) => {
    const store = transaction.objectStore(RUN_STORE);
    void (async () => {
      try {
        let cursor = await store.openCursor();
        while (cursor) {
          const upgraded = upgradeRunRecord(cursor.value);
          if (upgraded !== cursor.value) await cursor.update(upgraded);
          cursor = await cursor.continue();
        }
      } catch {
        transaction.abort(); // the old database stays exactly as it was
      }
    })();
  },
};

const byStart = (a: unknown, b: unknown): number =>
  String((a as { startedAt?: unknown }).startedAt).localeCompare(
    String((b as { startedAt?: unknown }).startedAt),
  );

export interface IndexedDbStorageOptions {
  readonly name?: string;
  readonly version?: number;
  readonly upgrades?: Readonly<Record<number, DatabaseUpgrade>>;
}

/** Maps a browser storage failure onto a StorageError, keeping the original as `cause`. */
export function toStorageError(error: unknown, fallback: StorageErrorKind): StorageError {
  if (error instanceof StorageError) return error;
  const name = error instanceof Error ? error.name : '';
  const reason = error instanceof Error && error.message ? ` (${error.message})` : '';

  if (name === 'QuotaExceededError') {
    return new StorageError(
      'quota_exceeded',
      'The browser has run out of storage space for Project HQ. Free up space, or export the workspace to keep a copy.',
      { cause: error },
    );
  }
  if (name === 'VersionError') {
    return new StorageError(
      'newer_version',
      'The saved data was created by a newer version of Project HQ. Update the app to open it.',
      { cause: error },
    );
  }
  const messages: Record<StorageErrorKind, string> = {
    unavailable: 'Browser storage is not available.',
    open_failed: 'The workspace database could not be opened.',
    newer_version: 'The saved data was created by a newer version of Project HQ.',
    blocked: 'The workspace database is in use by another tab.',
    read_failed: 'The saved workspace could not be read.',
    write_failed: 'The workspace could not be saved.',
    quota_exceeded: 'The browser has run out of storage space.',
    conflict: 'The saved workspace changed unexpectedly.',
  };
  return new StorageError(fallback, `${messages[fallback]}${reason}`, { cause: error });
}

export function createIndexedDbStorage(options: IndexedDbStorageOptions = {}): StorageService {
  const name = options.name ?? DATABASE_NAME;
  const version = options.version ?? DATABASE_VERSION;
  const upgrades = options.upgrades ?? DATABASE_UPGRADES;

  let connection: Promise<IDBPDatabase> | null = null;

  const openConnection = (): Promise<IDBPDatabase> =>
    new Promise<IDBPDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(
          new StorageError(
            'unavailable',
            'This browser does not provide IndexedDB, so the workspace cannot be saved.',
          ),
        );
        return;
      }

      openDB(name, version, {
        upgrade(database, oldVersion, newVersion, transaction) {
          // A failed step aborts this transaction; the failure is reported through openDB.
          transaction.done.catch(() => undefined);
          for (let step = oldVersion + 1; step <= (newVersion ?? version); step += 1) {
            const upgrade = upgrades[step];
            if (!upgrade) throw new Error(`No database upgrade is defined for version ${step}.`);
            upgrade(database, transaction);
          }
        },
        blocked() {
          // An older version is open elsewhere and the upgrade cannot start.
          reject(
            new StorageError(
              'blocked',
              'Project HQ is open in another tab that is using an older version. Close the other tabs and try again.',
            ),
          );
        },
        blocking() {
          // A newer version wants to upgrade: step aside so it is not blocked.
          void connection?.then((database) => {
            database.close();
          });
          connection = null;
        },
        terminated() {
          connection = null;
        },
      }).then(resolve, (error: unknown) => {
        reject(toStorageError(error, 'open_failed'));
      });
    });

  const connect = (): Promise<IDBPDatabase> => {
    connection ??= openConnection().catch((error: unknown) => {
      connection = null;
      throw error;
    });
    return connection;
  };

  return {
    kind: 'indexeddb',

    async open() {
      await connect();
    },

    async checkAvailability() {
      try {
        await connect();
        return { available: true };
      } catch (error) {
        return { available: false, error: toStorageError(error, 'unavailable') };
      }
    },

    async load() {
      const database = await connect();
      try {
        const record: unknown = await database.get(WORKSPACE_STORE, WORKSPACE_KEY);
        return record ?? null;
      } catch (error) {
        throw toStorageError(error, 'read_failed');
      }
    },

    async save(snapshot, { expectedRevision, clearBackups, replaceRuns }) {
      const database = await connect();
      try {
        // One transaction: the revision check, the write, the backup clean-up and
        // (migration, import, reset) the run store replacement either all happen
        // or none do.
        const transaction = database.transaction(
          [WORKSPACE_STORE, BACKUP_STORE, RUN_STORE],
          'readwrite',
        );
        const store = transaction.objectStore(WORKSPACE_STORE);
        const currentRevision = readRevision(await store.get(WORKSPACE_KEY));

        if (expectedRevision !== 'any' && currentRevision !== expectedRevision) {
          transaction.abort();
          await transaction.done.catch(() => undefined);
          throw conflictError(expectedRevision, currentRevision);
        }

        const revision = (currentRevision ?? 0) + 1;
        await store.put({ id: WORKSPACE_KEY, ...snapshot, revision });
        if (clearBackups === true) await transaction.objectStore(BACKUP_STORE).clear();
        if (replaceRuns) {
          const runs = transaction.objectStore(RUN_STORE);
          await runs.clear();
          for (const run of replaceRuns) await runs.add({ ...run, version: 1 });
        }
        await transaction.done;
        return revision;
      } catch (error) {
        throw toStorageError(error, 'write_failed');
      }
    },

    async clear() {
      const database = await connect();
      try {
        const transaction = database.transaction(
          [WORKSPACE_STORE, BACKUP_STORE, RUN_STORE],
          'readwrite',
        );
        await transaction.objectStore(WORKSPACE_STORE).clear();
        await transaction.objectStore(BACKUP_STORE).clear();
        await transaction.objectStore(RUN_STORE).clear();
        await transaction.done;
      } catch (error) {
        throw toStorageError(error, 'write_failed');
      }
    },

    async saveBackup(backup) {
      const database = await connect();
      try {
        const transaction = database.transaction(BACKUP_STORE, 'readwrite');
        await transaction.store.add(backup);
        const keys = await transaction.store.getAllKeys();
        for (const key of keys.slice(0, Math.max(0, keys.length - MAX_BACKUPS))) {
          await transaction.store.delete(key);
        }
        await transaction.done;
      } catch (error) {
        throw toStorageError(error, 'write_failed');
      }
    },

    async listBackups() {
      const database = await connect();
      try {
        return (await database.getAll(BACKUP_STORE)) as BackupRecord[];
      } catch (error) {
        throw toStorageError(error, 'read_failed');
      }
    },

    async loadRuns(query: RunQuery = {}) {
      const database = await connect();
      try {
        const transaction = database.transaction(RUN_STORE);
        let records: unknown[];
        if (query.ids) {
          records = [];
          for (const id of query.ids) {
            const record: unknown = await transaction.store.get(id);
            if (record !== undefined) records.push(record);
          }
        } else if (query.employeeId !== undefined) {
          records = await transaction.store.index('employeeId').getAll(query.employeeId);
        } else if (query.status !== undefined) {
          records = await transaction.store.index('status').getAll(query.status);
        } else {
          records = await transaction.store.index('startedAt').getAll();
        }
        await transaction.done;
        if (query.status !== undefined) {
          records = records.filter(
            (record) => (record as { status?: unknown }).status === query.status,
          );
        }
        return records.sort(byStart);
      } catch (error) {
        throw toStorageError(error, 'read_failed');
      }
    },

    async putRun(run, { expectedVersion }) {
      const database = await connect();
      try {
        // One transaction: the version check and the write happen together, so two
        // writers of the same run can never both succeed from the same version.
        const transaction = database.transaction(RUN_STORE, 'readwrite');
        const current = readVersion(await transaction.store.get(run.id));
        if (current !== expectedVersion) {
          transaction.abort();
          await transaction.done.catch(() => undefined);
          throw runConflictError(run.id, expectedVersion, current);
        }
        const version = (current ?? 0) + 1;
        await transaction.store.put({ ...run, version });
        await transaction.done;
        return version;
      } catch (error) {
        throw toStorageError(error, 'write_failed');
      }
    },

    async deleteRun(id, { expectedVersion }) {
      const database = await connect();
      try {
        const transaction = database.transaction(RUN_STORE, 'readwrite');
        const record: unknown = await transaction.store.get(id);
        const ended =
          typeof record === 'object' &&
          record !== null &&
          !ACTIVE_STORED_STATUSES.has(String((record as { status?: unknown }).status));
        if (readVersion(record) !== expectedVersion || !ended) {
          transaction.abort();
          await transaction.done.catch(() => undefined);
          return false;
        }
        await transaction.store.delete(id);
        await transaction.done;
        return true;
      } catch (error) {
        throw toStorageError(error, 'write_failed');
      }
    },

    async loadAll() {
      const database = await connect();
      try {
        const transaction = database.transaction([WORKSPACE_STORE, RUN_STORE]);
        const record: unknown = await transaction.objectStore(WORKSPACE_STORE).get(WORKSPACE_KEY);
        const runs: unknown[] = await transaction.objectStore(RUN_STORE).getAll();
        await transaction.done;
        return { record: record ?? null, runs: runs.sort(byStart) };
      } catch (error) {
        throw toStorageError(error, 'read_failed');
      }
    },

    async runStats() {
      const database = await connect();
      try {
        const transaction = database.transaction(RUN_STORE);
        const total = await transaction.store.count();
        let active = 0;
        for (const status of ACTIVE_STORED_STATUSES) {
          active += await transaction.store.index('status').count(status);
        }
        await transaction.done;
        return { total, active };
      } catch (error) {
        throw toStorageError(error, 'read_failed');
      }
    },

    close() {
      void connection?.then(
        (database) => {
          database.close();
        },
        () => undefined,
      );
      connection = null;
    },
  };
}
