import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR, USER_ACTOR } from '@/domain/types';
import { EMP } from '@/test/factories';
import { present, unwrap } from '@/test/harness';
import { browser, company, latestRun, moveTask, planned, say, type Tab } from '@/test/tabs';
import { fakeBrowserLocks, type FakePage } from '@/test/webLocks';

/*
 * Issue #24 through the real runtime, commands, storage rules and pausable locks: three
 * tabs of one browser whose locks behave as Chrome's do (src/test/webLocks.ts). Tab B
 * leaves by a full page load while it checks the waiting run under its lock, with tab W
 * already waiting for that lock. Whatever is then decided must be acted on, once.
 * In a real browser: scripts/browser/page-departure.mjs.
 */

/** A (runs the assignment), W (idle, queued), B (queued first, then leaves holding the lock). */
async function bLeavesHolding(options: { now?: () => string } = {}) {
  const b = browser();
  const locks = fakeBrowserLocks();
  const pages = { A: locks.page(), B: locks.page(), W: locks.page() };
  const shared = options.now ? { now: options.now } : {};
  let working: (() => void) | null = null;
  let slow = false;
  const A = await b.openTab('A', { page: pages.A, ...shared });
  const taskId = await company(A);
  const B = await b.openTab('B', {
    page: pages.B,
    ...shared,
    beforeSync: () =>
      slow
        ? new Promise<void>((resolve) => {
            working = resolve;
          })
        : Promise.resolve(),
  });
  const W = await b.openTab('W', { page: pages.W, ...shared });
  b.script.push(() => planned(moveTask(taskId)));
  slow = true;
  const started = await A.runtime.start(EMP.ryan, 'Start the header.');
  expect(started.ok && started.run.status).toBe('waiting_for_approval');
  for (let i = 0; i < 40 && locks.holder(`agent:${EMP.ryan}`) !== pages.B; i++) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  expect(locks.holder(`agent:${EMP.ryan}`)).toBe(pages.B);
  await pages.B.putAway();
  slow = false;
  return {
    b,
    locks,
    pages,
    A,
    B,
    W,
    taskId,
    runId: latestRun(A).id,
    /** The stale page's interrupted work goes on regardless (the worst case). */
    staleWorkGoesOn: () => working?.(),
    approval: () => present(A.state().approvals.find((item) => item.status === 'pending')),
  };
}
const free = (locks: ReturnType<typeof fakeBrowserLocks>) => {
  const name = `agent:${EMP.ryan}`;
  expect([locks.holder(name), locks.pending(name), locks.stalled(name)]).toEqual([null, 0, false]);
};
const canWorkAgain = async (b: ReturnType<typeof browser>, tab: Tab) => {
  b.script.push(() => say('New work done.'));
  const next = await tab.runtime.start(EMP.ryan, 'Something new.');
  expect(next.ok && next.run.status).toBe('completed');
};

