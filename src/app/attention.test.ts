import { describe, expect, it } from 'vitest';
import type { ApprovalRequest, Run, Task, WorkspaceState } from '@/domain/types';
import { isExpired } from '@/domain/rules/runs';
import { deriveAttention, isUnresolvedFailure } from './attention';

/** R7.1: deriveAttention also reads plans and meetings (failure resolution). */
type Source = Pick<
  WorkspaceState,
  'approvals' | 'tasks' | 'employees' | 'executions' | 'plans' | 'meetings'
>;

/*
 * R4: "Needs you" is derived from records only. These are minimal records:
 * just the fields the derivation reads.
 */

const approval = (id: string, status: ApprovalRequest['status'], expiresAt: string) =>
  ({
    id,
    status,
    requesterId: 'emp_alex',
    summary: `Delete task ${id}`,
    reason: 'Superseded.',
    policyReason: 'Deleting needs the founder.',
    createdAt: '2026-12-01T10:00:00.000Z',
    expiresAt,
  }) as unknown as ApprovalRequest;

const run = (id: string, status: Run['status'], extra: Record<string, unknown> = {}) =>
  ({
    id,
    status,
    employeeId: 'emp_alex',
    instruction: 'Write the plan.',
    continuesRunId: null,
    steps: [],
    transcript: [],
    pendingExecutionIds: [],
    error: { code: 'provider_unavailable', message: 'down' },
    updatedAt: '2026-12-01T11:00:00.000Z',
    endedAt: '2026-12-01T11:00:00.000Z',
    ...extra,
  }) as unknown as Run;

const task = (id: string, status: Task['status'], updatedAt = '2026-12-01T09:00:00.000Z') =>
  ({
    id,
    status,
    title: `Task ${id}`,
    assigneeId: 'emp_sarah',
    blockedReason: null,
    updatedAt,
  }) as unknown as Task;

const state = (parts: { approvals?: ApprovalRequest[]; tasks?: Task[] }): Source =>
  ({
    approvals: parts.approvals ?? [],
    tasks: Object.fromEntries((parts.tasks ?? []).map((item) => [item.id, item])),
    employees: { emp_alex: { name: 'Alex Morgan' }, emp_sarah: { name: 'Sarah Chen' } },
    executions: [],
    plans: [],
    meetings: {},
  }) as unknown as Source;

/** R7.3: Needs you reads the current time (approval expiry); before every fixture's expiry. */
const NOW = '2026-12-02T12:00:00.000Z';
const attentionAt = (
  source: Source,
  runs: readonly Run[],
  seen: ReadonlySet<string>,
  now: string = NOW,
) => deriveAttention(source, runs, seen, now);

