import { describe, expect, it } from 'vitest';
import type { CoordinationPlan, Meeting, Run, Task } from '../types';
import {
  failureResolution,
  failureWork,
  isFailedRun,
  isUnresolvedFailure,
  type ResolutionSource,
} from './failureResolution';

/*
 * R7.1, founder decision B: when a failed run stops needing the founder.
 * Minimal records: only the fields the rule reads.
 */

const run = (id: string, status: Run['status'], extra: Record<string, unknown> = {}) =>
  ({
    id,
    status,
    employeeId: 'emp_alex',
    continuesRunId: null,
    link: null,
    ...extra,
  }) as unknown as Run;
const assignmentRun = (id: string, extra: Record<string, unknown> = {}) =>
  run(id, 'failed', {
    link: { kind: 'assignment', planId: 'plan_1', assignmentId: 'a1' },
    ...extra,
  });
const task = (status: Task['status'], assigneeId: string | null = 'emp_alex') =>
  ({ id: 'task_1', status, assigneeId }) as unknown as Task;
const plan = (
  status: CoordinationPlan['status'] = 'launched',
  employeeId = 'emp_alex',
  taskId: string | null = 'task_1',
) =>
  ({
    id: 'plan_1',
    status,
    assignments: [{ id: 'a1', employeeId, taskId, dependsOn: [] }],
  }) as unknown as CoordinationPlan;
const source = (
  parts: { tasks?: Task[]; plans?: CoordinationPlan[]; meetings?: Meeting[] } = {},
): ResolutionSource => ({
  tasks: Object.fromEntries((parts.tasks ?? []).map((item) => [item.id, item])),
  plans: parts.plans ?? [],
  meetings: Object.fromEntries((parts.meetings ?? []).map((item) => [item.id, item])),
});

