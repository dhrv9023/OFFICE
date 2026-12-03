import { describe, expect, it } from 'vitest';
import { defaultGrants } from '@/domain/rules/access';
import { SNAPSHOT_SCHEMA_VERSION } from '@/domain/snapshot/format';
import { DEPT, EMP } from '@/test/factories';
import { USER_ACTOR, type Run } from '@/domain/types';
import { ProviderError, type ModelResponse } from '@/runtime/provider';
import { createIndexedDbStorage } from '@/services/storage/indexedDbStorage';
import { createMemoryStorage } from '@/services/storage/memoryStorage';
import { StorageError, type StorageService } from '@/services/storage/types';
import { present, unwrap } from '@/test/harness';
import { createControlledStorage } from '@/test/storage';
import {
  browser,
  call,
  company,
  latestRun,
  moveTask,
  say,
  tools,
  type Tab,
  planned,
} from '@/test/tabs';

/*
 * Phase 2.3: agent runs in their own store. Each scenario runs on the in-memory
 * storage and on the IndexedDB implementation (fake-indexeddb here; real Chrome
 * IndexedDB in scripts/browser/phase-2-3.mjs).
 */

let databases = 0;
const STORES: readonly (readonly [string, () => StorageService])[] = [
  ['memory', () => createMemoryStorage()],
  ['IndexedDB', () => createIndexedDbStorage({ name: `phq-runs-${String(++databases)}` })],
];

interface Stored {
  revision: number;
  schemaVersion: number;
  workspace: Record<string, unknown>;
}
const record = async (disk: StorageService) => (await disk.load()) as Stored;
const storedRuns = async (disk: StorageService) =>
  (await disk.loadRuns()) as (Run & {
    version: number;
  })[];
const withoutVersion = (runs: readonly (Run & { version?: number })[]): Run[] =>
  runs.map((stored) => {
    const run: Run & { version?: number } = { ...stored };
    delete run.version;
    return run;
  });

/** A deferred model step: the test decides when the model answers. */
function deferred() {
  let answer: (response: ModelResponse) => void = () => undefined;
  return {
    step: () =>
      new Promise<ModelResponse>((resolve) => {
        answer = resolve;
      }),
    answer: (response: ModelResponse) => {
      answer(response);
    },
  };
}

/**
 * A realistic history made through the real runtime: a completed run, one with a
 * failed action, a retry run, an interrupted run (its tab crashed) and a run
 * waiting for approval. Returns the tab that survives.
 */
async function realisticHistory(b: ReturnType<typeof browser>) {
  const a = await b.openTab('A');
  const taskId = await company(a, false);
  b.script.push(
    () => tools(call('read_my_profile')),
    () => say('Completed one.'),
  );
  await a.runtime.start(EMP.ryan, 'Introduce yourself.');
  // An action that fails (todo → in review is not allowed), then a retry of it.
  b.script.push(
    () =>
      planned(
        call('propose_change_task_status', { taskId, status: 'in_review', explanation: 'Early.' }),
      ),
    () => say('That failed.'),
  );
  const failed = await a.runtime.start(EMP.ryan, 'Submit the header.');
  if (!failed.ok) throw new Error('expected a run');
  unwrap(a.commands.changeTaskStatus(USER_ACTOR, { taskId, status: 'in_progress' }));
  await a.runtime.retryAction(
    failed.run.id,
    present(failed.run.steps[0]?.executionId ?? undefined),
  );
  // A run whose tab crashes mid-call: the other tab closes it as interrupted.
  const c = await b.openTab('B');
  b.script.push(() => new Promise<ModelResponse>(() => undefined));
  void a.runtime.start(EMP.ryan, 'Think forever.');
  await b.settle();
  a.close();
  await b.settle();
  // A run waiting for the founder.
  unwrap(
    c.commands.updateAccessProfile(USER_ACTOR, {
      employeeId: EMP.ryan,
      status: 'active',
      grants: defaultGrants({ departmentId: DEPT.frontend }).map((grant) =>
        grant.permission === 'task.change_status' ? { ...grant, requiresApproval: true } : grant,
      ),
    }),
  );
  b.script.push(() =>
    planned(
      call('propose_change_task_status', { taskId, status: 'in_progress', explanation: 'Back.' }),
    ),
  );
  await c.runtime.start(EMP.ryan, 'Put it back in progress.');
  await b.settle();
  return { tab: c, taskId };
}

