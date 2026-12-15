import { beforeEach, describe, expect, it } from 'vitest';
import { officeActivity } from '@/bridge/officeViewModel';
import type { AccessProfile, ApprovalRequest, Execution, Meeting, Run, Task } from '@/domain/types';
import { employeeNow } from '@/features/employees/employeeState';
import {
  ACTIVITY_STATUS,
  activityCounts,
  nextApprovalExpiry,
  resetWorkforceActivityCache,
  selectWorkforceActivity,
  shownActivity,
  type ActivityRecords,
} from './workforceActivity';

/*
 * R7.3: the one source every React surface reads. Minimal records (only what the
 * R7.1 rule reads); the rule itself is tested in the domain.
 */

const NOW = '2026-12-10T12:00:00.000Z';
const LATER = '2026-12-10T13:00:00.000Z';
const ALEX = 'emp_alex';
const run = (id: string, status: Run['status'], extra = {}) =>
  ({
    id,
    employeeId: ALEX,
    status,
    continuesRunId: null,
    link: null,
    instruction: 'Plan.',
    steps: [],
    transcript: [],
    plan: null,
    pendingExecutionIds: [],
    error: null,
    ...extra,
  }) as unknown as Run;
const task = (id: string, status: Task['status']) =>
  ({ id, status, assigneeId: ALEX, title: `Task ${id}`, blockedReason: null }) as unknown as Task;

const records = (
  parts: {
    tasks?: Task[];
    approvals?: ApprovalRequest[];
    executions?: Execution[];
    meetings?: Meeting[];
    access?: AccessProfile['status'];
  } = {},
): ActivityRecords =>
  ({
    employees: { [ALEX]: { id: ALEX } },
    tasks: Object.fromEntries((parts.tasks ?? []).map((item) => [item.id, item])),
    approvals: parts.approvals ?? [],
    executions: parts.executions ?? [],
    plans: [],
    meetings: Object.fromEntries((parts.meetings ?? []).map((item) => [item.id, item])),
    accessProfiles: parts.access ? { [ALEX]: { status: parts.access } } : {},
  }) as unknown as ActivityRecords;
const pending = (expiresAt = LATER) => ({
  executions: [{ id: 'exe_1', requestId: 'x:createTask' } as unknown as Execution],
  approvals: [
    {
      id: 'apr_1',
      status: 'pending',
      executionId: 'exe_1',
      requesterId: ALEX,
      expiresAt,
      summary: 'Create task "Checklist"',
    } as unknown as ApprovalRequest,
  ],
});
const alexOf = (state: ActivityRecords, runs: Run[] = [], seen: string[] = [], now = NOW) =>
  selectWorkforceActivity(state, runs, seen, now).get(ALEX);

beforeEach(() => {
  resetWorkforceActivityCache();
});

