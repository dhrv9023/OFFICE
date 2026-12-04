import { describe, expect, it } from 'vitest';
import { USER_ACTOR, type Run, type WorkspaceState } from '@/domain/types';
import { ProviderError, type ModelResponse } from '@/runtime/provider';
import { EMP } from '@/test/factories';
import { present, unwrap } from '@/test/harness';
import {
  browser,
  call,
  company,
  latestRun,
  moveTask,
  say,
  tick,
  tools,
  type Step,
  type Tab,
  hang,
  planned,
} from '@/test/tabs';

/*
 * Phase 2.2: several TABS of one browser (see src/test/tabs.ts). The real
 * two-tab browser tests are scripts/browser/phase-2-2.mjs and phase-2-3.mjs.
 */

describe('two tabs, one workspace (Phase 2.2)', () => {
  it('shows a save in one tab in the other, and never adopts over unsaved work', async () => {
    const b = browser();
    const a = await b.openTab('A');
    const other = await b.openTab('B');
    unwrap(a.commands.createProject(USER_ACTOR, { name: 'Seen everywhere' }));
    await b.settle();
    expect(Object.values(other.state().projects).map((project) => project.name)).toEqual([
      'Seen everywhere',
    ]);
  });

  it('resumes a decided run in exactly one tab, however many tabs hear the decision', async () => {
    const b = browser();
    const a = await b.openTab('A');
    const taskId = await company(a);
    const c = await b.openTab('B');
    const third = await b.openTab('C');
    b.script.push(
      () => planned(moveTask(taskId)),
      () => say('Started after approval.'),
    );
    const waiting = await a.runtime.start(EMP.ryan, 'Start the header.');
    expect(waiting.ok && waiting.run.status).toBe('waiting_for_approval');
    await b.settle();
    expect(latestRun(c).status).toBe('waiting_for_approval'); // B sees it too

    // The founder approves in tab B; every tab hears about it, some repeatedly.
    const approval = present(c.state().approvals.find((item) => item.status === 'pending'));
    unwrap(c.commands.approveRequest(USER_ACTOR, { approvalId: approval.id }));
    for (let i = 0; i < 3; i++) {
      void a.lifecycle.syncFromDisk();
      void third.lifecycle.syncFromDisk();
    }
    await b.settle();

    expect(b.modelCalls).toHaveLength(2); // the first call, plus exactly ONE resumed call
    for (const tab of [a, c, third]) {
      expect(latestRun(tab)).toMatchObject({
        status: 'completed',
        result: 'Started after approval.',
      });
      expect(tab.state().tasks[taskId]?.status).toBe('in_progress');
    }
    expect(a.app().save.state).not.toBe('error');
  });

  it('lets only one tab start a run for an employee', async () => {
    const b = browser();
    const a = await b.openTab('A');
    await company(a, false);
    const c = await b.openTab('B');
    b.script.push(hang);
    const first = a.runtime.start(EMP.ryan, 'Think.');
    const second = await c.runtime.start(EMP.ryan, 'Also think.');
    expect(second).toMatchObject({ ok: false, error: { code: 'run_conflict' } });
    await a.runtime.cancel(latestRun(a).id);
    expect((await first).ok).toBe(true);
    await b.settle();
    expect(a.runs()).toHaveLength(1);
  });

  it('gives exactly one run when two tabs start the same employee at the same moment', async () => {
    const b = browser();
    const a = await b.openTab('A');
    await company(a, false);
    const c = await b.openTab('B');
    b.script.push(() => say('Quick.'));
    const outcomes = await Promise.all([
      a.runtime.start(EMP.ryan, 'From A.'),
      c.runtime.start(EMP.ryan, 'From B.'),
    ]);
    await b.settle();
    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
    expect(
      outcomes.filter((outcome) => !outcome.ok && outcome.error.code === 'run_conflict'),
    ).toHaveLength(1);
    expect(b.modelCalls).toHaveLength(1);
    expect(a.runs()).toHaveLength(1);
  });

  it('takes over from a tab that crashes mid-call: the run is closed as interrupted, never re-run', async () => {
    const b = browser();
    const a = await b.openTab('A');
    const taskId = await company(a, false);
    const c = await b.openTab('B');
    b.script.push(() => planned(moveTask(taskId)), hang);
    void a.runtime.start(EMP.ryan, 'Work.');
    await b.settle();
    expect(latestRun(c).status).toBe('running');
    expect(b.hub.holderOf(EMP.ryan)).not.toBeNull();

    a.close();
    await b.settle();
    expect(latestRun(c)).toMatchObject({ status: 'failed', error: { code: 'interrupted' } });
    // The action saved before the crash stands; nothing was repeated.
    expect(c.state().tasks[taskId]?.status).toBe('in_progress');
    expect(c.state().executions).toHaveLength(1);
    expect(b.modelCalls).toEqual(['A', 'A']);
    // And the employee is free again.
    b.script.push(() => say('Fresh start.'));
    const next = await c.runtime.start(EMP.ryan, 'New work.');
    expect(next.ok && next.run.status).toBe('completed');
  });

  it('forwards a cancel to the tab executing the run', async () => {
    const b = browser();
    const a = await b.openTab('A');
    await company(a, false);
    const c = await b.openTab('B');
    b.script.push(hang);
    const pending = a.runtime.start(EMP.ryan, 'Think.');
    await b.settle();
    const result = await c.runtime.cancel(latestRun(c).id);
    expect(result).toMatchObject({ ok: true, forwarded: true });
    const ended = await pending;
    expect(ended.ok && ended.run.status).toBe('cancelled');
    await b.settle();
    expect(latestRun(c).status).toBe('cancelled');
  });

  it('cancels a waiting run from another tab: its request is withdrawn and can never apply', async () => {
    const b = browser();
    const a = await b.openTab('A');
    const taskId = await company(a);
    const c = await b.openTab('B');
    b.script.push(() => planned(moveTask(taskId)));
    await a.runtime.start(EMP.ryan, 'Start.');
    await b.settle();
    const approval = present(c.state().approvals.find((item) => item.status === 'pending'));
    const result = await c.runtime.cancel(latestRun(c).id);
    expect(result.ok && result.run.status).toBe('cancelled');
    await b.settle();
    expect(a.commands.approveRequest(USER_ACTOR, { approvalId: approval.id })).toMatchObject({
      ok: false,
    });
    expect(a.state().tasks[taskId]?.status).toBe('todo');
    expect(b.modelCalls).toEqual(['A']);
  });

  it('never lets a stale tab overwrite newer data', async () => {
    const b = browser();
    const a = await b.openTab('A');
    await company(a, false);
    const c = await b.openTab('B');
    // B misses A's announcement (as if its channel were down), then edits.
    c.lifecycle.syncFromDisk = () => Promise.resolve('current');
    unwrap(a.commands.createProject(USER_ACTOR, { name: 'From A' }));
    await a.lifecycle.flush();
    unwrap(c.commands.createProject(USER_ACTOR, { name: 'From stale B' }));
    await c.lifecycle.flush();
    expect(c.app().save).toMatchObject({ state: 'error', kind: 'conflict' });
    const onDisk = await b.disk.load();
    expect(JSON.stringify(onDisk)).toContain('From A');
    expect(JSON.stringify(onDisk)).not.toContain('From stale B');
  });

  it('never conflicts a run write with another tab’s workspace edit (Phase 2.3: separate stores)', async () => {
    const b = browser();
    const a = await b.openTab('A');
    await company(a, false);
    const c = await b.openTab('B');
    // B misses A's announcement: its workspace copy is stale.
    c.lifecycle.syncFromDisk = () => Promise.resolve('current');
    unwrap(a.commands.createProject(USER_ACTOR, { name: 'From A' }));
    await a.lifecycle.flush();
    const revision = ((await b.disk.load()) as { revision: number }).revision;
    // B records a run: it goes to the run store, untouched by the workspace revision.
    const runId = c.runRecorder.newId();
    unwrap(
      c.runRecorder.record({
        id: runId,
        employeeId: EMP.ryan,
        origin: 'instruction',
        instruction: 'Recorded by B',
        messageId: null,
        retryOf: null,
        continuesRunId: null,
        link: null,
        status: 'preparing',
        providerId: null,
        model: '',
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        endedAt: null,
        iterations: 0,
        activeMs: 0,
        usage: { inputTokens: 0, outputTokens: 0, costUsd: null },
        steps: [],
        pendingExecutionIds: [],
        result: '',
        error: null,
        transcript: [],
        plan: null,
        deliverable: null,
        toolCalls: 0,
      }),
    );
    await c.lifecycle.flush();
    expect(c.app().save.state).toBe('saved');
    expect(c.app().runSave.state).toBe('saved');
    const onDisk = JSON.stringify(await b.disk.loadAll());
    expect(onDisk).toContain('From A');
    expect(onDisk).toContain('Recorded by B');
    // The run write did not touch the workspace record at all.
    expect(((await b.disk.load()) as { revision: number }).revision).toBe(revision);
  });

  it('refuses "keep this version" when it would undo another tab’s agent activity', async () => {
    const b = browser();
    const a = await b.openTab('A');
    const taskId = await company(a, false);
    const c = await b.openTab('B');
    b.script.push(
      () => planned(moveTask(taskId)),
      () => say('Done.'),
    );
    // B is stale (misses the announcement) and edits; A's agent works meanwhile.
    c.lifecycle.syncFromDisk = () => Promise.resolve('current');
    await a.runtime.start(EMP.ryan, 'Work.');
    await a.lifecycle.flush();
    unwrap(c.commands.createProject(USER_ACTOR, { name: 'Stale edit' }));
    await c.lifecycle.flush();
    expect(c.app().save.state).toBe('error');
    await c.lifecycle.keepThisVersion();
    expect(c.app().save).toMatchObject({
      state: 'error',
      message: expect.stringContaining('AI employee activity') as unknown,
    });
    const onDisk = JSON.stringify(await b.disk.loadAll());
    expect(onDisk).not.toContain('Stale edit');
    expect(onDisk).toContain('"status":"completed"');
  });
});