describe.each(STORES)('runs in their own store (%s)', (_label, makeDisk) => {
  it('a workspace edit never conflicts with runs another tab is writing', async () => {
    const b = browser({ disk: makeDisk() });
    const a = await b.openTab('A');
    await company(a, false);
    const c = await b.openTab('B');
    // B never hears that A saved anything: before Phase 2.3, every run update A
    // wrote moved the workspace revision, so B's next save was refused.
    c.lifecycle.syncFromDisk = () => Promise.resolve('current');
    const before = (await record(b.disk)).revision;
    b.script.push(
      () => tools(call('read_my_profile')),
      () => tools(call('list_projects')),
      () => say('Read everything.'),
    );
    const running = a.runtime.start(EMP.ryan, 'Read up.');
    unwrap(c.commands.createProject(USER_ACTOR, { name: 'Edited during the run' }));
    expect((await running).ok).toBe(true);
    unwrap(c.commands.createProject(USER_ACTOR, { name: 'Edited after the run' }));
    await b.settle();

    expect(c.app().save.state).toBe('saved');
    expect(a.app().runSave.state).toBe('saved');
    // Only B's two edits moved the workspace revision; the run's many writes did not.
    expect((await record(b.disk)).revision).toBe(before + 2);
    expect((await storedRuns(b.disk)).map((run) => run.status)).toEqual(['completed']);
  });

  it('run updates never rewrite the workspace record, and a bad run record is refused', async () => {
    const b = browser({ disk: makeDisk() });
    const a = await b.openTab('A');
    await company(a, false);
    const workspaceBefore = await b.disk.load();
    b.script.push(
      () => tools(call('read_my_profile')),
      () => say('Hello.'),
    );
    await a.runtime.start(EMP.ryan, 'Hello.');
    await b.settle();
    expect(await b.disk.load()).toEqual(workspaceBefore); // byte for byte
    // The recorder refuses an invalid run: nothing reaches either store.
    const bad = { ...latestRun(a), status: 'running' as const, endedAt: null };
    expect(a.runRecorder.record(bad).ok).toBe(false); // a finished run never reopens
    const ghost = {
      ...latestRun(a),
      plan: null,
      deliverable: null, // only an ended run has one (Phase 2.4)
      id: a.runRecorder.newId(),
      status: 'waiting_for_approval' as const,
      endedAt: null,
      pendingExecutionIds: ['exe_missing' as Run['pendingExecutionIds'][number]],
    };
    expect(
      a.runRecorder.record({ ...ghost, status: 'preparing', pendingExecutionIds: [] }).ok,
    ).toBe(true);
    expect(a.runRecorder.record(ghost).ok).toBe(false); // waits for an action that does not exist
    await b.settle();
    expect(await b.disk.load()).toEqual(workspaceBefore);
  });

  it('two tabs write different runs at the same time without conflict', async () => {
    const b = browser({ disk: makeDisk() });
    const a = await b.openTab('A');
    await company(a, false);
    for (const employeeId of [EMP.sarah]) {
      unwrap(
        a.commands.updateAccessProfile(USER_ACTOR, {
          employeeId,
          status: 'active',
          grants: defaultGrants({ departmentId: DEPT.design }),
        }),
      );
      unwrap(
        a.commands.updateAgentConfig(USER_ACTOR, {
          employeeId,
          patch: { provider: 'test-double', model: 'scripted' },
        }),
      );
    }
    await b.settle();
    const c = await b.openTab('B');
    const ryan = deferred();
    const sarah = deferred();
    b.script.push(ryan.step, sarah.step);
    const first = a.runtime.start(EMP.ryan, 'Ryan works.');
    await b.settle();
    const second = c.runtime.start(EMP.sarah, 'Sarah works.');
    await b.settle();
    sarah.answer(say('Sarah done.'));
    ryan.answer(say('Ryan done.'));
    expect((await first).ok && (await second).ok).toBe(true);
    await b.settle();
    expect(a.app().runSave.state).toBe('saved');
    expect(c.app().runSave.state).toBe('saved');
    const onDisk = await storedRuns(b.disk);
    expect(onDisk.map((run) => [run.employeeId, run.status, run.result]).sort()).toEqual(
      [
        [EMP.ryan, 'completed', 'Ryan done.'],
        [EMP.sarah, 'completed', 'Sarah done.'],
      ].sort(),
    );
    // Both tabs see both runs.
    expect(
      a
        .runs()
        .map((run) => run.result)
        .sort(),
    ).toEqual(['Ryan done.', 'Sarah done.']);
    expect(
      c
        .runs()
        .map((run) => run.result)
        .sort(),
    ).toEqual(['Ryan done.', 'Sarah done.']);
  });

  it('migrates a realistic v6 history: every run moved intact, verified, backed up, and usable', async () => {
    // A history made by the real runtime, then written back as a Phase 2.2 (v6)
    // record with the runs embedded, into a fresh database.
    const source = browser();
    await realisticHistory(source);
    const { record: current, runs } = await source.disk.loadAll();
    const embedded = withoutVersion(runs as Run[]);
    expect(embedded.map((run) => [run.origin, run.status, run.error?.code ?? null])).toEqual([
      ['instruction', 'completed', null],
      ['instruction', 'completed', null],
      ['retry', 'completed', null],
      ['instruction', 'failed', 'interrupted'],
      ['instruction', 'waiting_for_approval', null],
    ]);
    const v6 = current as Stored;
    const disk = makeDisk();
    await disk.save(
      {
        format: 'project-hq-workspace',
        schemaVersion: 6,
        savedAt: '2026-11-30T10:00:00.000Z',
        workspace: { ...v6.workspace, runs: embedded },
      } as never,
      { expectedRevision: null },
    );

    const b = browser({ disk });
    const tab = await b.openTab('After upgrade');
    expect(tab.app().phase).toEqual({ status: 'ready', storage: 'persistent' });
    expect(tab.runs()).toEqual(embedded);
    const after = await record(disk);
    expect(after.schemaVersion).toBe(SNAPSHOT_SCHEMA_VERSION);
    expect('runs' in after.workspace).toBe(false);
    expect(await storedRuns(disk)).toEqual(embedded.map((run) => ({ ...run, version: 1 })));
    const backups = await disk.listBackups();
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatchObject({ reason: 'pre-migration', payload: { schemaVersion: 6 } });
    expect((backups[0]?.payload as Stored).workspace.runs).toEqual(embedded);

    // The migrated waiting run still resumes after the founder decides.
    b.script.push(() => say('Resumed after the upgrade.'));
    const approval = present(tab.state().approvals.find((item) => item.status === 'pending'));
    unwrap(tab.commands.approveRequest(USER_ACTOR, { approvalId: approval.id }));
    await b.settle();
    expect(latestRun(tab)).toMatchObject({
      status: 'completed',
      result: 'Resumed after the upgrade.',
    });
  });

  it('exports both stores and imports them back exactly; old (v6) exports still import', async () => {
    const source = browser({ disk: makeDisk() });
    const { tab } = await realisticHistory(source);
    const exported = unwrap(await tab.lifecycle.exportWorkspace());
    const file = JSON.parse(exported.contents) as { runs: Run[]; summary: { runs: number } };
    expect(file.runs).toEqual(tab.runs());
    expect(file.summary.runs).toBe(5);

    const target = browser({ disk: makeDisk() });
    const fresh = await target.openTab('Fresh');
    unwrap(await fresh.lifecycle.importWorkspace(exported.contents));
    expect(fresh.runs()).toEqual(tab.runs());
    expect(withoutVersion(await storedRuns(target.disk))).toEqual(tab.runs());
    expect(fresh.state().executions).toEqual(tab.state().executions);

    // A Phase 2.2 export: runs inside "workspace", schema 6.
    const old = JSON.parse(exported.contents) as Record<string, unknown> & {
      workspace: Record<string, unknown>;
    };
    const v6 = { ...old, schemaVersion: 6, workspace: { ...old.workspace, runs: old.runs } };
    delete (v6 as Record<string, unknown>).runs;
    const other = browser({ disk: makeDisk() });
    const oldTab = await other.openTab('Old file');
    const outcome = unwrap(await oldTab.lifecycle.importWorkspace(JSON.stringify(v6)));
    expect(outcome.migrated).toBe(true);
    expect(oldTab.runs()).toEqual(tab.runs());
  });

  it('refuses imports that would let a bad run in or silently lose history; nothing changes', async () => {
    const b = browser({ disk: makeDisk() });
    const { tab } = await realisticHistory(b);
    const good = JSON.parse(unwrap(await tab.lifecycle.exportWorkspace()).contents) as Record<
      string,
      unknown
    > & { runs: Record<string, unknown>[] };
    const before = await b.disk.loadAll();
    const attempt = async (document: unknown) =>
      tab.lifecycle.importWorkspace(JSON.stringify(document));

    const malformed = structuredClone(good);
    present(malformed.runs[0]).status = 'bogus';
    const one = await attempt(malformed);
    expect(one.ok || one.error).toMatchObject({ kind: 'invalid_structure' });
    if (!one.ok) expect(one.error.details.join(' ')).toContain('runs[0].status');

    const dangling = structuredClone(good);
    const waiting = present(dangling.runs.find((run) => run.status === 'waiting_for_approval'));
    waiting.pendingExecutionIds = ['exe_not_there'];
    const two = await attempt(dangling);
    expect(two.ok || two.error).toMatchObject({ kind: 'invalid_relationships' });

    const noHistory = structuredClone(good) as Record<string, unknown>;
    delete noHistory.runs; // e.g. a raw database record
    const three = await attempt(noHistory);
    expect(three.ok || three.error.message).toMatch(/no agent run history/);

    const both = structuredClone(good) as unknown as Record<string, unknown> & {
      workspace: Record<string, unknown>;
    };
    both.workspace.runs = [];
    const four = await attempt(both);
    expect(four.ok || four.error.message).toMatch(/two different run histories/);

    expect(await b.disk.loadAll()).toEqual(before);
    expect(tab.runs()).toHaveLength(5);
  });

  it('keeps run history in every backup: a "keep this version" backup restores both stores', async () => {
    const b = browser({ disk: makeDisk() });
    const { tab } = await realisticHistory(b);
    const runsBefore = tab.runs();
    const stale = await b.openTab('Stale');
    stale.lifecycle.syncFromDisk = () => Promise.resolve('current');
    unwrap(tab.commands.createProject(USER_ACTOR, { name: 'Newer' }));
    await b.settle();
    unwrap(stale.commands.createProject(USER_ACTOR, { name: 'Older' }));
    await b.settle();
    expect(stale.app().save).toMatchObject({ state: 'error', kind: 'conflict' });
    await stale.lifecycle.keepThisVersion();
    expect(stale.app().save.state).toBe('saved');
    // The newer copy was kept as a backup, with the run store beside it…
    const backup = present(
      unwrap(await stale.lifecycle.listBackups()).find((item) => item.reason === 'pre-overwrite'),
    );
    const document = JSON.parse(backup.download.contents) as { runs: unknown[] };
    expect(withoutVersion(document.runs as Run[])).toEqual(runsBefore);
    // …and is importable: both the newer workspace and every run come back.
    unwrap(await stale.lifecycle.importWorkspace(backup.download.contents));
    expect(Object.values(stale.state().projects).map((project) => project.name)).toContain('Newer');
    expect(stale.runs()).toEqual(runsBefore);
  });
});