describe('a tab leaves while holding the lock; then the founder decides', () => {
  it.each([
    ['approved', 'completed', 'in_progress', 2],
    ['rejected', 'completed', 'todo', 2],
    ['cancelled', 'completed', 'todo', 2],
  ] as const)(
    '%s: the run goes on once, and the employee is free',
    async (decision, runStatus, taskStatus, calls) => {
      const t = await bLeavesHolding();
      t.b.script.push(() => say('Understood.'));
      const approvalId = t.approval().id;
      if (decision === 'approved') unwrap(t.A.commands.approveRequest(USER_ACTOR, { approvalId }));
      else if (decision === 'rejected')
        unwrap(t.A.commands.rejectRequest(USER_ACTOR, { approvalId, note: 'No.' }));
      else unwrap(t.A.commands.cancelRequest(USER_ACTOR, { approvalId }));
      t.staleWorkGoesOn();
      await t.b.settle();
      for (const tab of [t.A, t.W]) {
        expect(latestRun(tab)).toMatchObject({ id: t.runId, status: runStatus });
        expect(tab.state().tasks[t.taskId]?.status).toBe(taskStatus);
        expect(tab.state().approvals.map((item) => item.status)).toEqual([decision]);
        expect(tab.state().executions).toHaveLength(1);
        expect(tab.app().save.state).not.toBe('error');
        expect(tab.app().runSave.state).not.toBe('error');
      }
      expect(t.b.modelCalls).toHaveLength(calls);
      free(t.locks);
      await canWorkAgain(t.b, t.W);
    },
  );

  it('expired: the run ends as before, nothing is applied, and a late decision is refused', async () => {
    let ahead = 0;
    const t = await bLeavesHolding({ now: () => new Date(Date.now() + ahead).toISOString() });
    const approvalId = t.approval().id;
    ahead = 60 * 24 * 60 * 60_000;
    unwrap(t.A.commands.expireApprovals(SYSTEM_ACTOR));
    t.staleWorkGoesOn();
    await t.b.settle();
    expect(latestRun(t.W)).toMatchObject({
      status: 'timed_out',
      error: { code: 'approval_expired' },
    });
    expect(t.W.commands.approveRequest(USER_ACTOR, { approvalId })).toMatchObject({ ok: false });
    expect(t.W.state().tasks[t.taskId]?.status).toBe('todo');
    expect(t.b.modelCalls).toHaveLength(1);
    free(t.locks);
    await canWorkAgain(t.b, t.W);
  });

  it('the run is stopped instead: it ends cancelled, its request withdrawn', async () => {
    const t = await bLeavesHolding();
    const result = await t.A.runtime.cancel(t.runId);
    expect(result).toMatchObject({ ok: true, run: { status: 'cancelled' } });
    await t.b.settle();
    expect(latestRun(t.W).status).toBe('cancelled');
    expect(t.W.state().approvals[0]?.status).toBe('cancelled');
    expect(t.b.modelCalls).toHaveLength(1);
    free(t.locks);
  });

  it('two tabs decide at the same moment: one decision, one execution, one model call', async () => {
    const t = await bLeavesHolding();
    t.b.script.push(() => say('Done.'));
    const approvalId = t.approval().id;
    t.A.commands.approveRequest(USER_ACTOR, { approvalId });
    t.W.commands.approveRequest(USER_ACTOR, { approvalId });
    await t.b.settle();
    await t.b.settle();
    expect(t.b.modelCalls.length).toBeLessThanOrEqual(2);
    const fresh = await t.b.openTab('D', { page: t.locks.page() });
    await t.b.settle();
    expect(fresh.state().executions.filter((item) => item.status === 'succeeded')).toHaveLength(1);
    expect(fresh.state().tasks[t.taskId]?.status).toBe('in_progress');
    expect(fresh.runs()).toHaveLength(1);
    free(t.locks);
  });

  it('decided in the leaving tab just before it goes: the saved decision is acted on elsewhere', async () => {
    const b = browser();
    const locks = fakeBrowserLocks();
    const pageB = locks.page();
    const A = await b.openTab('A', { page: locks.page() });
    const taskId = await company(A);
    const B = await b.openTab('B', { page: pageB });
    const W = await b.openTab('W', { page: locks.page() });
    b.script.push(
      () => planned(moveTask(taskId)),
      () => say('Done.'),
      () => say('Done.'),
    );
    await A.runtime.start(EMP.ryan, 'Start.');
    await b.settle();
    const approvalId = present(B.state().approvals[0]).id;
    unwrap(B.commands.approveRequest(USER_ACTOR, { approvalId }));
    await B.lifecycle.flush();
    await pageB.putAway();
    await b.settle();
    for (let i = 0; i < 3; i++) {
      W.runtime.recheck();
      await b.settle();
    }
    expect(W.state().approvals[0]?.status).toBe('approved');
    expect(W.state().tasks[taskId]?.status).toBe('in_progress');
    expect(W.runs()).toHaveLength(1);
    expect(['completed', 'failed']).toContain(latestRun(W).status);
    expect(W.state().executions).toHaveLength(1);
    free(locks);
  });
});

describe('a tab leaves while it executes a run', () => {
  it('another tab closes it as interrupted, as for a closed tab; a late answer changes nothing', async () => {
    const b = browser();
    const locks = fakeBrowserLocks();
    const page: FakePage = locks.page();
    const A = await b.openTab('A', { page });
    const taskId = await company(A, false);
    const W = await b.openTab('W', { page: locks.page() });
    const C = await b.openTab('C', { page: locks.page() });
    let answer: () => void = () => undefined;
    b.script.push(
      () =>
        new Promise((resolve) => {
          answer = () => {
            resolve(planned(moveTask(taskId)));
          };
        }),
    );
    void A.runtime.start(EMP.ryan, 'Work.');
    await b.settle();
    expect(latestRun(W).status).toBe('running');
    await page.putAway();
    await b.settle();
    const interrupted = { status: 'failed', error: { code: 'interrupted' } };
    expect(latestRun(W)).toMatchObject(interrupted);
    answer(); // the model answers the page that no longer owns the run
    await b.settle();
    for (const tab of [W, C]) {
      expect(latestRun(tab)).toMatchObject(interrupted);
      expect(tab.state().tasks[taskId]?.status).toBe('todo');
      expect(tab.state().executions).toHaveLength(0);
      expect(tab.app().runSave.state).not.toBe('error');
    }
    expect(b.modelCalls).toEqual(['A']);
    free(locks);
    await canWorkAgain(b, C);
    expect(W.runs()).toHaveLength(2);
  });

  it('does not touch another employee’s run in another tab', async () => {
    const t = await bLeavesHolding();
    unwrap(
      t.W.commands.updateAccessProfile(USER_ACTOR, {
        employeeId: EMP.sarah,
        status: 'active',
        grants: present(t.W.state().accessProfiles[EMP.ryan]).grants,
      }),
    );
    unwrap(
      t.W.commands.updateAgentConfig(USER_ACTOR, {
        employeeId: EMP.sarah,
        patch: { provider: 'test-double', model: 'scripted' },
      }),
    );
    await t.b.settle();
    t.b.script.push(() => say('Sarah is done.'));
    const sarah = await t.W.runtime.start(EMP.sarah, 'Design it.');
    expect(sarah.ok && sarah.run.status).toBe('completed');
    expect(t.W.runs().find((run) => run.id === t.runId)?.status).toBe('waiting_for_approval');
  });
});