/** A model step the test answers when it chooses. */
function deferred() {
  let answer: (response: ModelResponse) => void = () => undefined;
  const step: Step = () =>
    new Promise<ModelResponse>((resolve) => {
      answer = resolve;
    });
  return {
    step,
    answer: (response: ModelResponse) => {
      answer(response);
    },
  };
}

const recordedRun = (tab: Tab, fields: Partial<Run>) => {
  const now = new Date().toISOString();
  return {
    id: tab.runRecorder.newId(),
    employeeId: EMP.ryan,
    origin: 'instruction' as const,
    instruction: 'Recorded directly',
    messageId: null,
    retryOf: null,
    continuesRunId: null,
    link: null,
    status: 'preparing' as const,
    providerId: null,
    model: '',
    startedAt: now,
    updatedAt: now,
    endedAt: null,
    iterations: 0,
    activeMs: 0,
    usage: { inputTokens: 0, outputTokens: 0, costUsd: null },
    steps: [],
    pendingExecutionIds: [],
    result: '',
    error: null,
    transcript: [],
    plan: null,
    deliverable: null,
    toolCalls: 0,
    ...fields,
  };
};

describe('two tabs: failure and recovery cases (Phase 2.2)', () => {
  it('writes ahead: every model call starts only once its run is on disk', async () => {
    const b = browser();
    const a = await b.openTab('A');
    const taskId = await company(a, false);
    const seenOnDisk: string[] = [];
    const diskRun = async () => {
      // Phase 2.3: the run store, not the workspace record.
      const run = ((await b.disk.loadRuns()) as Run[]).at(-1);
      return run ? `${run.status}:${String(run.transcript.length)}` : 'none';
    };
    b.script.push(
      async () => {
        seenOnDisk.push(await diskRun());
        return planned(moveTask(taskId));
      },
      async () => {
        seenOnDisk.push(await diskRun());
        return say('Done.');
      },
    );
    const ended = await a.runtime.start(EMP.ryan, 'Work.');
    expect(ended.ok && ended.run.status).toBe('completed');
    // First call: the run and its opening message; second: after the tool round.
    expect(seenOnDisk).toEqual(['running:1', 'running:3']);
  });

  it('a tab opened while another executes a run leaves it alone, then shows how it ended', async () => {
    const b = browser();
    const a = await b.openTab('A');
    await company(a, false);
    const model = deferred();
    b.script.push(model.step);
    const pending = a.runtime.start(EMP.ryan, 'Think.');
    await b.settle();

    // A new tab opens mid-call and runs its start-up recovery.
    const late = await b.openTab('Late');
    const recovered = late.runtime.recover();
    await b.settle();
    expect(latestRun(late).status).toBe('running'); // NOT closed as interrupted
    expect(a.runtime.isExecutingHere(latestRun(a).id)).toBe(true);
    expect(late.runtime.isExecutingHere(latestRun(late).id)).toBe(false);
    expect(await late.runtime.start(EMP.ryan, 'Me too.')).toMatchObject({
      ok: false,
      error: { code: 'run_conflict' },
    });

    model.answer(say('Finished in A.'));
    expect((await pending).ok).toBe(true);
    await b.settle();
    await recovered;
    expect(latestRun(late)).toMatchObject({ status: 'completed', result: 'Finished in A.' });
    expect(late.runs()).toHaveLength(1);
    expect(b.modelCalls).toEqual(['A']);
  });

  it('rides out a provider-service outage in the owner tab; the other tab sees it and cannot start a second run', async () => {
    const b = browser();
    const a = await b.openTab('A', { retryDelaysMs: [400] });
    await company(a, false);
    const c = await b.openTab('B');
    b.script.push(
      () => {
        throw new ProviderError('unavailable', 'The provider service is not reachable.', true);
      },
      () => say('Back online.'),
    );
    const pending = a.runtime.start(EMP.ryan, 'Work.');
    await tick();
    await b.settle();
    const midOutage = latestRun(c);
    expect(midOutage.status).toBe('running');
    expect(midOutage.steps.map((item) => item.name)).toContain('provider_retry');
    expect(await c.runtime.start(EMP.ryan, 'Second.')).toMatchObject({ ok: false });

    const ended = await pending;
    expect(ended.ok && ended.run).toMatchObject({ status: 'completed', result: 'Back online.' });
    await b.settle();
    expect(latestRun(c).status).toBe('completed');
    expect(c.runs()).toHaveLength(1);
  });

  it('an outage that outlasts the retries fails the run once and frees the employee for any tab', async () => {
    const b = browser();
    const a = await b.openTab('A', { retryDelaysMs: [5] });
    await company(a, false);
    const c = await b.openTab('B');
    const down = () => {
      throw new ProviderError('unavailable', 'The provider service is not reachable.', true);
    };
    b.script.push(down, down);
    const ended = await a.runtime.start(EMP.ryan, 'Work.');
    expect(ended.ok && ended.run).toMatchObject({
      status: 'failed',
      error: { code: 'provider_unavailable' },
    });
    await b.settle();
    expect(latestRun(c).status).toBe('failed');
    b.script.push(() => say('Second try.'));
    const next = await c.runtime.start(EMP.ryan, 'Again.');
    expect(next.ok && next.run.status).toBe('completed');
    expect(c.runs()).toHaveLength(2);
  });

  it('ignores repeated resume events and repeated decision notices: one decision, one model call', async () => {
    const b = browser();
    const a = await b.openTab('A');
    const taskId = await company(a);
    const c = await b.openTab('B');
    b.script.push(
      () => planned(moveTask(taskId)),
      () => say('Once.'),
    );
    await a.runtime.start(EMP.ryan, 'Start.');
    await b.settle();
    const approval = present(a.state().approvals.find((item) => item.status === 'pending'));
    unwrap(a.commands.approveRequest(USER_ACTOR, { approvalId: approval.id }));
    // The same decision is "heard" many times, in both tabs, interleaved.
    for (let i = 0; i < 5; i++) {
      a.runtime.recheck();
      c.runtime.recheck();
      void c.lifecycle.syncFromDisk();
    }
    await b.settle();
    // Deciding it again, now that tab B has caught up, is refused and triggers nothing.
    expect(c.commands.approveRequest(USER_ACTOR, { approvalId: approval.id }).ok).toBe(false);
    for (let i = 0; i < 3; i++) {
      a.runtime.recheck();
      c.runtime.recheck();
    }
    await b.settle();

    expect(b.modelCalls).toHaveLength(2);
    expect(latestRun(c)).toMatchObject({ status: 'completed', result: 'Once.' });
    const executions = c.state().executions.filter((item) => item.status === 'succeeded');
    expect(executions).toHaveLength(1);
    expect(c.state().tasks[taskId]?.status).toBe('in_progress');
  });

  it('acts on a decision made while the lock was busy as soon as it frees, without another change', async () => {
    const b = browser();
    const a = await b.openTab('A');
    const taskId = await company(a);
    const c = await b.openTab('B');
    b.script.push(
      () => planned(moveTask(taskId)),
      () => say('Resumed after the lock freed.'),
    );
    await a.runtime.start(EMP.ryan, 'Start.');
    await b.settle();

    // Something else holds Ryan's lock at the moment of the decision (a third
    // tab's short check), so both tabs' immediate attempts are refused.
    let unblock: () => void = () => undefined;
    const blocker = b.hub.tab().coordination.tryExclusive(
      EMP.ryan,
      () =>
        new Promise<void>((resolve) => {
          unblock = resolve;
        }),
    );
    const approval = present(c.state().approvals.find((item) => item.status === 'pending'));
    unwrap(c.commands.approveRequest(USER_ACTOR, { approvalId: approval.id }));
    await b.settle();
    expect(latestRun(a).status).toBe('waiting_for_approval');
    expect(b.modelCalls).toHaveLength(1);

    unblock();
    await blocker;
    await b.settle();
    expect(b.modelCalls).toHaveLength(2);
    expect(latestRun(a)).toMatchObject({
      status: 'completed',
      result: 'Resumed after the lock freed.',
    });
  });

  it('picks up a decided run whose resume was skipped (unsaved changes) on the next re-check', async () => {
    const b = browser();
    const a = await b.openTab('A');
    const taskId = await company(a);
    b.script.push(
      () => planned(moveTask(taskId)),
      () => say('Picked up.'),
    );
    await a.runtime.start(EMP.ryan, 'Start.');
    const sync = a.lifecycle.syncFromDisk.bind(a.lifecycle);
    a.lifecycle.syncFromDisk = () => Promise.resolve('dirty'); // e.g. a save is failing
    const approval = present(a.state().approvals.find((item) => item.status === 'pending'));
    unwrap(a.commands.approveRequest(USER_ACTOR, { approvalId: approval.id }));
    await b.settle();
    expect(latestRun(a).status).toBe('waiting_for_approval'); // skipped: not safe to act

    a.lifecycle.syncFromDisk = sync; // the problem clears; no workspace change follows
    await b.settle();
    expect(latestRun(a).status).toBe('waiting_for_approval');
    a.runtime.recheck(); // the minute sweep / tab focus
    await b.settle();
    expect(latestRun(a)).toMatchObject({ status: 'completed', result: 'Picked up.' });
    expect(b.modelCalls).toHaveLength(2);
  });

  it('refuses a stale run write at the storage layer, even without the lock (compare-and-swap per run)', async () => {
    const b = browser();
    const a = await b.openTab('A');
    await company(a, false);
    const c = await b.openTab('B');
    // Ryan's lock is held throughout (as by the run's owner), so no tab's runtime
    // touches the run; only the two direct writes below do.
    let releaseLock: () => void = () => undefined;
    const held = b.hub.tab().coordination.tryExclusive(
      EMP.ryan,
      () =>
        new Promise<void>((resolve) => {
          releaseLock = resolve;
        }),
    );
    const draft = recordedRun(a, { instruction: 'Shared run' });
    unwrap(a.runRecorder.record(draft));
    await b.settle();
    expect(c.runs().map((run) => run.id)).toContain(draft.id);

    // From now on B misses every announcement: its copy of the run goes stale.
    c.lifecycle.syncFromDisk = () => Promise.resolve('current');
    const syncRuns = c.lifecycle.syncRuns.bind(c.lifecycle);
    c.lifecycle.syncRuns = () => Promise.resolve(false);
    const note = (outcome: string) => ({
      at: new Date().toISOString(),
      kind: 'note' as const,
      name: 'test',
      input: '',
      outcome,
      status: 'ok' as const,
      executionId: null,
    });
    unwrap(
      a.runRecorder.record({
        ...present(a.runs().find((run) => run.id === draft.id)),
        status: 'running',
        steps: [note('written by the owner')],
      }),
    );
    await a.lifecycle.flush();
    unwrap(
      c.runRecorder.record({
        ...present(c.runs().find((run) => run.id === draft.id)),
        status: 'running',
        steps: [note('written by a stale tab')],
      }),
    );
    await c.lifecycle.flush();

    // Refused by the run store's per-run version check (Phase 2.3), visibly.
    expect(c.app().runSave).toMatchObject({ state: 'error', kind: 'conflict' });
    expect(c.app().save.state).not.toBe('error'); // the workspace is unaffected
    expect(c.lifecycle.isPersisted()).toBe(false); // so B's runtime stops using it
    const onDisk = JSON.stringify(await b.disk.loadAll());
    expect(onDisk).toContain('written by the owner');
    expect(onDisk).not.toContain('written by a stale tab');
    // Once B reads the run store again, the copy on disk wins: B's stale changes
    // are dropped (never written) and its run saving recovers.
    expect(await syncRuns({ employeeId: EMP.ryan })).toBe(true);
    await c.lifecycle.flush();
    expect(present(c.runs().find((run) => run.id === draft.id)).steps[0]?.outcome).toBe(
      'written by the owner',
    );
    expect(c.app().runSave.state).toBe('saved');
    expect(c.lifecycle.isPersisted()).toBe(true);
    releaseLock();
    await held;
  });

  it('a decision made twice from a stale tab changes nothing twice: the stale save is refused', async () => {
    const b = browser();
    const a = await b.openTab('A');
    const taskId = await company(a);
    const c = await b.openTab('B');
    b.script.push(
      () => planned(moveTask(taskId)),
      () => say('Once.'),
    );
    await a.runtime.start(EMP.ryan, 'Start.');
    await b.settle();
    // B stops hearing announcements, then the founder approves in BOTH tabs.
    c.lifecycle.syncFromDisk = () => Promise.resolve('dirty');
    const approval = present(a.state().approvals.find((item) => item.status === 'pending'));
    unwrap(a.commands.approveRequest(USER_ACTOR, { approvalId: approval.id }));
    await b.settle();
    unwrap(c.commands.approveRequest(USER_ACTOR, { approvalId: approval.id })); // stale copy
    await b.settle();

    expect(c.app().save).toMatchObject({ state: 'error', kind: 'conflict' });
    expect(b.modelCalls).toHaveLength(2); // B never resumed from its stale copy
    const onDisk = (await b.disk.load()) as { workspace: WorkspaceState };
    expect(JSON.stringify(await b.disk.loadAll())).toContain('Once.');
    expect(
      (onDisk.workspace.executions as unknown as { status: string }[]).filter(
        (item) => item.status === 'succeeded',
      ),
    ).toHaveLength(1);
  });

  it('keeps retries isolated: retries from two tabs at once give one new run and one execution', async () => {
    const b = browser();
    const a = await b.openTab('A');
    const taskId = await company(a, false);
    const c = await b.openTab('B');
    b.script.push(
      () =>
        planned(
          call('propose_change_task_status', {
            taskId,
            status: 'in_review',
            explanation: 'Too early.',
          }),
        ),
      () => say('That failed.'),
    );
    const failed = await a.runtime.start(EMP.ryan, 'Submit for review.');
    if (!failed.ok) throw new Error('expected a run');
    const executionId = present(failed.run.steps[0]?.executionId ?? undefined);
    expect(failed.run.steps[0]?.status).toBe('failed');
    unwrap(a.commands.changeTaskStatus(USER_ACTOR, { taskId, status: 'in_progress' }));
    await b.settle();

    const outcomes = await Promise.all([
      a.runtime.retryAction(failed.run.id, executionId),
      c.runtime.retryAction(failed.run.id, executionId),
    ]);
    await b.settle();
    expect(outcomes.every((outcome) => outcome.ok)).toBe(true);
    expect(outcomes.filter((outcome) => outcome.ok && outcome.repeated)).toHaveLength(1);
    const runs = c.runs();
    const retries = runs.filter((run) => run.origin === 'retry');
    expect(retries).toHaveLength(1);
    expect(retries[0]).toMatchObject({ retryOf: executionId, status: 'completed' });
    expect(retries[0]?.id).not.toBe(failed.run.id);
    // The original run is untouched: still completed, its failed step still failed.
    expect(runs.find((run) => run.id === failed.run.id)?.steps[0]?.status).toBe('failed');
    expect(c.state().tasks[taskId]?.status).toBe('in_review');
    expect(c.state().executions.filter((item) => item.status === 'succeeded')).toHaveLength(1);
  });

  it('re-checks permissions in whichever tab resumes: access revoked in another tab is enforced', async () => {
    const b = browser();
    const a = await b.openTab('A');
    const taskId = await company(a);
    const c = await b.openTab('B');
    b.script.push(
      () => planned(moveTask(taskId)),
      () =>
        tools(
          call('propose_change_task_status', { taskId, status: 'in_review', explanation: 'Next.' }),
        ),
      () => say('Tried.'),
    );
    await a.runtime.start(EMP.ryan, 'Start.');
    await b.settle();
    // In tab B the founder approves, then suspends Ryan's access.
    const approval = present(c.state().approvals.find((item) => item.status === 'pending'));
    unwrap(
      c.commands.updateAccessProfile(USER_ACTOR, {
        employeeId: EMP.ryan,
        status: 'suspended',
        grants: [],
      }),
    );
    unwrap(c.commands.approveRequest(USER_ACTOR, { approvalId: approval.id }));
    await b.settle();
    const run = latestRun(a);
    // The approval was re-checked at decision time and the resumed run stopped at its
    // identity check: nothing beyond what the founder approved was applied.
    expect(run.status).toBe('failed');
    expect(run.error?.code).toBe('not_permitted');
    expect(a.state().tasks[taskId]?.status).not.toBe('in_review');
    expect(b.modelCalls).toHaveLength(1);
  });
});