describe('run store failures (Phase 2.3)', () => {
  it('is recoverable when the browser stops mid-migration: nothing changed, the next start completes it', async () => {
    const seedTab = browser();
    await realisticHistory(seedTab);
    const { record: current, runs } = await seedTab.disk.loadAll();
    const embedded = withoutVersion(runs as Run[]);
    const base = createMemoryStorage();
    await base.save(
      {
        format: 'project-hq-workspace',
        schemaVersion: 6,
        savedAt: '2026-11-30T10:00:00.000Z',
        workspace: { ...(current as Stored).workspace, runs: embedded },
      } as never,
      { expectedRevision: null },
    );
    const original = await base.load();
    const controlled = createControlledStorage(base);
    // The transaction moving the runs never commits (the browser was closed).
    controlled.fail('save', new StorageError('write_failed', 'The page was closed.'));
    const first = await browser({ disk: controlled.storage }).openTab('Interrupted');
    expect(first.app().phase).toMatchObject({ status: 'error' });
    expect(await base.load()).toEqual(original); // still v6, runs still embedded
    expect(await base.loadRuns()).toEqual([]);
    expect((await base.listBackups())[0]?.payload).toEqual(original);

    controlled.heal();
    const second = await browser({ disk: controlled.storage }).openTab('Next start');
    expect(second.app().phase).toEqual({ status: 'ready', storage: 'persistent' });
    expect(second.runs()).toEqual(embedded);
    expect(withoutVersion(await storedRuns(base))).toEqual(embedded);
  });

  it('stops visibly, keeping a backup, if the moved runs cannot be verified', async () => {
    const seedTab = browser();
    await realisticHistory(seedTab);
    const { record: current, runs } = await seedTab.disk.loadAll();
    const base = createMemoryStorage();
    await base.save(
      {
        format: 'project-hq-workspace',
        schemaVersion: 6,
        savedAt: '2026-11-30T10:00:00.000Z',
        workspace: { ...(current as Stored).workspace, runs: withoutVersion(runs as Run[]) },
      } as never,
      { expectedRevision: null },
    );
    // A storage that loses runs on the way in (a browser bug, a full disk lying).
    const lossy: StorageService = {
      ...base,
      loadRuns: async (query) => (await base.loadRuns(query)).slice(1),
    };
    const tab = await browser({ disk: lossy }).openTab('Lossy');
    expect(tab.app().phase).toMatchObject({
      status: 'error',
      message: expect.stringContaining('could not be verified') as unknown,
    });
    const backup = present((await base.listBackups())[0]);
    expect((backup.payload as Stored).workspace.runs).toHaveLength(5);
  });

  it('keeps the workspace usable when the run store cannot be read; agents cannot start', async () => {
    const b = browser();
    const setup = await b.openTab('Setup');
    await company(setup, false);
    setup.close();
    const controlled = createControlledStorage(b.disk);
    controlled.fail('loadRuns', new StorageError('read_failed', 'The run store is damaged.'));
    const tab = await b.openTab('Degraded', { storage: controlled.storage });
    expect(tab.app().phase).toEqual({ status: 'ready', storage: 'persistent' });
    expect(tab.app().runStore).toMatchObject({ state: 'unavailable' });
    unwrap(tab.commands.createProject(USER_ACTOR, { name: 'Still works' }));
    await tab.lifecycle.flush();
    expect(tab.app().save.state).toBe('saved');
    // Refused before anything is recorded: no run can be kept, so none starts.
    expect(await tab.runtime.start(EMP.ryan, 'Try.')).toMatchObject({
      ok: false,
      error: { code: 'persistence_unavailable' },
    });
  });

  it('surfaces a full disk on run writes, keeps saving the workspace, and catches up once healed', async () => {
    const b = browser();
    const controlled = createControlledStorage(b.disk);
    const tab = await b.openTab('A', { storage: controlled.storage });
    await company(tab, false);
    b.script.push(() => {
      controlled.fail(
        'putRun',
        new StorageError('quota_exceeded', 'The browser has run out of storage space.'),
      );
      return tools(call('read_my_profile'));
    });
    const ended = await tab.runtime.start(EMP.ryan, 'Work.');
    expect(ended.ok && ended.run.error?.code).toBe('persistence_unavailable');
    expect(tab.app().runSave).toMatchObject({ state: 'error', kind: 'quota_exceeded' });
    unwrap(tab.commands.createProject(USER_ACTOR, { name: 'Business as usual' }));
    await tab.lifecycle.flush();
    expect(tab.app().save.state).toBe('saved');
    expect((await storedRuns(b.disk)).at(-1)?.status).toBe('running'); // what reached disk

    controlled.heal();
    await tab.lifecycle.retrySave();
    expect(tab.app().runSave.state).toBe('saved');
    expect((await storedRuns(b.disk)).at(-1)).toMatchObject({
      status: 'failed',
      error: { code: 'persistence_unavailable' },
    });
  });

  it('lists an action saved just before its tab crashed on the interrupted run; nothing runs twice', async () => {
    const b = browser();
    const controlled = createControlledStorage(b.disk);
    const a = await b.openTab('A', { storage: controlled.storage });
    const taskId = await company(a, false);
    const c = await b.openTab('B');
    b.script.push(() => {
      // The action will be saved (workspace), but the step recording it never is.
      controlled.fail('putRun', new StorageError('write_failed', 'The page is closing.'));
      return planned(moveTask(taskId));
    });
    void a.runtime.start(EMP.ryan, 'Start the header.');
    await b.settle();
    a.close();
    await b.settle();

    const run = latestRun(c);
    expect(run).toMatchObject({ status: 'failed', error: { code: 'interrupted' } });
    const executionId = present(
      c.state().executions.find((item) => item.requestId.startsWith(`${run.id}:`)),
    ).id;
    expect(run.steps).toEqual([
      expect.objectContaining({
        kind: 'action',
        name: 'changeTaskStatus',
        status: 'succeeded',
        executionId,
      }) as unknown,
    ]);
    expect(c.state().tasks[taskId]?.status).toBe('in_progress');
    expect(c.state().executions).toHaveLength(1);
    expect(b.modelCalls).toEqual(['A']); // never replayed
    // The employee is free again; a new run is a new run.
    b.script.push(() => say('Fresh.'));
    const next = await c.runtime.start(EMP.ryan, 'Next.');
    expect(next.ok && next.run.id).not.toBe(run.id);
  });

  it('closes a run whose tab crashed before its first step, and a reload while waiting resumes once', async () => {
    const b = browser({
      disk: createIndexedDbStorage({ name: `phq-runs-${String(++databases)}` }),
    });
    const a = await b.openTab('A');
    const taskId = await company(a);
    const c = await b.openTab('B');
    b.script.push(() => new Promise<ModelResponse>(() => undefined));
    void a.runtime.start(EMP.ryan, 'Never answered.');
    await b.settle();
    expect(latestRun(c)).toMatchObject({ status: 'running', steps: [] });
    a.close();
    await b.settle();
    expect(latestRun(c)).toMatchObject({ status: 'failed', error: { code: 'interrupted' } });

    // Waiting for approval, then that tab "reloads" (a new tab, the old one gone).
    b.script.push(() => planned(moveTask(taskId)));
    await c.runtime.start(EMP.ryan, 'Start.');
    const reloaded: Tab = await b.openTab('B after reload');
    c.close();
    void reloaded.runtime.recover();
    await b.settle();
    b.script.push(() => say('Resumed once.'));
    const approval = present(reloaded.state().approvals.find((item) => item.status === 'pending'));
    unwrap(reloaded.commands.approveRequest(USER_ACTOR, { approvalId: approval.id }));
    await b.settle();
    expect(latestRun(reloaded)).toMatchObject({ status: 'completed', result: 'Resumed once.' });
    expect(b.modelCalls.filter((name) => name === 'B after reload')).toHaveLength(1);
  });

  it('rejects a provider failure cleanly without touching other runs', async () => {
    const b = browser();
    const a = await b.openTab('A');
    await company(a, false);
    b.script.push(() => {
      throw new ProviderError('invalid_response', 'Nonsense.');
    });
    const ended = await a.runtime.start(EMP.ryan, 'Try.');
    expect(ended.ok && ended.run.status).toBe('failed');
    await b.settle();
    expect((await storedRuns(b.disk)).map((run) => run.status)).toEqual(['failed']);
  });
});
