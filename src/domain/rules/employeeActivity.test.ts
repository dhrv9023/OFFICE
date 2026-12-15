import { describe, expect, it } from 'vitest';
import type {
  AccessProfile,
  ApprovalRequest,
  CoordinationPlan,
  Execution,
  Meeting,
  Run,
  Task,
} from '../types';
import {
  ACTIVITY_PRECEDENCE,
  deriveWorkforceActivity,
  employeeActivity,
  type ActivitySources,
  type EmployeeActivity,
} from './employeeActivity';

/*
 * R7.1: one rule for what an employee is doing, from records only. Minimal
 * records (just the fields the rule reads), one employee "Alex" unless stated.
 */

const NOW = '2026-12-10T12:00:00.000Z';
const LATER = '2026-12-10T13:00:00.000Z';
const EARLIER = '2026-12-10T11:00:00.000Z';
const ALEX = 'emp_alex';
const SARAH = 'emp_sarah';

const run = (id: string, status: Run['status'], extra: Record<string, unknown> = {}) =>
  ({
    id,
    status,
    employeeId: ALEX,
    continuesRunId: null,
    link: null,
    startedAt: EARLIER,
    updatedAt: EARLIER,
    endedAt: null,
    ...extra,
  }) as unknown as Run;
const task = (id: string, status: Task['status'], assigneeId: string | null = ALEX) =>
  ({ id, status, assigneeId }) as unknown as Task;
const execution = (id: string, requestId: string) => ({ id, requestId }) as unknown as Execution;
const approval = (
  id: string,
  status: ApprovalRequest['status'],
  executionId: string,
  extra: Partial<ApprovalRequest> = {},
) =>
  ({
    id,
    status,
    executionId,
    requesterId: ALEX,
    expiresAt: LATER,
    ...extra,
  }) as unknown as ApprovalRequest;
const meeting = (id: string, status: Meeting['status'], participantIds = [ALEX]) =>
  ({ id, status, participantIds }) as unknown as Meeting;
const access = (status: AccessProfile['status']) => ({ status }) as unknown as AccessProfile;
const plan = (
  id: string,
  status: CoordinationPlan['status'],
  assignments: { id: string; employeeId: string; taskId: string | null; dependsOn?: string[] }[],
) =>
  ({
    id,
    status,
    assignments: assignments.map((item) => ({ dependsOn: [], ...item })),
  }) as unknown as CoordinationPlan;

interface Parts {
  runs?: Run[];
  tasks?: Task[];
  approvals?: ApprovalRequest[];
  executions?: Execution[];
  plans?: CoordinationPlan[];
  meetings?: Meeting[];
  access?: Record<string, AccessProfile>;
  seen?: string[];
  now?: string;
}
const sources = (parts: Parts = {}): ActivitySources =>
  ({
    state: {
      employees: { [ALEX]: { id: ALEX }, [SARAH]: { id: SARAH } },
      tasks: Object.fromEntries((parts.tasks ?? []).map((item) => [item.id, item])),
      approvals: parts.approvals ?? [],
      executions: parts.executions ?? [],
      plans: parts.plans ?? [],
      meetings: Object.fromEntries((parts.meetings ?? []).map((item) => [item.id, item])),
      accessProfiles: parts.access ?? {},
    },
    runs: parts.runs ?? [],
    seenFailedRuns: new Set(parts.seen ?? []),
    now: parts.now ?? NOW,
  }) as unknown as ActivitySources;
const alex = (parts: Parts = {}): EmployeeActivity => {
  const result = employeeActivity(ALEX, sources(parts));
  if (!result) throw new Error('no activity for Alex');
  return result;
};
const kinds = (activity: EmployeeActivity) => activity.reasons.map((reason) => reason.kind);

