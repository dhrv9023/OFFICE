import type { DepartmentId, EmployeeId } from '@/domain/ids';
import {
  deriveWorkforceActivity,
  type ActivityState,
  type EmployeeActivity,
} from '@/domain/rules/employeeActivity';
import { deriveEmployeePresence } from '@/domain/rules/meetings';
import type { Facing, Meeting, OfficeLayout, Run, TileCoord, WorkspaceState } from '@/domain/types';

/** One employee as the office shows them. */
export interface OfficeEmployee {
  readonly id: EmployeeId;
  /** Display name (renamable). Shown on the name tag. */
  readonly name: string;
  /** Stable appearance key: the character's look never follows the name. */
  readonly avatarId: string;
  readonly role: string;
  readonly departmentId: DepartmentId;
  /** Department colour, e.g. "#e879f9" (shirt colour). */
  readonly color: string;
  /**
   * R7.2: what the office shows about their work, from the R7.1 activity rule
   * (deriveWorkforceActivity) and nothing else. The scene never works it out.
   */
  readonly activity: OfficeActivity;
  /**
   * Where they are: at their desk, or in a meeting the founder has started.
   * Derived from meetings only (never from the clock); the game just shows it.
   */
  readonly presence: 'at_desk' | 'in_meeting';
  /** Where they sit and which way they face (their desk, or a meeting-room chair). */
  readonly seat: TileCoord;
  readonly facing: Facing;
  readonly deskId: string;
}

/**
 * The office's marker for an employee: the R7.1 primary state, except that
 * "available" with a run that exists but is paused (its request decided, not yet
 * resumed: the activity rule's `run_waiting`) is shown as assigned work, so a
 * continuing run never looks like an idle employee. null: no marker.
 */
export type OfficeIndicator = Exclude<ActivityState, 'available'> | null;

export interface OfficeActivity {
  readonly indicator: OfficeIndicator;
  /**
   * An AI run of theirs is preparing or running (R7.1 `execution.kind ===
   * 'executing'`). The ONLY thing that may start the typing animation.
   */
  readonly executing: boolean;
}

/** The office marker for one employee's activity (pure; see OfficeIndicator). */
export function officeActivity(activity: EmployeeActivity | undefined): OfficeActivity {
  if (!activity) return { indicator: null, executing: false };
  const executing = activity.execution.kind === 'executing';
  if (activity.primary !== 'available') return { indicator: activity.primary, executing };
  // A run exists but is paused, with nothing above it: work underway, not idle.
  return { indicator: activity.execution.kind === 'none' ? null : 'assigned', executing };
}

/**
 * Everything the office scene needs from application state — and nothing it
 * could write back. Built by a pure function, pushed to the scene whenever the
 * workspace changes; the scene diffs it against its sprites.
 */
export interface OfficeViewModel {
  readonly employees: readonly OfficeEmployee[];
  readonly selectedEmployeeId: EmployeeId | null;
  /**
   * R7.4: until when this view is right if no record changes (epoch ms; null: for
   * good). The scene reports once when the moment has passed (`view.expired`) and
   * is given a new view; it does not know, or need to know, what expires.
   */
  readonly validUntil: number | null;
}

/**
 * Meeting-room seats for everyone in a running meeting: the room's chairs in a
 * fixed order, handed out in invitation order. People beyond the chairs stay at
 * their desks (still shown as in a meeting).
 */
export function meetingSeats(
  meetings: readonly Meeting[],
  layout: OfficeLayout,
): ReadonlyMap<EmployeeId, { seat: TileCoord; facing: Facing }> {
  const seats = new Map<EmployeeId, { seat: TileCoord; facing: Facing }>();
  for (const meeting of meetings) {
    if (meeting.status !== 'in_progress') continue;
    const chairs = layout.furniture
      .filter((item) => item.roomId === meeting.roomId && item.kind === 'chair')
      .sort((a, b) => a.id.localeCompare(b.id));
    meeting.participantIds.forEach((employeeId, index) => {
      const chair = chairs[index];
      if (chair) seats.set(employeeId, { seat: chair.tile, facing: chair.facing });
    });
  }
  return seats;
}