describe('failure resolution (R7.1)', () => {
  it('only failed and timed-out runs are failures (interrupted runs end as failed)', () => {
    expect(isFailedRun(run('r', 'failed'))).toBe(true);
    expect(isFailedRun(run('r', 'timed_out'))).toBe(true);
    for (const status of [
      'preparing',
      'running',
      'waiting_for_approval',
      'completed',
      'cancelled',
    ] as const) {
      expect(isFailedRun(run('r', status))).toBe(false);
      expect(failureResolution(run('r', status), source(), [])).toBeNull();
    }
  });

  it('1. a failed one-off run with no continuation stays unresolved', () => {
    const failed = run('run_1', 'failed', { origin: 'instruction' });
    expect(isUnresolvedFailure(failed, source(), [failed])).toBe(true);
  });

  it('2. a later run that continues it resolves it', () => {
    const failed = run('run_1', 'failed');
    const next = run('run_2', 'running', { continuesRunId: 'run_1' });
    expect(failureResolution(failed, source(), [failed, next])).toEqual({
      kind: 'continued',
      runId: 'run_2',
    });
  });

  it('3. its task later completed resolves it', () => {
    const failed = assignmentRun('run_1');
    expect(
      failureResolution(failed, source({ tasks: [task('done')], plans: [plan()] }), [failed]),
    ).toEqual({ kind: 'task_completed', taskId: 'task_1' });
  });

  it('4. its task later cancelled resolves it', () => {
    const failed = assignmentRun('run_1');
    expect(
      failureResolution(failed, source({ tasks: [task('cancelled')], plans: [plan()] }), [failed]),
    ).toEqual({ kind: 'task_cancelled', taskId: 'task_1' });
  });

  it('5. its assignment reassigned to someone else resolves it (assignment or task owner)', () => {
    const failed = assignmentRun('run_1');
    expect(
      failureResolution(
        failed,
        source({ tasks: [task('todo', 'emp_sarah')], plans: [plan('launched', 'emp_sarah')] }),
        [failed],
      ),
    ).toEqual({ kind: 'reassigned', employeeId: 'emp_sarah', taskId: 'task_1', planId: 'plan_1' });
    // The task moved even if the plan still names the original owner.
    expect(
      failureResolution(failed, source({ tasks: [task('todo', 'emp_sarah')], plans: [plan()] }), [
        failed,
      ]),
    ).toMatchObject({ kind: 'reassigned', employeeId: 'emp_sarah' });
  });

  it('6. its plan cancelled resolves it', () => {
    const failed = assignmentRun('run_1');
    expect(
      failureResolution(failed, source({ tasks: [task('todo')], plans: [plan('cancelled')] }), [
        failed,
      ]),
    ).toEqual({ kind: 'plan_cancelled', planId: 'plan_1' });
  });

  it('7. its plan closed resolves it', () => {
    const failed = assignmentRun('run_1');
    expect(
      failureResolution(failed, source({ tasks: [task('todo')], plans: [plan('closed')] }), [
        failed,
      ]),
    ).toEqual({ kind: 'plan_closed', planId: 'plan_1' });
  });

  it('8. a failed run with no linked task stays unresolved (still open work: no record says otherwise)', () => {
    const failed = assignmentRun('run_1');
    const noTask = plan('launched', 'emp_alex', null);
    expect(isUnresolvedFailure(failed, source({ plans: [noTask] }), [failed])).toBe(true);
    // Its task still open and still theirs: unresolved.
    expect(
      isUnresolvedFailure(failed, source({ tasks: [task('in_progress')], plans: [plan()] }), [
        failed,
      ]),
    ).toBe(true);
  });

  it('9. missing or incomplete history never resolves a failure', () => {
    const failed = assignmentRun('run_1');
    // The plan is gone.
    expect(isUnresolvedFailure(failed, source(), [failed])).toBe(true);
    // The assignment is gone.
    const otherAssignment = {
      ...plan(),
      assignments: [{ id: 'a9', employeeId: 'emp_alex', taskId: 'task_1', dependsOn: [] }],
    } as unknown as CoordinationPlan;
    expect(isUnresolvedFailure(failed, source({ plans: [otherAssignment] }), [failed])).toBe(true);
    // The task was deleted: not evidence that the work was done.
    expect(isUnresolvedFailure(failed, source({ plans: [plan()] }), [failed])).toBe(true);
    // The task is unassigned: ambiguous, so not "reassigned".
    expect(
      isUnresolvedFailure(failed, source({ tasks: [task('todo', null)], plans: [plan()] }), [
        failed,
      ]),
    ).toBe(true);
    // A meeting preparation whose meeting no longer exists.
    const prep = run('run_2', 'failed', {
      link: { kind: 'meeting_preparation', meetingId: 'meet_1', employeeId: 'emp_alex' },
    });
    expect(isUnresolvedFailure(prep, source(), [prep])).toBe(true);
  });

  it('a meeting preparation is resolved when its meeting is completed or cancelled, not before', () => {
    const prep = run('run_2', 'failed', {
      link: { kind: 'meeting_preparation', meetingId: 'meet_1', employeeId: 'emp_alex' },
    });
    const meeting = (status: Meeting['status']) => ({ id: 'meet_1', status }) as unknown as Meeting;
    expect(isUnresolvedFailure(prep, source({ meetings: [meeting('scheduled')] }), [prep])).toBe(
      true,
    );
    expect(failureResolution(prep, source({ meetings: [meeting('completed')] }), [prep])).toEqual({
      kind: 'meeting_ended',
      meetingId: 'meet_1',
    });
    expect(failureResolution(prep, source({ meetings: [meeting('cancelled')] }), [prep])).toEqual({
      kind: 'meeting_ended',
      meetingId: 'meet_1',
    });
  });

  it('reports the work a failed run was for, only from records that exist', () => {
    const failed = assignmentRun('run_1');
    expect(failureWork(failed, source({ plans: [plan()] }))).toEqual({
      planId: 'plan_1',
      assignmentId: 'a1',
      taskId: 'task_1',
      meetingId: null,
    });
    expect(failureWork(run('run_x', 'failed'), source())).toEqual({
      planId: null,
      assignmentId: null,
      taskId: null,
      meetingId: null,
    });
  });

  it('resolving changes no record: the failed run is returned exactly as it was', () => {
    const failed = assignmentRun('run_1', {
      error: { code: 'provider_unavailable', message: 'down' },
      deliverable: { summary: 'partial' },
    });
    const records = source({ tasks: [task('done')], plans: [plan()] });
    const before = JSON.stringify({ failed, records });
    expect(failureResolution(failed, records, [failed])?.kind).toBe('task_completed');
    expect(JSON.stringify({ failed, records })).toBe(before);
  });
});