/* Record sets, one per state. */
const FAILED: Parts = { runs: [run('run_f', 'failed')] };
const APPROVAL: Parts = {
  runs: [run('run_w', 'waiting_for_approval')],
  executions: [execution('exe_1', 'run_w:deleteTask')],
  approvals: [approval('apr_1', 'pending', 'exe_1')],
};
const BLOCKED: Parts = { tasks: [task('task_b', 'blocked')] };
const RUNNING: Parts = { runs: [run('run_r', 'running')] };
const SUSPENDED: Parts = { access: { [ALEX]: access('suspended') } };
const MEETING: Parts = { meetings: [meeting('meet_1', 'in_progress')] };
const ASSIGNED: Parts = { tasks: [task('task_a', 'in_progress')] };
const merge = (...sets: Parts[]): Parts => ({
  runs: sets.flatMap((set) => set.runs ?? []),
  tasks: sets.flatMap((set) => set.tasks ?? []),
  approvals: sets.flatMap((set) => set.approvals ?? []),
  executions: sets.flatMap((set) => set.executions ?? []),
  plans: sets.flatMap((set) => set.plans ?? []),
  meetings: sets.flatMap((set) => set.meetings ?? []),
  access: Object.assign({}, ...sets.map((set) => set.access ?? {})) as Record<
    string,
    AccessProfile
  >,
});

describe('employee activity: one state per employee (R7.1)', () => {
  it('has the approved precedence', () => {
    expect(ACTIVITY_PRECEDENCE).toEqual([
      'failed',
      'waiting_for_approval',
      'blocked',
      'running',
      'suspended',
      'in_meeting',
      'assigned',
      'available',
    ]);
  });

  it.each([
    ['failed', FAILED],
    ['waiting_for_approval', APPROVAL],
    ['blocked', BLOCKED],
    ['running', RUNNING],
    ['suspended', SUSPENDED],
    ['in_meeting', MEETING],
    ['assigned', ASSIGNED],
    ['available', {}],
  ] as const)('primary state: %s, from its record', (state, parts) => {
    expect(alex(parts).primary).toBe(state);
  });

  it('every state outranks every state below it, and keeps the lower ones as reasons', () => {
    const sets: Record<string, Parts> = {
      failed: FAILED,
      waiting_for_approval: APPROVAL,
      blocked: BLOCKED,
      running: RUNNING,
      suspended: SUSPENDED,
      in_meeting: MEETING,
      assigned: ASSIGNED,
    };
    const order = Object.entries(sets);
    order.forEach(([a, high], index) => {
      for (const [b, low] of order.slice(index + 1)) {
        const activity = alex(merge(high, low));
        expect(activity.primary, `${a} over ${b}`).toBe(a);
        expect(kinds(activity), `${a} + ${b} keeps both`).toEqual(expect.arrayContaining([a, b]));
      }
    });
  });
});

describe('precedence pairs named by the founder (R7.1)', () => {
  it('meeting + approval: the approval is shown, the meeting is kept', () => {
    const activity = alex(merge(MEETING, APPROVAL));
    expect(activity.primary).toBe('waiting_for_approval');
    expect(kinds(activity)).toContain('in_meeting');
  });

  it('meeting + failure: the failure is shown, the meeting is kept', () => {
    const activity = alex(merge(MEETING, FAILED));
    expect(activity.primary).toBe('failed');
    expect(activity.reasons).toContainEqual({ kind: 'in_meeting', meetingId: 'meet_1' });
  });

  it('running + blocked task: blocked is shown, and execution is still reported as real', () => {
    const activity = alex(merge(RUNNING, BLOCKED));
    expect(activity.primary).toBe('blocked');
    expect(activity.execution).toEqual({ kind: 'executing', runId: 'run_r', status: 'running' });
  });

  it('suspended + failure: the failure is shown, suspension is kept', () => {
    const activity = alex(merge(SUSPENDED, FAILED));
    expect(activity.primary).toBe('failed');
    expect(kinds(activity)).toContain('suspended');
  });

  it('suspended + running: suspension does not stop a run, so the run is reported as running', () => {
    // Suspension cancels nothing; the runtime ends the run at its next round.
    const activity = alex(merge(SUSPENDED, RUNNING));
    expect(activity.primary).toBe('running');
    expect(activity.execution.kind).toBe('executing');
    expect(kinds(activity)).toContain('suspended');
  });

  it('assigned + meeting: the meeting is shown, the task is kept', () => {
    const activity = alex(merge(ASSIGNED, MEETING));
    expect(activity.primary).toBe('in_meeting');
    expect(activity.reasons).toContainEqual({
      kind: 'assigned',
      taskId: 'task_a',
      taskStatus: 'in_progress',
    });
  });

  it('failed + approval: the failure is shown, the approval is kept', () => {
    const activity = alex(merge(FAILED, APPROVAL));
    expect(activity.primary).toBe('failed');
    expect(kinds(activity)).toContain('waiting_for_approval');
  });
});