/** The workspace collections the office reads (R1: callers can subscribe to just these). */
export type OfficeSource = Pick<
  WorkspaceState,
  | 'employees'
  | 'departments'
  | 'tasks'
  | 'meetings'
  | 'accessProfiles'
  | 'plans'
  | 'approvals'
  | 'executions'
>;

/** What the activity rule needs besides the records (R7.1 inputs). */
export interface OfficeActivityInputs {
  /** Failed runs acknowledged in this browser (preference). */
  readonly seenFailedRuns: ReadonlySet<string>;
  /** Now (ISO), for approval expiry only. */
  readonly now: string;
}

/** Derives the activity (R7.1) and builds the office view from it, in one call. */
export function buildOfficeViewModel(
  state: OfficeSource,
  layout: OfficeLayout,
  selectedEmployeeId: EmployeeId | null,
  runs: readonly Run[] = [],
  inputs: OfficeActivityInputs = { seenFailedRuns: new Set(), now: new Date(0).toISOString() },
): OfficeViewModel {
  return officeViewOf(
    state,
    layout,
    selectedEmployeeId,
    deriveWorkforceActivity({
      state,
      runs,
      seenFailedRuns: inputs.seenFailedRuns,
      now: inputs.now,
    }),
  );
}

/**
 * The office view for an activity result the caller already has. R7.4: the office
 * page passes the shared R7.3 result, so the office and every list show one
 * derivation and cannot drift apart when time alone changes it.
 */
export function officeViewOf(
  state: Pick<WorkspaceState, 'employees' | 'departments' | 'meetings'>,
  layout: OfficeLayout,
  selectedEmployeeId: EmployeeId | null,
  activity: ReadonlyMap<EmployeeId, EmployeeActivity>,
  /** When a waiting request next expires (ISO); null: never. */
  validUntil: string | null = null,
): OfficeViewModel {
  const meetings = Object.values(state.meetings);
  const inMeeting = meetingSeats(meetings, layout);
  const employees: OfficeEmployee[] = [];
  for (const employee of Object.values(state.employees)) {
    const desk = layout.desks.find((candidate) => candidate.id === employee.deskId);
    if (!desk) continue;
    const presence = deriveEmployeePresence(employee.id, meetings);
    const chair = inMeeting.get(employee.id);
    employees.push({
      id: employee.id,
      name: employee.name,
      avatarId: employee.avatarId,
      role: employee.role,
      departmentId: employee.departmentId,
      color: state.departments[employee.departmentId]?.color ?? '#9ca5b8',
      activity: officeActivity(activity.get(employee.id)),
      presence: presence.kind,
      seat: chair?.seat ?? desk.seat,
      facing: chair?.facing ?? desk.facing,
      deskId: desk.id,
    });
  }
  return {
    employees,
    selectedEmployeeId,
    validUntil: validUntil === null ? null : Date.parse(validUntil),
  };
}

/** Whether two view models would render the same office (cheap shallow comparison). */
export function sameOfficeViewModel(a: OfficeViewModel, b: OfficeViewModel): boolean {
  if (
    a.selectedEmployeeId !== b.selectedEmployeeId ||
    a.validUntil !== b.validUntil ||
    a.employees.length !== b.employees.length
  ) {
    return false;
  }
  return a.employees.every((employee, index) => {
    const other = b.employees[index];
    if (!other) return false;
    return (
      employee.id === other.id &&
      employee.activity.indicator === other.activity.indicator &&
      employee.activity.executing === other.activity.executing &&
      employee.presence === other.presence &&
      employee.seat.col === other.seat.col &&
      employee.seat.row === other.seat.row &&
      employee.facing === other.facing &&
      employee.name === other.name &&
      employee.avatarId === other.avatarId &&
      employee.color === other.color &&
      employee.deskId === other.deskId
    );
  });
}
