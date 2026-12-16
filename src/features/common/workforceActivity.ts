import type { EmployeeId } from '@/domain/ids';
import type { Tone } from '@/components/Badge';
import { officeActivity } from '@/bridge/officeViewModel';
import {
  deriveWorkforceActivity,
  type ActivitySources,
  type ActivityState,
  type EmployeeActivity,
} from '@/domain/rules/employeeActivity';
import { awaitsDecision, isExpired } from '@/domain/rules/runs';
import type { ApprovalRequest, Run } from '@/domain/types';

/*
 * R7.3: every React surface reads employee activity from here, so People, the
 * office inspector, cards, profiles, the Dashboard, New work and project pages
 * say exactly what the office shows. The rule is the R7.1 domain rule
 * (deriveWorkforceActivity); nothing here interprets records.
 */

/** The records the rule reads (the same slices the office uses). */
export type ActivityRecords = ActivitySources['state'];

interface Cache {
  readonly records: readonly unknown[];
  readonly runs: readonly Run[];
  readonly seen: readonly string[];
  /** The earliest expiry among requests still waiting: past it, the result is out of date. */
  readonly validUntil: string | null;
  readonly value: ReadonlyMap<EmployeeId, EmployeeActivity>;
}
let cache: Cache | null = null;

const recordsOf = (state: ActivityRecords): readonly unknown[] => [
  state.employees,
  state.tasks,
  state.approvals,
  state.executions,
  state.plans,
  state.meetings,
  state.accessProfiles,
];

/**
 * The earliest expiry among requests still waiting at `now` (null: none). Until
 * then time alone changes nobody's activity.
 */
export function nextApprovalExpiry(
  approvals: readonly ApprovalRequest[],
  now: string,
): string | null {
  let next: string | null = null;
  for (const approval of approvals) {
    if (!awaitsDecision(approval, now)) continue;
    if (next === null || approval.expiresAt < next) next = approval.expiresAt;
  }
  return next;
}

/**
 * Everyone's activity, derived once and shared by every caller while the
 * records are the same objects (store updates replace changed collections) and
 * no waiting request has reached its expiry. `now` is read by the caller at
 * render time; no timer is involved.
 */
export function selectWorkforceActivity(
  state: ActivityRecords,
  runs: readonly Run[],
  seen: readonly string[],
  now: string,
): ReadonlyMap<EmployeeId, EmployeeActivity> {
  const records = recordsOf(state);
  if (
    cache?.runs === runs &&
    cache.seen === seen &&
    cache.records.every((item, index) => item === records[index]) &&
    (cache.validUntil === null || !isExpired(cache.validUntil, now))
  ) {
    return cache.value;
  }
  const value = deriveWorkforceActivity({ state, runs, seenFailedRuns: new Set(seen), now });
  cache = { records, runs, seen, validUntil: nextApprovalExpiry(state.approvals, now), value };
  return value;
}

/** For tests: forget the shared result. */
export function resetWorkforceActivityCache(): void {
  cache = null;
}

/* ───────────────────────── Words ───────────────────────── */

/**
 * The words for each state the office can show (one table for every list).
 * "Working" means an AI run is executing, and nothing else.
 */
export const ACTIVITY_STATUS: Readonly<Record<ActivityState, { label: string; tone: Tone }>> = {
  failed: { label: 'Run failed', tone: 'danger' },
  waiting_for_approval: { label: 'Needs your approval', tone: 'warning' },
  blocked: { label: 'Blocked', tone: 'warning' },
  running: { label: 'Working', tone: 'accent' },
  suspended: { label: 'Suspended', tone: 'neutral' },
  in_meeting: { label: 'In a meeting', tone: 'secondary' },
  assigned: { label: 'Assigned', tone: 'info' },
  available: { label: 'Available', tone: 'neutral' },
};

export interface ShownActivity {
  /** The state shown: the office's marker (R7.2), or available. */
  readonly state: ActivityState;
  readonly label: string;
  readonly tone: Tone;
  /** An AI run of theirs is executing right now (pulses where a dot is shown). */
  readonly working: boolean;
}

/**
 * What a list shows for one employee: the same state as their office marker
 * (officeActivity, R7.2, including "a paused run shows as assigned").
 */
export function shownActivity(activity: EmployeeActivity | undefined): ShownActivity {
  const { indicator, executing } = officeActivity(activity);
  const state = indicator ?? 'available';
  return { state, ...ACTIVITY_STATUS[state], working: executing };
}

/** How many people are in each shown state, and how many have an AI run executing. */
export function activityCounts(
  activity: ReadonlyMap<EmployeeId, EmployeeActivity>,
  employeeIds: Iterable<EmployeeId> = activity.keys(),
): { readonly working: number; readonly byState: Readonly<Record<ActivityState, number>> } {
  const byState = Object.fromEntries(Object.keys(ACTIVITY_STATUS).map((key) => [key, 0])) as Record<
    ActivityState,
    number
  >;
  let working = 0;
  for (const id of employeeIds) {
    const shown = shownActivity(activity.get(id));
    byState[shown.state] += 1;
    if (shown.working) working += 1;
  }
  return { working, byState };
}