describe('approvals come from approval records (R7.1, decision C)', () => {
  it('a pending request with its waiting run: waiting, tied to that run', () => {
    expect(alex(APPROVAL).reasons[0]).toEqual({
      kind: 'waiting_for_approval',
      approvalId: 'apr_1',
      executionId: 'exe_1',
      runId: 'run_w',
      expired: false,
    });
    expect(alex(APPROVAL).execution).toEqual({ kind: 'waiting_for_approval', runId: 'run_w' });
  });

  it('a pending request with no run at all is still waiting', () => {
    const activity = alex({
      executions: [execution('exe_2', 'manual-request')],
      approvals: [approval('apr_2', 'pending', 'exe_2')],
    });
    expect(activity.primary).toBe('waiting_for_approval');
    expect(activity.reasons[0]).toMatchObject({ approvalId: 'apr_2', runId: null });
    expect(activity.execution).toEqual({ kind: 'none' });
  });

  it.each(['approved', 'rejected', 'cancelled', 'stale', 'expired'] as const)(
    'a %s request is not waiting, even while its run still says waiting',
    (status) => {
      const activity = alex({
        runs: [run('run_w', 'waiting_for_approval')],
        executions: [execution('exe_1', 'run_w:deleteTask')],
        approvals: [approval('apr_1', status, 'exe_1')],
      });
      expect(activity.primary).not.toBe('waiting_for_approval');
      expect(kinds(activity)).not.toContain('waiting_for_approval');
      // The run's own state is kept, separately, and is never "executing".
      expect(activity.reasons).toContainEqual({ kind: 'run_waiting', runId: 'run_w' });
      expect(activity.execution.kind).toBe('waiting_for_approval');
    },
  );

  it('a request still pending past its expiry (before the sweep) is reported but not waiting', () => {
    const activity = alex({
      executions: [execution('exe_1', 'x')],
      approvals: [approval('apr_1', 'pending', 'exe_1', { expiresAt: EARLIER })],
    });
    expect(activity.primary).toBe('available');
    expect(activity.reasons[0]).toMatchObject({ kind: 'waiting_for_approval', expired: true });
  });

  it('is never tied to a run of another employee, nor attributed to an unknown requester', () => {
    const activity = deriveWorkforceActivity(
      sources({
        runs: [run('run_s', 'waiting_for_approval', { employeeId: SARAH })],
        executions: [execution('exe_1', 'run_s:deleteTask'), execution('exe_2', 'run_x:y')],
        approvals: [
          approval('apr_1', 'pending', 'exe_1'), // requester Alex, run is Sarah's
          approval('apr_2', 'pending', 'exe_2', { requesterId: 'emp_gone' } as never),
          approval('apr_3', 'pending', 'exe_missing'),
        ],
      }),
    );
    const forAlex = activity.get(ALEX);
    expect(forAlex?.reasons).toEqual([
      expect.objectContaining({ approvalId: 'apr_1', runId: null }),
      expect.objectContaining({ approvalId: 'apr_3', runId: null }),
    ]);
    expect([...activity.keys()]).toEqual([ALEX, SARAH]);
    // Sarah's run is waiting, but no pending request of hers ties to it.
    expect(activity.get(SARAH as never)?.primary).toBe('available');
  });
});

