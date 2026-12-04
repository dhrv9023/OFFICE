import { openDB } from 'idb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSeedWorkspace } from '@/domain/seed';
import { createSnapshot, type WorkspaceSnapshot } from '@/domain/snapshot/format';
import {
  BACKUP_STORE,
  createIndexedDbStorage,
  DATABASE_UPGRADES,
  DATABASE_VERSION,
  RUN_STORE,
  toStorageError,
  WORKSPACE_KEY,
  WORKSPACE_STORE,
  type DatabaseUpgrade,
} from './indexedDbStorage';
import { createMemoryStorage } from './memoryStorage';
import type { Run } from '@/domain/types';
import { MAX_BACKUPS, StorageError, type StorageService } from './types';

let databaseCounter = 0;
const freshName = (): string => `project-hq-test-${++databaseCounter}`;

const opened: StorageService[] = [];
const track = (storage: StorageService): StorageService => {
  opened.push(storage);
  return storage;
};
afterEach(() => {
  for (const storage of opened.splice(0)) storage.close();
  vi.unstubAllGlobals();
});

const snapshot = (savedAt = '2026-02-01T10:00:00.000Z'): WorkspaceSnapshot =>
  createSnapshot(createSeedWorkspace(), savedAt);

/** A minimal valid run record (Phase 2.3 run store). */
const runRecord = (id: string, fields: Partial<Run> = {}): Run => ({
  id: id as Run['id'],
  employeeId: 'emp_ryan_miller',
  origin: 'instruction',
  instruction: `Instruction ${id}`,
  messageId: null,
  retryOf: null,
  continuesRunId: null,
  link: null,
  status: 'completed',
  providerId: 'gemini',
  model: 'm',
  startedAt: '2026-02-01T10:00:00.000Z',
  updatedAt: '2026-02-01T10:00:00.000Z',
  endedAt: '2026-02-01T10:01:00.000Z',
  iterations: 1,
  activeMs: 10,
  usage: { inputTokens: 1, outputTokens: 1, costUsd: null },
  steps: [],
  pendingExecutionIds: [],
  result: 'ok',
  error: null,
  transcript: [{ role: 'user', content: 'hi' }],
  plan: null,
  deliverable: null,
  toolCalls: 0,
  ...fields,
});

const stepNote = (outcome: string) => ({
  at: '2026-02-01T10:00:30.000Z',
  kind: 'note' as const,
  name: 'test',
  input: '',
  outcome,
  status: 'ok' as const,
  executionId: null,
});

async function rejection(promise: Promise<unknown>): Promise<StorageError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(StorageError);
    return error as StorageError;
  }
  throw new Error('Expected the operation to fail.');
}

