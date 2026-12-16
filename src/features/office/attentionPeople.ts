import type { EmployeeId } from '@/domain/ids';
import {
  ACTIVITY_PRECEDENCE,
  type ActivityState,
  type EmployeeActivity,
} from '@/domain/rules/employeeActivity';
import type { WorkspaceState } from '@/domain/types';
import { shownActivity } from '@/features/common/workforceActivity';

/** R7.4: the shown states that ask something of the founder, and only those. */
export type AttentionState = Extract<ActivityState, 'failed' | 'waiting_for_approval' | 'blocked'>;

const NEEDS_FOUNDER: ReadonlySet<ActivityState> = new Set<AttentionState>([
  'failed',
  'waiting_for_approval',
  'blocked',
]);
const needsFounder = (state: ActivityState): state is AttentionState => NEEDS_FOUNDER.has(state);

export interface PersonNeedingFounder {
  readonly id: EmployeeId;
  readonly name: string;
  readonly role: string;
  /** What a button shows: the first name, or the whole name when two people share it. */
  readonly label: string;
  readonly state: AttentionState;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Who needs the founder, most pressing first (the R7.1 order), then by name. The state
 * is the one every list and the office marker show (shownActivity); nothing is worked
 * out from tasks, runs or approvals here.
 */
export function peopleNeedingFounder(
  employees: WorkspaceState['employees'],
  activity: ReadonlyMap<EmployeeId, EmployeeActivity>,
): readonly PersonNeedingFounder[] {
  const people = Object.values(employees).flatMap((employee): PersonNeedingFounder[] => {
    const { state } = shownActivity(activity.get(employee.id));
    if (!needsFounder(state)) return [];
    const label = employee.name.trim().split(/\s+/)[0] ?? employee.name;
    return [{ id: employee.id, name: employee.name, role: employee.role, label, state }];
  });
  const shared = (person: PersonNeedingFounder) =>
    people.some((other) => other.id !== person.id && other.label === person.label);
  return people
    .map((person) => (shared(person) ? { ...person, label: person.name } : person))
    .sort(
      (a, b) =>
        ACTIVITY_PRECEDENCE.indexOf(a.state) - ACTIVITY_PRECEDENCE.indexOf(b.state) ||
        compare(a.name, b.name) ||
        compare(a.id, b.id),
    );
}