describe('execution truth: only a live run is execution (R7.1)', () => {
  it.each(['in_progress', 'in_review'] as const)(
    'a task %s with no run is assigned, not executing',
    (status) => {
      const activity = alex({ tasks: [task('task_1', status)] });
      expect(activity.primary).toBe('assigned');
      expect(activity.execution).toEqual({ kind: 'none' });
    },
  );

  it.each(['preparing', 'running'] as const)('a %s run is executing', (status) => {
    const activity = alex({ runs: [run('run_1', status)] });
    expect(activity.primary).toBe('running');
    expect(activity.execution).toEqual({ kind: 'executing', runId: 'run_1', status });
  });

  it('waiting for approval is not execution', () => {
    expect(alex(APPROVAL).execution.kind).toBe('waiting_for_approval');
  });

  it.each([
    ['failed', {}],
    ['cancelled', {}],
    ['timed_out', {}],
    ['completed', {}],
    ['failed', { error: { code: 'interrupted', message: 'The tab closed.' } }],
  ] as const)('a %s run is not execution', (status, extra) => {
    const activity = alex({ runs: [run('run_1', status, extra)] });
    expect(activity.execution).toEqual({ kind: 'none' });
    expect(kinds(activity)).not.toContain('running');
  });

  it('another employee’s run is never attributed to this one', () => {
    const all = deriveWorkforceActivity(
      sources({ runs: [run('run_s', 'running', { employeeId: SARAH })] }),
    );
    expect(all.get(ALEX as never)?.execution).toEqual({ kind: 'none' });
    expect(all.get(ALEX as never)?.primary).toBe('available');
    expect(all.get(SARAH as never)?.primary).toBe('running');
  });

  it('a task in progress while a run executes is both: running, with the task kept', () => {
    const activity = alex(merge(ASSIGNED, RUNNING));
    expect(activity.primary).toBe('running');
    expect(kinds(activity)).toEqual(['running', 'assigned']);
  });
});

describe('blocked is not waiting (R7.1)', () => {
  const twoStep = (firstRun: Run | null, firstTask: Task['status'] = 'todo') => ({
    runs: firstRun ? [firstRun] : [],
    tasks: [task('task_1', firstTask, SARAH), task('task_2', 'todo')],
    plans: [
      plan('plan_1', 'launched', [
        { id: 'a1', employeeId: SARAH, taskId: 'task_1' },
        { id: 'a2', employeeId: ALEX, taskId: 'task_2', dependsOn: ['a1'] },
      ]),
    ],
  });

  it('an assignment waiting for earlier work is waiting, not blocked', () => {
    const activity = alex(twoStep(null));
    expect(activity.primary).toBe('available');
    expect(activity.reasons).toContainEqual({
      kind: 'waiting_on_dependencies',
      planId: 'plan_1',
      assignmentId: 'a2',
      taskId: 'task_2',
    });
    expect(kinds(activity)).not.toContain('blocked');
  });

  it('an assignment whose dependency failed is blocked, with its plan and task', () => {
    const failed = run('run_s', 'failed', {
      employeeId: SARAH,
      link: { kind: 'assignment', planId: 'plan_1', assignmentId: 'a1' },
    });
    const activity = alex(twoStep(failed));
    expect(activity.primary).toBe('blocked');
    expect(activity.reasons).toContainEqual({
      kind: 'blocked',
      source: 'assignment',
      planId: 'plan_1',
      assignmentId: 'a2',
      taskId: 'task_2',
    });
  });

  it('a blocked task is blocked, from the task record', () => {
    expect(alex(BLOCKED).reasons).toEqual([{ kind: 'blocked', source: 'task', taskId: 'task_b' }]);
  });

  it('only launched plans count', () => {
    const draft = { ...twoStep(null), plans: [{ ...twoStep(null).plans[0], status: 'draft' }] };
    expect(kinds(alex(draft as Parts))).not.toContain('waiting_on_dependencies');
  });
});