describe.each([
  ['IndexedDB', () => track(createIndexedDbStorage({ name: freshName() }))],
  ['memory', () => track(createMemoryStorage())],
] as const)('%s storage', (_label, create) => {
  it('opens, and reports nothing saved yet', async () => {
    const storage = create();
    await storage.open();
    await storage.open();
    expect(await storage.checkAvailability()).toEqual({ available: true });
    expect(await storage.load()).toBeNull();
    expect(await storage.listBackups()).toEqual([]);
  });

  it('saves and loads a snapshot, numbering revisions from 1', async () => {
    const storage = create();
    expect(await storage.save(snapshot(), { expectedRevision: null })).toBe(1);
    expect(await storage.load()).toEqual({ id: WORKSPACE_KEY, ...snapshot(), revision: 1 });

    const later = snapshot('2026-02-01T11:00:00.000Z');
    expect(await storage.save(later, { expectedRevision: 1 })).toBe(2);
    expect(await storage.load()).toEqual({ id: WORKSPACE_KEY, ...later, revision: 2 });
  });

  it('refuses a stale write and keeps the newer data', async () => {
    const storage = create();
    await storage.save(snapshot(), { expectedRevision: null });
    await storage.save(snapshot('2026-02-01T11:00:00.000Z'), { expectedRevision: 1 });

    const stale = await rejection(
      storage.save(snapshot('2026-02-01T09:00:00.000Z'), { expectedRevision: 1 }),
    );
    expect(stale.kind).toBe('conflict');
    expect(stale.message).toMatch(/expected revision 1, found revision 2/);

    const firstRunRace = await rejection(storage.save(snapshot(), { expectedRevision: null }));
    expect(firstRunRace.kind).toBe('conflict');

    expect(await storage.load()).toMatchObject({
      savedAt: '2026-02-01T11:00:00.000Z',
      revision: 2,
    });
  });

  it("overwrites anything with expectedRevision 'any'", async () => {
    const storage = create();
    expect(await storage.save(snapshot(), { expectedRevision: 'any' })).toBe(1);
    expect(await storage.save(snapshot(), { expectedRevision: 'any' })).toBe(2);
  });

  it(`keeps only the newest ${MAX_BACKUPS} backups, and can clear them with a save`, async () => {
    const storage = create();
    for (let index = 1; index <= MAX_BACKUPS + 2; index++) {
      await storage.saveBackup({
        createdAt: `t${index}`,
        reason: 'pre-migration',
        payload: { index },
      });
    }
    const backups = await storage.listBackups();
    expect(backups.map((backup) => backup.createdAt)).toEqual(['t3', 't4', 't5']);

    await storage.save(snapshot(), { expectedRevision: 'any', clearBackups: true });
    expect(await storage.listBackups()).toEqual([]);
  });

  it('clears the workspace and backups', async () => {
    const storage = create();
    await storage.save(snapshot(), { expectedRevision: null });
    await storage.saveBackup({ createdAt: 't', reason: 'pre-migration', payload: null });
    await storage.clear();
    expect(await storage.load()).toBeNull();
    expect(await storage.listBackups()).toEqual([]);
  });

  /* ── Run store (Phase 2.3) ── */

  it('writes runs with a version per run, refusing a stale writer', async () => {
    const storage = create();
    const run = runRecord('run_a', { status: 'running', endedAt: null });
    expect(await storage.putRun(run, { expectedVersion: null })).toBe(1);
    // Creating it again "from nothing" is a stale write.
    expect((await rejection(storage.putRun(run, { expectedVersion: null }))).kind).toBe('conflict');
    const owner = { ...run, steps: [{ ...stepNote('owner') }] };
    expect(await storage.putRun(owner, { expectedVersion: 1 })).toBe(2);
    const stale = { ...run, steps: [{ ...stepNote('stale') }] };
    expect((await rejection(storage.putRun(stale, { expectedVersion: 1 }))).kind).toBe('conflict');
    const [stored] = await storage.loadRuns({ ids: ['run_a'] });
    expect(stored).toMatchObject({ version: 2, steps: [{ outcome: 'owner' }] });
  });

  it('keeps run writes and workspace saves independent', async () => {
    const storage = create();
    expect(await storage.save(snapshot(), { expectedRevision: null })).toBe(1);
    await storage.putRun(runRecord('run_a'), { expectedVersion: null });
    await storage.putRun(runRecord('run_b'), { expectedVersion: null });
    // A run write does not move the workspace revision…
    expect(await storage.load()).toMatchObject({ revision: 1 });
    // …and a workspace save does not touch the runs.
    expect(await storage.save(snapshot('2026-02-01T11:00:00.000Z'), { expectedRevision: 1 })).toBe(
      2,
    );
    expect((await storage.loadRuns()).map((item) => (item as Run).id)).toEqual(['run_a', 'run_b']);
  });

  it('replaces the run store atomically with the workspace, or not at all', async () => {
    const storage = create();
    await storage.save(snapshot(), { expectedRevision: null });
    await storage.putRun(runRecord('run_old'), { expectedVersion: null });
    // A stale revision aborts the whole transaction: the runs are untouched.
    await rejection(
      storage.save(snapshot(), { expectedRevision: 7, replaceRuns: [runRecord('run_new')] }),
    );
    expect((await storage.loadRuns()).map((item) => (item as Run).id)).toEqual(['run_old']);
    await storage.save(snapshot(), { expectedRevision: 1, replaceRuns: [runRecord('run_new')] });
    expect(await storage.loadRuns()).toEqual([{ ...runRecord('run_new'), version: 1 }]);
  });

  it('answers queries by employee, status and ID from its indexes, oldest first', async () => {
    const storage = create();
    const at = (minute: number) => `2026-02-01T10:${String(minute).padStart(2, '0')}:00.000Z`;
    await storage.putRun(runRecord('run_3', { startedAt: at(3) }), { expectedVersion: null });
    await storage.putRun(
      runRecord('run_1', { startedAt: at(1), status: 'running', endedAt: null }),
      { expectedVersion: null },
    );
    await storage.putRun(runRecord('run_2', { startedAt: at(2), employeeId: 'emp_sarah_chen' }), {
      expectedVersion: null,
    });
    const ids = (records: unknown[]) => records.map((item) => (item as Run).id);
    expect(ids(await storage.loadRuns())).toEqual(['run_1', 'run_2', 'run_3']);
    expect(ids(await storage.loadRuns({ employeeId: 'emp_ryan_miller' }))).toEqual([
      'run_1',
      'run_3',
    ]);
    expect(ids(await storage.loadRuns({ status: 'running' }))).toEqual(['run_1']);
    expect(ids(await storage.loadRuns({ ids: ['run_3', 'run_x'] }))).toEqual(['run_3']);
    expect(await storage.runStats()).toEqual({ total: 3, active: 1 });
  });

  it('deletes only finished runs still at the expected version (history cap)', async () => {
    const storage = create();
    await storage.putRun(runRecord('run_done'), { expectedVersion: null });
    await storage.putRun(runRecord('run_live', { status: 'running', endedAt: null }), {
      expectedVersion: null,
    });
    expect(await storage.deleteRun('run_live', { expectedVersion: 1 })).toBe(false);
    expect(await storage.deleteRun('run_done', { expectedVersion: 2 })).toBe(false);
    expect(await storage.deleteRun('run_done', { expectedVersion: 1 })).toBe(true);
    expect((await storage.loadRuns()).map((item) => (item as Run).id)).toEqual(['run_live']);
  });

  it('reads the workspace and every run in one snapshot, and clears both', async () => {
    const storage = create();
    await storage.save(snapshot(), { expectedRevision: null });
    await storage.putRun(runRecord('run_a'), { expectedVersion: null });
    const all = await storage.loadAll();
    expect(all.record).toMatchObject({ revision: 1 });
    expect(all.runs).toEqual([{ ...runRecord('run_a'), version: 1 }]);
    await storage.clear();
    expect(await storage.loadAll()).toEqual({ record: null, runs: [] });
  });

  it('never shares object references with stored data', async () => {
    const storage = create();
    const value = snapshot();
    await storage.save(value, { expectedRevision: null });
    const first = (await storage.load()) as { savedAt: string };
    first.savedAt = 'changed';
    expect(await storage.load()).toMatchObject({ savedAt: value.savedAt });
  });
});