describe('shared workforce activity (R7.3)', () => {
  it('is derived once and shared while the records are the same objects', () => {
    const state = records({ tasks: [task('t1', 'in_progress')] });
    const runs: Run[] = [];
    const seen: string[] = [];
    const first = selectWorkforceActivity(state, runs, seen, NOW);
    expect(selectWorkforceActivity(state, runs, seen, NOW)).toBe(first);
    expect(selectWorkforceActivity({ ...state }, runs, seen, NOW)).toBe(first); // same collections
  });

  it('is derived again when a record collection, the runs or the seen list change', () => {
    const state = records();
    const runs: Run[] = [];
    const seen: string[] = [];
    const first = selectWorkforceActivity(state, runs, seen, NOW);
    expect(selectWorkforceActivity(records(), runs, seen, NOW)).not.toBe(first);
    const second = selectWorkforceActivity(state, runs, seen, NOW);
    expect(selectWorkforceActivity(state, [run('r', 'running')], seen, NOW)).not.toBe(second);
    const third = selectWorkforceActivity(state, runs, seen, NOW);
    expect(selectWorkforceActivity(state, runs, ['r'], NOW)).not.toBe(third);
  });

  it('is derived again once a waiting request reaches its expiry, with no timer', () => {
    const state = records(pending(LATER));
    const runs: Run[] = [];
    const seen: string[] = [];
    const before = selectWorkforceActivity(state, runs, seen, NOW);
    expect(before.get(ALEX as never)?.primary).toBe('waiting_for_approval');
    // Same records and inputs, still before the expiry: the shared result is reused.
    expect(selectWorkforceActivity(state, runs, seen, '2026-12-10T12:59:59.999Z')).toBe(before);
    // Same records and inputs, a render at the expiry: derived again, no longer waiting.
    const after = selectWorkforceActivity(state, runs, seen, LATER);
    expect(after).not.toBe(before);
    expect(after.get(ALEX as never)?.primary).toBe('available');
  });

  it('names the next expiry among requests still waiting, and none once it has passed (R7.4)', () => {
    const { approvals } = pending(LATER);
    const at = (ms: number) => new Date(Date.parse(LATER) + ms).toISOString();
    expect(nextApprovalExpiry(approvals, at(-1))).toBe(LATER);
    expect(nextApprovalExpiry(approvals, at(0))).toBeNull();
    expect(nextApprovalExpiry(approvals, at(1))).toBeNull();
    expect(nextApprovalExpiry([], NOW)).toBeNull();
    const sooner = { ...approvals[0], id: 'apr_2', expiresAt: at(-60_000) } as ApprovalRequest;
    expect(nextApprovalExpiry([...approvals, sooner], NOW)).toBe(sooner.expiresAt);
    const decided = { ...sooner, status: 'rejected' } as ApprovalRequest;
    expect(nextApprovalExpiry([...approvals, decided], NOW)).toBe(LATER);
  });

  it('has words for every state, and "Working" only for a running AI run', () => {
    expect(Object.keys(ACTIVITY_STATUS).sort()).toEqual(
      [
        'assigned',
        'available',
        'blocked',
        'failed',
        'in_meeting',
        'running',
        'suspended',
        'waiting_for_approval',
      ].sort(),
    );
    expect(Object.entries(ACTIVITY_STATUS).filter(([, v]) => v.label === 'Working')).toEqual([
      ['running', { label: 'Working', tone: 'accent' }],
    ]);
  });

  it.each([
    ['in_progress', 'Assigned'],
    ['in_review', 'Assigned'],
    ['blocked', 'Blocked'],
    ['todo', 'Available'],
  ] as const)('a task %s with no run reads "%s" and is not working', (status, label) => {
    const shown = shownActivity(alexOf(records({ tasks: [task('t1', status)] })));
    expect(shown.label).toBe(label);
    expect(shown.working).toBe(false);
  });

  it('counts working by real execution, and each shown state once', () => {
    const state = {
      ...records(),
      employees: { a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' } },
      tasks: {
        t1: { id: 't1', status: 'in_progress', assigneeId: 'b' },
      },
    } as unknown as ActivityRecords;
    const activity = selectWorkforceActivity(
      state,
      [
        {
          id: 'r1',
          employeeId: 'a',
          status: 'running',
          continuesRunId: null,
          link: null,
        } as unknown as Run,
      ],
      [],
      NOW,
    );
    const counts = activityCounts(activity);
    expect(counts.working).toBe(1);
    expect(counts.byState).toMatchObject({ running: 1, assigned: 1, available: 1, failed: 0 });
  });
});

/*
 * Cross-surface consistency: for each state, the office marker (R7.2), the list
 * label (People, inspector, Dashboard, New work, project pages) and the card and
 * profile line come from the same activity and cannot disagree.
 */
describe('every surface shows the same state (R7.3)', () => {
  const cases: [string, () => { state: ActivityRecords; runs: Run[]; seen?: string[] }][] = [
    ['failed', () => ({ state: records(), runs: [run('r1', 'failed')] })],
    ['waiting_for_approval', () => ({ state: records(pending()), runs: [] })],
    ['blocked', () => ({ state: records({ tasks: [task('t1', 'blocked')] }), runs: [] })],
    ['running', () => ({ state: records(), runs: [run('r1', 'running')] })],
    ['suspended', () => ({ state: records({ access: 'suspended' }), runs: [] })],
    [
      'in_meeting',
      () => ({
        state: records({
          meetings: [
            {
              id: 'm1',
              status: 'in_progress',
              participantIds: [ALEX],
              title: 'Sync',
            } as unknown as Meeting,
          ],
        }),
        runs: [],
      }),
    ],
    ['assigned', () => ({ state: records({ tasks: [task('t1', 'in_progress')] }), runs: [] })],
    ['assigned', () => ({ state: records(), runs: [run('r1', 'waiting_for_approval')] })], // paused run
    ['available', () => ({ state: records(), runs: [] })],
    ['available', () => ({ state: records(), runs: [run('r1', 'failed')], seen: ['r1'] })],
  ];
  it.each(cases)('%s: office, lists and card agree', (expected, make) => {
    const { state, runs, seen = [] } = make();
    const activity = alexOf(state, runs, seen);
    const office = officeActivity(activity);
    const list = shownActivity(activity);
    const card = employeeNow(activity, state, runs);
    expect(list.state).toBe(expected);
    expect(office.indicator ?? 'available').toBe(expected);
    expect(card.kind).toBe(expected === 'available' ? 'idle' : expected);
    // "Working" (text) and typing (office) both mean a real run, and agree.
    expect(list.working).toBe(office.executing);
    expect(card.working).toBe(office.executing);
  });
});