describe('failures: unresolved, seen and resolved stay separate (R7.1, decisions B and D)', () => {
  const assignmentFailure = run('run_f', 'failed', {
    link: { kind: 'assignment', planId: 'plan_1', assignmentId: 'a1' },
    endedAt: EARLIER,
  });
  const withTask = (status: Task['status']): Parts => ({
    runs: [assignmentFailure],
    tasks: [task('task_1', status)],
    plans: [plan('plan_1', 'launched', [{ id: 'a1', employeeId: ALEX, taskId: 'task_1' }])],
  });

  it('an unresolved, unseen failure asks for attention, with the records behind it', () => {
    const activity = alex(withTask('in_progress'));
    expect(activity.primary).toBe('failed');
    expect(activity.reasons[0]).toEqual({
      kind: 'failed',
      runId: 'run_f',
      seen: false,
      planId: 'plan_1',
      assignmentId: 'a1',
      taskId: 'task_1',
      meetingId: null,
    });
    expect(activity.failures).toEqual([
      { runId: 'run_f', resolution: null, seen: false, attention: true },
    ]);
  });

  it('10. seen but not resolved: no longer the primary state, still an unresolved failure', () => {
    const activity = alex({ ...withTask('in_progress'), seen: ['run_f'] });
    expect(activity.primary).toBe('assigned');
    expect(activity.reasons[0]).toMatchObject({ kind: 'failed', runId: 'run_f', seen: true });
    expect(activity.failures[0]).toMatchObject({ resolution: null, seen: true, attention: false });
  });

  it('11. resolved but not seen: no attention, and the failure stays in their history', () => {
    const activity = alex(withTask('done'));
    expect(kinds(activity)).not.toContain('failed');
    expect(activity.primary).toBe('available');
    expect(activity.failures).toEqual([
      {
        runId: 'run_f',
        resolution: { kind: 'task_completed', taskId: 'task_1' },
        seen: false,
        attention: false,
      },
    ]);
  });

  it('seen changes only seen and attention, never resolution or anything else', () => {
    const unseen = alex(withTask('in_progress'));
    const seen = alex({ ...withTask('in_progress'), seen: ['run_f'] });
    expect(seen.failures[0]?.resolution).toEqual(unseen.failures[0]?.resolution);
    expect(seen.execution).toEqual(unseen.execution);
    const strip = (activity: EmployeeActivity) =>
      activity.reasons.map((reason) =>
        reason.kind === 'failed' ? { ...reason, seen: null } : reason,
      );
    expect(strip(seen)).toEqual(strip(unseen));
  });

  it('a failure with missing history is kept, not silently dropped', () => {
    const activity = alex({ runs: [assignmentFailure] }); // no plan, no task
    expect(activity.primary).toBe('failed');
    expect(activity.reasons[0]).toMatchObject({ kind: 'failed', taskId: null, planId: 'plan_1' });
  });

  it('lists every failed run of theirs, newest first', () => {
    const activity = alex({
      runs: [
        run('run_old', 'failed', { endedAt: EARLIER }),
        run('run_new', 'timed_out', { endedAt: NOW }),
      ],
    });
    expect(activity.failures.map((item) => item.runId)).toEqual(['run_new', 'run_old']);
  });
});

describe('determinism and refresh (R7.1)', () => {
  const everything = (): Parts =>
    merge(FAILED, APPROVAL, BLOCKED, RUNNING, SUSPENDED, MEETING, ASSIGNED, {
      tasks: [task('task_q', 'todo'), task('task_s', 'in_progress', SARAH)],
    });

  it('the same records give the same result, every time', () => {
    const first = deriveWorkforceActivity(sources(everything()));
    const second = deriveWorkforceActivity(sources(everything()));
    expect([...second.entries()]).toEqual([...first.entries()]);
  });

  it('a reload (records read back from storage) gives the same result', () => {
    const records = everything();
    const reloaded = JSON.parse(JSON.stringify(records)) as Parts;
    expect([...deriveWorkforceActivity(sources(reloaded)).entries()]).toEqual([
      ...deriveWorkforceActivity(sources(records)).entries(),
    ]);
  });

  it('the order the records arrive in does not change the result', () => {
    const records = everything();
    const reversed: Parts = {
      ...records,
      runs: [...(records.runs ?? [])].reverse(),
      tasks: [...(records.tasks ?? [])].reverse(),
      approvals: [...(records.approvals ?? [])].reverse(),
      meetings: [...(records.meetings ?? [])].reverse(),
    };
    expect(alex(reversed)).toEqual(alex(records));
  });

  it('reasons come in precedence order', () => {
    expect(kinds(alex(everything()))).toEqual([
      'failed',
      'waiting_for_approval',
      'blocked',
      'running',
      // No 'run_waiting': the waiting run has its own pending request.
      'suspended',
      'in_meeting',
      'assigned',
      'queued',
    ]);
  });

  it('reads nothing but its inputs and changes none of them', () => {
    const input = sources(everything());
    const before = JSON.stringify({ ...input, seenFailedRuns: [...input.seenFailedRuns] });
    deriveWorkforceActivity(input);
    expect(JSON.stringify({ ...input, seenFailedRuns: [...input.seenFailedRuns] })).toBe(before);
  });

  it('an employee who is not in the workspace gets nothing', () => {
    expect(employeeActivity('emp_nobody', sources())).toBeNull();
  });
});