describe('IndexedDB storage specifics', () => {
  it('keeps data across connections (a page reload)', async () => {
    const name = freshName();
    const first = createIndexedDbStorage({ name });
    await first.save(snapshot(), { expectedRevision: null });
    first.close();

    const second = track(createIndexedDbStorage({ name }));
    expect(await second.load()).toMatchObject({ revision: 1, savedAt: snapshot().savedAt });
  });

  it('upgrades the database structure without losing the workspace', async () => {
    const name = freshName();
    const v1 = createIndexedDbStorage({ name });
    await v1.save(snapshot(), { expectedRevision: null });
    v1.close();

    const addIndex: DatabaseUpgrade = (_database, transaction) => {
      transaction.objectStore(BACKUP_STORE).createIndex('byReason', 'reason');
    };
    const next = DATABASE_VERSION + 1;
    const v2 = track(
      createIndexedDbStorage({
        name,
        version: next,
        upgrades: { ...DATABASE_UPGRADES, [next]: addIndex },
      }),
    );
    expect(await v2.load()).toMatchObject({ revision: 1 });
    v2.close();

    const database = await openDB(name);
    expect(database.version).toBe(next);
    expect([...database.transaction(BACKUP_STORE).store.indexNames]).toEqual(['byReason']);
    database.close();
  });

  it('upgrades a real version-2 database (Phase 2.3): every stored run gains plan, deliverable and tool calls', async () => {
    const name = freshName();
    // Built with the Phase 2.3 steps only: database version 2, runs without the new fields.
    const old = await openDB(name, 2, {
      upgrade(database, oldVersion, _newVersion, transaction) {
        for (let step = oldVersion + 1; step <= 2; step++) {
          DATABASE_UPGRADES[step]?.(database, transaction);
        }
      },
    });
    const legacy: Record<string, unknown> = { ...runRecord('run_old'), version: 4 };
    delete legacy.plan;
    delete legacy.deliverable;
    delete legacy.toolCalls;
    legacy.steps = [
      { ...stepNote('read'), kind: 'read' },
      { ...stepNote('act'), kind: 'action' },
      stepNote('a note'),
    ];
    await old.put(RUN_STORE, legacy);
    await old.put(WORKSPACE_STORE, { id: WORKSPACE_KEY, ...snapshot(), revision: 2 });
    old.close();

    const current = track(createIndexedDbStorage({ name }));
    const [upgraded] = await current.loadRuns();
    expect(upgraded).toMatchObject({
      id: 'run_old',
      version: 4, // the record's own version is kept
      plan: null,
      deliverable: null,
      toolCalls: 2, // its recorded read and action
    });
    expect(await current.load()).toMatchObject({ revision: 2 });
    current.close();
    const database = await openDB(name);
    expect(database.version).toBe(DATABASE_VERSION);
    database.close();
  });

  it('upgrades a real version-1 database (Phase 2.2 and earlier): the run store appears, the workspace stays', async () => {
    const name = freshName();
    // Written exactly as a Phase 2.2 build would have: database version 1, no run store.
    const old = await openDB(name, 1, {
      upgrade(database) {
        database.createObjectStore(WORKSPACE_STORE, { keyPath: 'id' });
        database.createObjectStore(BACKUP_STORE, { keyPath: 'id', autoIncrement: true });
      },
    });
    await old.put(WORKSPACE_STORE, { id: WORKSPACE_KEY, ...snapshot(), revision: 4 });
    old.close();

    const current = track(createIndexedDbStorage({ name }));
    expect(await current.load()).toMatchObject({ revision: 4 });
    expect(await current.loadRuns()).toEqual([]);
    current.close();
    const database = await openDB(name);
    expect(database.version).toBe(DATABASE_VERSION);
    expect([...database.transaction(RUN_STORE).store.indexNames].sort()).toEqual([
      'employeeId',
      'startedAt',
      'status',
    ]);
    database.close();
  });

  it('leaves the old database intact when an upgrade step fails', async () => {
    const name = freshName();
    const v1 = createIndexedDbStorage({ name });
    await v1.save(snapshot(), { expectedRevision: null });
    v1.close();

    const broken = track(
      createIndexedDbStorage({
        name,
        version: DATABASE_VERSION + 1,
        upgrades: {
          ...DATABASE_UPGRADES,
          [DATABASE_VERSION + 1]: (database) => {
            database.deleteObjectStore(WORKSPACE_STORE);
            throw new Error('upgrade bug');
          },
        },
      }),
    );
    expect((await rejection(broken.open())).kind).toBe('open_failed');

    const again = track(createIndexedDbStorage({ name }));
    expect(await again.load()).toMatchObject({ revision: 1 });
  });

  it('refuses to open a database created by a newer version of the app', async () => {
    const name = freshName();
    const database = await openDB(name, 5, {
      upgrade(db) {
        db.createObjectStore(WORKSPACE_STORE, { keyPath: 'id' });
      },
    });
    database.close();

    const storage = track(createIndexedDbStorage({ name }));
    const error = await rejection(storage.open());
    expect(error.kind).toBe('newer_version');
    expect(await storage.checkAvailability()).toMatchObject({
      available: false,
      error: { kind: 'newer_version' },
    });
  });

  it('reports IndexedDB as unavailable when the browser lacks it, and recovers later', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const storage = track(createIndexedDbStorage({ name: freshName() }));
    expect(await storage.checkAvailability()).toMatchObject({
      available: false,
      error: { kind: 'unavailable' },
    });
    expect((await rejection(storage.load())).kind).toBe('unavailable');

    vi.unstubAllGlobals();
    expect(await storage.checkAvailability()).toEqual({ available: true });
  });

  it('reports a blocked upgrade while another tab holds the old version open', async () => {
    const name = freshName();
    const otherTab = await openDB(name, 1, {
      upgrade(db) {
        db.createObjectStore(WORKSPACE_STORE, { keyPath: 'id' });
        db.createObjectStore(BACKUP_STORE, { keyPath: 'id', autoIncrement: true });
      },
      // An old tab that ignores versionchange and keeps its connection.
    });
    const storage = track(
      createIndexedDbStorage({
        name,
        version: 2,
        upgrades: { ...DATABASE_UPGRADES, 2: () => undefined },
      }),
    );
    expect((await rejection(storage.open())).kind).toBe('blocked');
    otherTab.close();
  });
});

describe('toStorageError', () => {
  it('recognises a full disk', () => {
    const error = toStorageError(new DOMException('full', 'QuotaExceededError'), 'write_failed');
    expect(error.kind).toBe('quota_exceeded');
    expect(error.message).toMatch(/run out of storage space/);
    expect(error.cause).toBeInstanceOf(DOMException);
  });

  it('falls back to the given kind and keeps the reason', () => {
    const error = toStorageError(new Error('disk on fire'), 'read_failed');
    expect(error.kind).toBe('read_failed');
    expect(error.message).toContain('disk on fire');
  });

  it('passes a StorageError through unchanged', () => {
    const original = new StorageError('conflict', 'x');
    expect(toStorageError(original, 'write_failed')).toBe(original);
  });
});