describe('needs you (R4)', () => {
  it('is empty for a workspace where nothing needs the founder', () => {
    const result = attentionAt(
      state({ tasks: [task('task_1', 'todo'), task('task_2', 'done')] }),
      [run('run_1', 'completed'), run('run_2', 'cancelled'), run('run_3', 'running')],
      new Set(),
    );
    expect(result).toMatchObject({ total: 0, approvals: 0, failed: 0, blocked: 0, items: [] });
  });

  it('counts pending requests only, soonest expiry first', () => {
    const result = attentionAt(
      state({
        approvals: [
          approval('apr_late', 'pending', '2026-12-09T00:00:00.000Z'),
          approval('apr_done', 'approved', '2026-12-02T00:00:00.000Z'),
          approval('apr_soon', 'pending', '2026-12-03T00:00:00.000Z'),
          approval('apr_stale', 'stale', '2026-12-03T00:00:00.000Z'),
        ],
      }),
      [],
      new Set(),
    );
    expect(result.approvals).toBe(2);
    expect(result.items.map((item) => item.id)).toEqual(['apr_soon', 'apr_late']);
    expect(result.items[0]?.detail).toBe('Alex Morgan asks: Superseded.');
  });

  it('lists failed and timed-out runs until a later run continues them', () => {
    const failed = run('run_failed', 'failed');
    const timedOut = run('run_timeout', 'timed_out');
    const continued = run('run_old', 'failed');
    const continuation = run('run_new', 'running', { continuesRunId: 'run_old' });
    const runs = [failed, timedOut, continued, continuation];
    expect(isUnresolvedFailure(continued, state({}), runs)).toBe(false);
    const result = attentionAt(state({}), runs, new Set());
    expect(result.failed).toBe(2);
    expect(result.items.map((item) => item.id).sort()).toEqual(['run_failed', 'run_timeout']);
    const timedOutItem = result.items.find((item) => item.id === 'run_timeout');
    expect(timedOutItem?.title).toBe('Alex Morgan: run timed out');
  });

  it('a failed run marked as seen leaves the list; the run itself is untouched', () => {
    const failed = run('run_failed', 'failed');
    const snapshot = JSON.stringify(failed);
    const result = attentionAt(state({}), [failed], new Set(['run_failed']));
    expect(result.total).toBe(0);
    expect(JSON.stringify(failed)).toBe(snapshot);
  });

  it('lists blocked tasks with their reason, newest first', () => {
    const older = { ...task('task_old', 'blocked'), blockedReason: 'Waiting for logos' } as Task;
    const newer = task('task_new', 'blocked', '2026-12-02T09:00:00.000Z');
    const result = attentionAt(state({ tasks: [older, newer] }), [], new Set());
    expect(result.blocked).toBe(2);
    expect(result.items.map((item) => item.id)).toEqual(['task_new', 'task_old']);
    expect(result.items[1]?.detail).toBe('Sarah Chen · Waiting for logos');
    expect(result.items[0]?.detail).toBe('Sarah Chen · No reason given');
  });

  it('orders decisions before failures before blocked work, and totals them', () => {
    const result = attentionAt(
      state({
        approvals: [approval('apr_1', 'pending', '2026-12-09T00:00:00.000Z')],
        tasks: [task('task_1', 'blocked')],
      }),
      [run('run_1', 'failed')],
      new Set(),
    );
    expect(result.items.map((item) => item.kind)).toEqual(['approval', 'failed', 'blocked']);
    expect(result.total).toBe(3);
  });
  it('R7.1: a failure leaves the list once its task is done, its plan cancelled, or its work reassigned; seen does not resolve it', () => {
    const failed = run('run_f', 'failed', {
      link: { kind: 'assignment', planId: 'plan_1', assignmentId: 'a1' },
    });
    const withRecords = (taskStatus: Task['status'], planStatus = 'launched', owner = 'emp_alex') =>
      ({
        ...state({ tasks: [{ ...task('task_1', taskStatus), assigneeId: owner } as Task] }),
        plans: [
          {
            id: 'plan_1',
            status: planStatus,
            assignments: [{ id: 'a1', employeeId: owner, taskId: 'task_1', dependsOn: [] }],
          },
        ],
      }) as unknown as Source;
    const listed = (source: Source, seen: string[] = []) =>
      attentionAt(source, [failed], new Set(seen)).items.some((item) => item.id === 'run_f');
    expect(listed(withRecords('in_progress'))).toBe(true);
    expect(listed(withRecords('done'))).toBe(false);
    expect(listed(withRecords('cancelled'))).toBe(false);
    expect(listed(withRecords('in_progress', 'cancelled'))).toBe(false);
    expect(listed(withRecords('in_progress', 'closed'))).toBe(false);
    expect(listed(withRecords('todo', 'launched', 'emp_sarah'))).toBe(false);
    // Missing history keeps it listed.
    expect(listed(state({}))).toBe(true);
    // Seen hides it here (as before R7.1); it is still unresolved.
    expect(listed(withRecords('in_progress'), ['run_f'])).toBe(false);
    expect(isUnresolvedFailure(failed, withRecords('in_progress'), [failed])).toBe(true);
  });
});

describe('needs you: a request past its expiry is not waiting (R7.3)', () => {
  const EXPIRES = '2026-12-02T12:00:00.000Z';
  const listed = (status: ApprovalRequest['status'], now: string) =>
    attentionAt(state({ approvals: [approval('apr_1', status, EXPIRES)] }), [], new Set(), now)
      .approvals;

  it('1. pending, before its expiry: listed', () => {
    expect(listed('pending', '2026-12-02T11:59:59.999Z')).toBe(1);
  });

  it('2. pending, exactly at its expiry: not listed (the runtime refuses a decision from this instant)', () => {
    expect(listed('pending', EXPIRES)).toBe(0);
  });

  it('3. pending, just after its expiry: not listed', () => {
    expect(listed('pending', '2026-12-02T12:00:00.001Z')).toBe(0);
  });

  it('4. still recorded as pending long after expiry (sweep not run yet): not listed, and the record is untouched', () => {
    const record = approval('apr_1', 'pending', EXPIRES);
    const source = state({ approvals: [record] });
    const before = JSON.stringify(source);
    expect(attentionAt(source, [], new Set(), '2026-12-03T00:00:00.000Z').approvals).toBe(0);
    expect(JSON.stringify(source)).toBe(before);
    expect(record.status).toBe('pending');
  });

  it.each(['expired', 'approved', 'rejected', 'cancelled', 'stale'] as const)(
    '5–9. a request recorded as %s is never listed, before or after its expiry',
    (status) => {
      expect(listed(status, '2026-12-02T11:00:00.000Z')).toBe(0);
      expect(listed(status, '2026-12-03T00:00:00.000Z')).toBe(0);
    },
  );

  it('uses the same boundary as the runtime: isExpired(expiresAt, now) is now >= expiresAt', () => {
    expect(isExpired(EXPIRES, '2026-12-02T11:59:59.999Z')).toBe(false);
    expect(isExpired(EXPIRES, EXPIRES)).toBe(true);
  });
});
