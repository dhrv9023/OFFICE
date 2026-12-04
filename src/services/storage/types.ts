import type { WorkspaceSnapshot } from '@/domain/snapshot/format';
import type { ChangeSet } from '@/domain/rules/tenancy';
import type { Run } from '@/domain/types';

export type StorageErrorKind =
  /** The browser has no usable IndexedDB (disabled, private mode, unsupported). */
  | 'unavailable'
  /** The database could not be opened or upgraded. */
  | 'open_failed'
  /** The database was created by a newer version of the app. */
  | 'newer_version'
  /** Another tab is holding an older version of the database open. */
  | 'blocked'
  | 'read_failed'
  | 'write_failed'
  /** The browser refused the write because the storage quota is exhausted. */
  | 'quota_exceeded'
  /** The saved copy changed underneath us (typically another tab). Nothing was written. */
  | 'conflict';

export class StorageError extends Error {
  readonly kind: StorageErrorKind;

  constructor(kind: StorageErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'StorageError';
    this.kind = kind;
  }
}

/** Flattens any thrown value into something that can be stored in state and shown. */
export function describeStorageError(error: unknown): { kind: StorageErrorKind; message: string } {
  if (error instanceof StorageError) return { kind: error.kind, message: error.message };
  return {
    kind: 'write_failed',
    message: error instanceof Error ? error.message : 'An unknown storage error occurred.',
  };
}

export interface SaveOptions {
  /**
   * Optimistic concurrency check, evaluated inside the write transaction:
   *  - a number: the saved copy must currently be at exactly this revision;
   *  - `null`:   there must be no saved copy yet;
   *  - `'any'`:  overwrite whatever is there (import and reset only).
   * A mismatch rejects with a `conflict` StorageError and writes nothing.
   */
  readonly expectedRevision: number | null | 'any';
  /** Also delete all backups, in the same transaction (reset). */
  readonly clearBackups?: boolean;
  /**
   * Phase 2.3: replace the WHOLE run store with these runs (each at version 1), in
   * the same transaction as the workspace record: migration, import and reset.
   * Omitted = the run store is not touched.
   */
  readonly replaceRuns?: readonly Run[];
  /**
   * Phase 2.8: the entity-level changes from the state at `expectedRevision` to
   * this snapshot, when the writer knows them (autosave). A row-level backend
   * applies these instead of replacing the whole record; IndexedDB ignores them
   * and writes the snapshot. Omitted for whole replacements (seed, import, reset).
   */
  readonly changes?: ChangeSet;
}

/** Which stored runs to read (Phase 2.3; served from the store's indexes). */
export interface RunQuery {
  readonly employeeId?: string;
  readonly status?: string;
  readonly ids?: readonly string[];
}

/** Counts reported to the founder (Settings → Storage). */
export interface RunStoreStats {
  readonly total: number;
  readonly active: number;
}

export type BackupReason = 'pre-migration' | 'pre-repair' | 'pre-overwrite';

/** One run as kept in the run store: the record plus its storage-owned version. */
export type StoredRun = Run & { readonly version: number };

export interface BackupRecord {
  readonly createdAt: string;
  readonly reason: BackupReason;
  /** The saved record exactly as it was found. */
  readonly payload: unknown;
}

/**
 * Durable storage for one workspace. Implementations know nothing about business
 * rules or application state: they store and return snapshots, and report failure
 * by rejecting with a `StorageError`.
 *
 * The storage owns the `revision` counter: every successful save increments it and
 * returns the new value. Callers pass the revision they last saw, which is what
 * makes stale writes detectable.
 */
export interface StorageService {
  readonly kind: 'indexeddb' | 'memory';
  /** Opens (creating or upgrading if needed) the database. Safe to call repeatedly. */
  open(): Promise<void>;
  /** Whether storage can be used right now. Never rejects. */
  checkAvailability(): Promise<{ available: true } | { available: false; error: StorageError }>;
  /**
   * The saved record exactly as stored, or null when nothing has been saved.
   * The result is UNTRUSTED: validate it with `restoreWorkspace` before use.
   */
  load(): Promise<unknown>;
  /** Atomically replaces the saved workspace. Resolves with the new revision. */
  save(snapshot: WorkspaceSnapshot, options: SaveOptions): Promise<number>;
  /** Deletes the saved workspace and all backups. */
  clear(): Promise<void>;
  /** Keeps a copy of a record that is about to be replaced. Only the newest few are kept. */
  saveBackup(backup: BackupRecord): Promise<void>;
  listBackups(): Promise<BackupRecord[]>;

  /* ── Agent runs (Phase 2.3): an independent store with a version per run ── */

  /**
   * Stored runs matching the query (all when omitted), oldest `startedAt` first,
   * each with its `version`. UNTRUSTED: decode and validate before use.
   */
  loadRuns(query?: RunQuery): Promise<unknown[]>;
  /**
   * Compare-and-swap write of one run: `expectedVersion` is the version this
   * writer last saw (`null` = the run must not exist yet). A mismatch rejects with
   * `conflict` and writes nothing. Resolves with the new version. Never touches
   * the workspace record.
   */
  putRun(run: Run, options: { expectedVersion: number | null }): Promise<number>;
  /** Deletes one run if it is still at `expectedVersion` and has ended (history cap). */
  deleteRun(id: string, options: { expectedVersion: number }): Promise<boolean>;
  /** The workspace record and every stored run, read in ONE transaction (a consistent export). */
  loadAll(): Promise<{ record: unknown; runs: unknown[] }>;
  runStats(): Promise<RunStoreStats>;
  close(): void;
}

/** Statuses of runs that have not ended (kept in sync with the domain's active set). */
export const ACTIVE_STORED_STATUSES: ReadonlySet<string> = new Set([
  'preparing',
  'running',
  'waiting_for_approval',
]);

export function runConflictError(id: string, expected: number | null, actual: number | null) {
  const describe = (version: number | null): string =>
    version === null ? 'not saved' : `version ${version}`;
  return new StorageError(
    'conflict',
    `Run ${id} changed since this tab last saw it (expected ${describe(expected)}, found ${describe(actual)}). Another tab may have written it; nothing was overwritten.`,
  );
}

/** The version of a stored run, or null if it has none that can be trusted. */
export function readVersion(record: unknown): number | null {
  if (typeof record !== 'object' || record === null) return null;
  const { version } = record as { version?: unknown };
  return typeof version === 'number' && Number.isInteger(version) && version >= 1 ? version : null;
}

/** How many backups are retained. */
export const MAX_BACKUPS = 3;

/** The revision of a stored record, or null if it has none that can be trusted. */
export function readRevision(record: unknown): number | null {
  if (typeof record !== 'object' || record === null) return null;
  const { revision } = record as { revision?: unknown };
  return typeof revision === 'number' && Number.isInteger(revision) && revision >= 1
    ? revision
    : null;
}

export function conflictError(expected: number | null, actual: number | null): StorageError {
  const describe = (revision: number | null): string =>
    revision === null ? 'no saved copy' : `revision ${revision}`;
  return new StorageError(
    'conflict',
    `The saved workspace changed since it was loaded (expected ${describe(expected)}, found ${describe(actual)}). It may be open in another tab. Reload to continue.`,
  );
}
