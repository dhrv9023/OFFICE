import { describe, expect, it } from 'vitest';
import { defaultGrants } from '@/domain/rules/access';
import { USER_ACTOR } from '@/domain/types';
import type { ModelResponse } from '@/runtime/provider';
import { StorageError } from '@/services/storage/types';
import { DEPT, EMP } from '@/test/factories';
import { present, unwrap } from '@/test/harness';
import { createControlledStorage } from '@/test/storage';
import {
  browser,
  call,
  company,
  latestRun,
  moveTask,
  planCalls,
  planned,
  tools,
} from '@/test/tabs';

/*
 * Phase 2.4: execution plans through crashes, reloads, other tabs and revoked
 * access. Several "tabs" share one disk and one lock hub (src/test/tabs.ts).
 */

const never = () => new Promise<ModelResponse>(() => undefined);
const report = (summary: string) => call('submit_report', { summary });

describe('plans across crashes, reloads and tabs (Phase 2.4)', () => {
  it('crash right after the plan: another tab closes the run; the plan and an honest deliverable survive', async () => {
    const b = browser();
    const a = await b.openTab('A');
    await company(a, false);
    const c = await b.openTab('B');
    b.script.push(() => tools(...planCalls(['propose_change_task_status'])), never);
    void a.runtime.start(EMP.ryan, 'Move my task on.');
    await b.settle();
    expect(latestRun(c).plan?.steps[0]?.status).toBe('running'); // the plan reached disk
    a.close();
    await b.settle();

    const run = latestRun(c);
    expect(run).toMatchObject({ status: 'failed', error: { code: 'interrupted' } });
    expect(run.plan?.steps.map((step) => step.status)).toEqual(['cancelled']);
    expect(run.deliverable).toMatchObject({ status: 'failed', author: 'runtime', actions: [] });
    expect(b.modelCalls).toEqual(['A', 'A']); // never replayed
  });

  it('crash after an action is saved but before its step: the action is evidence on the deliverable', async () => {
    const b = browser();
    const controlled = createControlledStorage(b.disk);
    const a = await b.openTab('A', { storage: controlled.storage });
    const taskId = await company(a, false);
    const c = await b.openTab('B');
    b.script.push(() => {
      controlled.fail('putRun', new StorageError('write_failed', 'The page is closing.'));
      return planned(moveTask(taskId));
    });
    void a.runtime.start(EMP.ryan, 'Start the header.');
    await b.settle();
    a.close();
    await b.settle();

    const run = latestRun(c);
    expect(run.error?.code).toBe('interrupted');
    expect(c.state().tasks[taskId]?.status).toBe('in_progress'); // it happened, once
    expect(c.state().executions).toHaveLength(1);
    expect(run.deliverable?.actions).toEqual([
      expect.objectContaining({ action: 'changeTaskStatus', status: 'succeeded' }) as unknown,
    ]);
    expect(run.deliverable?.entityIds).toContain(taskId);
    expect(run.deliverable?.status).toBe('partially_completed');
    expect(b.modelCalls).toEqual(['A']);
  });

  it('reload while waiting for approval: decided in another tab, the step continues and the report completes', async () => {
    const b = browser();
    const a = await b.openTab('A');
    const taskId = await company(a); // Ryan's status changes ask the founder first
    b.script.push(
      () => planned(moveTask(taskId)),
      () => tools(call('complete_step', { step_id: 's1', outcome: 'Moved.' }), report('Moved it.')),
    );
    const waiting = await a.runtime.start(EMP.ryan, 'Start the header.');
    expect(waiting.ok && waiting.run.plan?.steps[0]?.status).toBe('awaiting_approval');
    const reloaded = await b.openTab('A after reload');
    a.close();
    void reloaded.runtime.recover();
    await b.settle();
    const approval = present(reloaded.state().approvals.find((item) => item.status === 'pending'));
    unwrap(reloaded.commands.approveRequest(USER_ACTOR, { approvalId: approval.id }));
    await b.settle();

    const run = latestRun(reloaded);
    expect(run.status).toBe('completed');
    expect(run.plan?.steps[0]).toMatchObject({ status: 'completed', outcome: 'Moved.' });
    expect(run.deliverable).toMatchObject({ status: 'completed', author: 'employee' });
    expect(reloaded.state().tasks[taskId]?.status).toBe('in_progress');
    expect(b.modelCalls.filter((name) => name === 'A after reload')).toHaveLength(1);
  });

  it('the approving tab crashes right after approving: applied with the decision, resumed once elsewhere', async () => {
    const b = browser();
    const a = await b.openTab('A');
    const taskId = await company(a);
    const c = await b.openTab('B');
    b.script.push(
      () => planned(moveTask(taskId)),
      () => tools(call('complete_step', { step_id: 's1', outcome: 'Moved.' }), report('Moved it.')),
    );
    await a.runtime.start(EMP.ryan, 'Start the header.');
    await b.settle();
    // There is no window "approved but not executed": the approval applies the
    // action in the same commit. B saves that commit, then dies before resuming.
    c.lifecycle.syncRuns = () => Promise.resolve(false); // B never acts on the run
    const approval = present(c.state().approvals.find((item) => item.status === 'pending'));
    unwrap(c.commands.approveRequest(USER_ACTOR, { approvalId: approval.id }));
    await c.lifecycle.flush();
    c.close();
    await b.settle();

    expect(a.state().tasks[taskId]?.status).toBe('in_progress');
    expect(a.state().executions.filter((item) => item.status === 'succeeded')).toHaveLength(1);
    expect(latestRun(a)).toMatchObject({ status: 'completed' });
    expect(b.modelCalls).toEqual(['A', 'A']); // the first call, and exactly one resume
  });

  it('access revoked while waiting: the approval cannot apply it, and the step records the refusal', async () => {
    const b = browser();
    const a = await b.openTab('A');
    const taskId = await company(a);
    b.script.push(
      () => planned(moveTask(taskId)),
      () =>
        tools(
          call('fail_step', {
            step_id: 's1',
            reason: 'The founder’s approval could not apply it.',
          }),
          report('I could not move the task.'),
        ),
    );
    await a.runtime.start(EMP.ryan, 'Start the header.');
    unwrap(
      a.commands.updateAccessProfile(USER_ACTOR, {
        employeeId: EMP.ryan,
        grants: defaultGrants({ departmentId: DEPT.frontend }).filter(
          (grant) => grant.permission !== 'task.change_status',
        ),
      }),
    );
    const approval = present(a.state().approvals.find((item) => item.status === 'pending'));
    a.commands.approveRequest(USER_ACTOR, { approvalId: approval.id }); // re-authorized: refused
    await b.settle();

    const run = latestRun(a);
    expect(a.state().tasks[taskId]?.status).toBe('todo'); // never applied
    expect(run.plan?.steps[0]).toMatchObject({ status: 'failed', failures: 1 });
    expect(run.deliverable).toMatchObject({ status: 'failed', author: 'employee' });
    expect(run.deliverable?.actions[0]?.status).not.toBe('succeeded');
  });
});
