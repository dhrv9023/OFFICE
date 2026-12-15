import { beforeEach, describe, expect, it } from 'vitest';
import type { Run, WorkspaceState } from '@/domain/types';
import {
  resetWorkforceActivityCache,
  selectWorkforceActivity,
  type ActivityRecords,
} from '@/features/common/workforceActivity';
import { peopleNeedingFounder } from './attentionPeople';

/* R7.4: who may get a button, through the real shared derivation (R7.1, R7.3). */

const NOW = '2026-12-10T12:00:00.000Z';
const ID = 'emp_alex';
const run = (status: Run['status'], id = 'r1', employeeId = ID) => ({
  id,
  employeeId,
  status,
  continuesRunId: null,
  link: null,
});
const task = (status: string) => ({ t1: { id: 't1', status, assigneeId: ID, title: 'T' } });
const meeting = { m1: { id: 'm1', status: 'in_progress', participantIds: [ID], title: 'Sync' } };
const request = (expiresAt: string, status = 'pending') => ({
  executions: [{ id: 'exe_1', requestId: 'x:createTask' }],
  approvals: [{ id: 'apr_1', status, executionId: 'exe_1', requesterId: ID, expiresAt }],
});
const suspended = { [ID]: { status: 'suspended' } };

const need = (records: object = {}, runs: object[] = [], seen: string[] = [], names?: object) => {
  const employees = names ?? { [ID]: { id: ID, name: 'Alex Morgan', role: 'PM' } };
  const state = {
    employees,
    tasks: {},
    approvals: [],
    executions: [],
    plans: [],
    meetings: {},
    accessProfiles: {},
    ...records,
  } as unknown as ActivityRecords;
  return peopleNeedingFounder(
    employees as WorkspaceState['employees'],
    selectWorkforceActivity(state, runs as Run[], seen, NOW),
  );
};

beforeEach(() => {
  resetWorkforceActivityCache();
});

describe('who needs the founder (R7.4)', () => {
  it.each<[string, string | null, object, object[], string[]?]>([
    ['available', null, {}, []],
    ['assigned work', null, { tasks: task('in_progress') }, []],
    ['a running AI run', null, {}, [run('running')]],
    ['suspended', null, { accessProfiles: suspended }, []],
    ['in a meeting', null, { meetings: meeting }, []],
    ['a failed run', 'failed', {}, [run('failed')]],
    ['a failed run already marked seen', null, {}, [run('failed')], ['r1']],
    ['a waiting request', 'waiting_for_approval', request('2026-12-10T13:00:00.000Z'), []],
    ['a request expiring now', null, request(NOW), []],
    ['a decided request', null, request('2026-12-10T13:00:00.000Z', 'approved'), []],
    ['a blocked task', 'blocked', { tasks: task('blocked') }, []],
    ['failed while another run works', 'failed', {}, [run('failed'), run('running', 'r2')]],
    ['blocked in a meeting', 'blocked', { tasks: task('blocked'), meetings: meeting }, []],
    ['blocked and working', 'blocked', { tasks: task('blocked') }, [run('running')]],
  ])('%s → %s', (_, expected, records, runs, seen = []) => {
    expect(need(records, runs, seen)[0]?.state ?? null).toBe(expected);
  });

  it('most pressing first, then by name; the same however the records are ordered', () => {
    const person = (id: string, name: string) => ({ [id]: { id, name, role: 'R' } });
    const people = {
      ...person('e3', 'Zoe A'),
      ...person('e1', 'Bob B'),
      ...person('e2', 'Amy C'),
    };
    const records = {
      tasks: {
        t1: { id: 't1', status: 'blocked', assigneeId: 'e2', title: 'T' },
        t2: { id: 't2', status: 'blocked', assigneeId: 'e1', title: 'T' },
      },
    };
    const runs = [run('failed', 'r1', 'e3')];
    const order = need(records, runs, [], people).map((p) => p.label);
    expect(order).toEqual(['Zoe', 'Amy', 'Bob']);
    const reversed = Object.fromEntries(Object.entries(people).reverse());
    expect(need(records, runs, [], reversed).map((p) => p.label)).toEqual(order);
  });

  it('shows the whole name when two of them share a first name', () => {
    const people = {
      e1: { id: 'e1', name: 'Sam Lee', role: 'R' },
      e2: { id: 'e2', name: 'Sam Fox', role: 'R' },
      e3: { id: 'e3', name: 'Kim Ray', role: 'R' },
    };
    const runs = ['e1', 'e2', 'e3'].map((id) => run('failed', `r-${id}`, id));
    expect(need({}, runs, [], people).map((p) => p.label)).toEqual(['Kim', 'Sam Fox', 'Sam Lee']);
  });
});
