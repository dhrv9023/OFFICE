import type { ApprovalId, EmployeeId, ExecutionId, MeetingId, PlanId, RunId, TaskId } from '../ids';
import type { Run } from '../types/run';
import type { WorkspaceState } from '../types/workspace';
import { assignmentStatus } from './coordination';
import {
  failureResolution,
  failureWork,
  isFailedRun,
  type FailureResolution,
} from './failureResolution';
import { isExpired } from './runs';

/*
 * R7.1: what an employee is doing, from authoritative records only — one rule
 * for every surface (the office, People, cards, profiles, Needs you), so they
 * cannot disagree. Pure: no clock, storage or store access; `now` and the
 * founder's per-browser "seen" acknowledgements are inputs.
 *
 * Sources and what each proves:
 *  - Runs (run store): a run `preparing` or `running` is the ONLY evidence of AI
 *    execution. A task `in_progress` or `in_review` proves nothing about it.
 *  - Approval records: a request is waiting while `pending` and not past its
 *    `expiresAt` (the same `isExpired` rule the commands use to refuse a late
 *    decision). The ~60 s runtime sweep later records it as `expired`; until
 *    then it is reported with `expired: true` and does not count as waiting.
 *  - Tasks: `blocked` (with its reason), and open work without a run (assigned).
 *  - Plans: an open assignment blocked by a failed or cancelled dependency
 *    (`blocked`), or waiting for an earlier one (`waiting_on_dependencies`, not
 *    blocked: nothing is wrong).
 *  - Access profile: `suspended` is an ACCESS state, not proof that execution
 *    stopped. Suspension cancels nothing: a run already in progress keeps its
 *    status until the runtime's next round refuses it (runtime.ts, "a suspended
 *    or revoked employee stops here") and records it as failed. So a suspended
 *    employee can still have `execution.kind === 'executing'`.
 *  - Meetings: in a meeting while one `in_progress` lists them.
 *  - Failures: failed or timed-out runs that no record resolves
 *    (failureResolution.ts); "seen" only decides whether one still asks for
 *    attention, it never resolves it.
 */

/** The one state an employee is shown in, highest first. */
export const ACTIVITY_PRECEDENCE = [
  'failed',
  'waiting_for_approval',
  'blocked',
  'running',
  'suspended',
  'in_meeting',
  'assigned',
  'available',
] as const;
export type ActivityState = (typeof ACTIVITY_PRECEDENCE)[number];

/** Everything that applies, with the records behind it (ids only where a record exists). */
export type ActivityReason =
  | {
      readonly kind: 'failed';
      readonly runId: RunId;
      /** Acknowledged in this browser (a preference; the failure is unchanged). */
      readonly seen: boolean;
      readonly planId: PlanId | null;
      readonly assignmentId: string | null;
      readonly taskId: TaskId | null;
      readonly meetingId: MeetingId | null;
    }
  | {
      readonly kind: 'waiting_for_approval';
      readonly approvalId: ApprovalId;
      readonly executionId: ExecutionId;
      /** The run that asked, when the execution record ties it to one of this employee's runs. */
      readonly runId: RunId | null;
      /** Still `pending` but past `expiresAt`: it can no longer be approved (awaiting the sweep). */
      readonly expired: boolean;
    }
  | { readonly kind: 'blocked'; readonly source: 'task'; readonly taskId: TaskId }
  | {
      readonly kind: 'blocked';
      readonly source: 'assignment';
      readonly planId: PlanId;
      readonly assignmentId: string;
      readonly taskId: TaskId | null;
    }
  | { readonly kind: 'running'; readonly runId: RunId; readonly status: 'preparing' | 'running' }
  | {
      /** A run `waiting_for_approval` with no pending, unexpired request of its own (about to resume or end). */
      readonly kind: 'run_waiting';
      readonly runId: RunId;
    }
  | { readonly kind: 'suspended' }
  | { readonly kind: 'in_meeting'; readonly meetingId: MeetingId }
  | {
      readonly kind: 'assigned';
      readonly taskId: TaskId;
      readonly taskStatus: 'in_progress' | 'in_review';
    }
  | {
      /** An assignment waiting for earlier work: not blocked, not started. */
      readonly kind: 'waiting_on_dependencies';
      readonly planId: PlanId;
      readonly assignmentId: string;
      readonly taskId: TaskId | null;
    }
  | { /** Open work not started (`todo`). */ readonly kind: 'queued'; readonly taskId: TaskId };

/**
 * What the AI runtime is actually doing for them. Only `executing` justifies a
 * "working" animation; `waiting_for_approval` means a run exists but is paused.
 */
export type ExecutionTruth =
  | { readonly kind: 'executing'; readonly runId: RunId; readonly status: 'preparing' | 'running' }
  | { readonly kind: 'waiting_for_approval'; readonly runId: RunId }
  | { readonly kind: 'none' };

/** One of their failed runs, resolved or not (resolved ones stay part of their history). */
export interface FailureStatus {
  readonly runId: RunId;
  readonly resolution: FailureResolution | null;
  readonly seen: boolean;
  /** Unresolved and unseen: it asks for the founder's attention. */
  readonly attention: boolean;
}

export interface EmployeeActivity {
  readonly employeeId: EmployeeId;
  readonly primary: ActivityState;
  /** Every applicable reason, in precedence order (then by record id). */
  readonly reasons: readonly ActivityReason[];
  readonly execution: ExecutionTruth;
  /** Their failed runs, newest first. */
  readonly failures: readonly FailureStatus[];
}

export interface ActivitySources {
  readonly state: Pick<
    WorkspaceState,
    'employees' | 'tasks' | 'approvals' | 'executions' | 'plans' | 'meetings' | 'accessProfiles'
  >;
  readonly runs: readonly Run[];
  /** Failed runs the founder acknowledged in this browser (preferences). */
  readonly seenFailedRuns: ReadonlySet<string>;
  /** The current time (ISO), for approval expiry only. */
  readonly now: string;
}

const REASON_ORDER: Readonly<Record<ActivityReason['kind'], number>> = {
  failed: 0,
  waiting_for_approval: 1,
  blocked: 2,
  running: 3,
  run_waiting: 3.5,
  suspended: 4,
  in_meeting: 5,
  assigned: 6,
  waiting_on_dependencies: 6.5,
  queued: 7,
};
/** The record that identifies a reason, for a stable order within one kind. */
function reasonKey(reason: ActivityReason): string {
  switch (reason.kind) {
    case 'failed':
    case 'running':
    case 'run_waiting':
      return reason.runId;
    case 'waiting_for_approval':
      return reason.approvalId;
    case 'blocked':
      return reason.source === 'task' ? reason.taskId : `${reason.planId}/${reason.assignmentId}`;
    case 'waiting_on_dependencies':
      return `${reason.planId}/${reason.assignmentId}`;
    case 'assigned':
    case 'queued':
      return reason.taskId;
    case 'in_meeting':
      return reason.meetingId;
    case 'suspended':
      return '';
  }
}

/**
 * Code-unit order: the same on every machine and locale (ids and ISO times sort
 * correctly this way), and much cheaper than localeCompare.
 */
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The run id an execution belongs to: runtime request ids are `${runId}:…` (runtime.ts). */
const runOfRequest = (requestId: string): string | null => {
  const at = requestId.indexOf(':');
  return at > 0 ? requestId.slice(0, at) : null;
};

function primaryOf(reasons: readonly ActivityReason[]): ActivityState {
  const has = (test: (reason: ActivityReason) => boolean) => reasons.some(test);
  if (has((r) => r.kind === 'failed' && !r.seen)) return 'failed';
  if (has((r) => r.kind === 'waiting_for_approval' && !r.expired)) return 'waiting_for_approval';
  if (has((r) => r.kind === 'blocked')) return 'blocked';
  if (has((r) => r.kind === 'running')) return 'running';
  if (has((r) => r.kind === 'suspended')) return 'suspended';
  if (has((r) => r.kind === 'in_meeting')) return 'in_meeting';
  if (has((r) => r.kind === 'assigned')) return 'assigned';
  return 'available';
}

/**
 * Everyone's activity, in one pass over the records (each run, task, approval,
 * plan and meeting is read once and grouped by employee).
 */
export function deriveWorkforceActivity(
  sources: ActivitySources,
): ReadonlyMap<EmployeeId, EmployeeActivity> {
  const { state, runs, seenFailedRuns, now } = sources;
  const reasons = new Map<EmployeeId, ActivityReason[]>();
  const failures = new Map<EmployeeId, FailureStatus[]>();
  const executing = new Map<EmployeeId, ExecutionTruth>();
  const add = (employeeId: EmployeeId, reason: ActivityReason) => {
    if (!state.employees[employeeId]) return; // a former employee's records are not attributed to anyone
    const list = reasons.get(employeeId);
    if (list) list.push(reason);
    else reasons.set(employeeId, [reason]);
  };

  // Runs: execution truth and failures. A run is only ever its own employee's.
  const runsById = new Map<string, Run>();
  // Built once from the runs given, never stored: they cannot drift from the records.
  //  - continuations: the only runs failureResolution can match (continuesRunId set);
  //  - runs by plan: the only runs assignmentStatus reads for that plan's assignments.
  const continuations: Run[] = [];
  const runsByPlan = new Map<string, Run[]>();
  for (const run of runs) {
    runsById.set(run.id, run);
    if (run.continuesRunId !== null) continuations.push(run);
    if (run.link?.kind === 'assignment') {
      const list = runsByPlan.get(run.link.planId);
      if (list) list.push(run);
      else runsByPlan.set(run.link.planId, [run]);
    }
  }
  const waitingRuns = new Map<RunId, Run>();
  for (const run of runs) {
    if (run.status === 'preparing' || run.status === 'running') {
      add(run.employeeId, { kind: 'running', runId: run.id, status: run.status });
      executing.set(run.employeeId, { kind: 'executing', runId: run.id, status: run.status });
    } else if (run.status === 'waiting_for_approval') {
      waitingRuns.set(run.id, run);
      if (executing.get(run.employeeId)?.kind !== 'executing') {
        executing.set(run.employeeId, { kind: 'waiting_for_approval', runId: run.id });
      }
    } else if (isFailedRun(run) && state.employees[run.employeeId]) {
      const resolution = failureResolution(run, state, continuations);
      const seen = seenFailedRuns.has(run.id);
      const list = failures.get(run.employeeId) ?? [];
      list.push({ runId: run.id, resolution, seen, attention: resolution === null && !seen });
      failures.set(run.employeeId, list);
      if (resolution === null) {
        add(run.employeeId, { kind: 'failed', runId: run.id, seen, ...failureWork(run, state) });
      }
    }
  }

  // Approval records are the authority on what is waiting for the founder.
  const executionsById = new Map(state.executions.map((execution) => [execution.id, execution]));
  const answered = new Set<RunId>();
  for (const approval of state.approvals) {
    if (approval.status !== 'pending') continue;
    const execution = executionsById.get(approval.executionId);
    const runId = execution ? runOfRequest(execution.requestId) : null;
    const run = runId ? runsById.get(runId) : undefined;
    // Only tie it to a run that exists and belongs to the same employee.
    const ownRun = run?.employeeId === approval.requesterId ? run.id : null;
    const expired = isExpired(approval.expiresAt, now);
    if (ownRun && !expired) answered.add(ownRun);
    add(approval.requesterId, {
      kind: 'waiting_for_approval',
      approvalId: approval.id,
      executionId: approval.executionId,
      runId: ownRun,
      expired,
    });
  }
  // A waiting run with no pending, unexpired request is not an approval (decision C).
  for (const run of waitingRuns.values()) {
    if (!answered.has(run.id)) add(run.employeeId, { kind: 'run_waiting', runId: run.id });
  }

  // Tasks: blocked, assigned (started, no run proves execution) and queued.
  for (const task of Object.values(state.tasks)) {
    if (task.assigneeId === null) continue;
    if (task.status === 'blocked')
      add(task.assigneeId, { kind: 'blocked', source: 'task', taskId: task.id });
    else if (task.status === 'in_progress' || task.status === 'in_review') {
      add(task.assigneeId, { kind: 'assigned', taskId: task.id, taskStatus: task.status });
    } else if (task.status === 'todo') add(task.assigneeId, { kind: 'queued', taskId: task.id });
  }

  // Launched plans: assignments blocked by earlier work, or waiting for it.
  for (const plan of state.plans) {
    if (plan.status !== 'launched') continue;
    for (const assignment of plan.assignments) {
      const status = assignmentStatus(plan, assignment, state, runsByPlan.get(plan.id) ?? []);
      if (status === 'blocked') {
        add(assignment.employeeId, {
          kind: 'blocked',
          source: 'assignment',
          planId: plan.id,
          assignmentId: assignment.id,
          taskId: assignment.taskId,
        });
      } else if (status === 'waiting_on_dependencies') {
        add(assignment.employeeId, {
          kind: 'waiting_on_dependencies',
          planId: plan.id,
          assignmentId: assignment.id,
          taskId: assignment.taskId,
        });
      }
    }
  }

  for (const meeting of Object.values(state.meetings)) {
    if (meeting.status !== 'in_progress') continue;
    for (const employeeId of meeting.participantIds)
      add(employeeId, { kind: 'in_meeting', meetingId: meeting.id });
  }

  const result = new Map<EmployeeId, EmployeeActivity>();
  for (const employee of Object.values(state.employees)) {
    const list = reasons.get(employee.id) ?? [];
    if (state.accessProfiles[employee.id]?.status === 'suspended') list.push({ kind: 'suspended' });
    list.sort(
      (a, b) => REASON_ORDER[a.kind] - REASON_ORDER[b.kind] || compare(reasonKey(a), reasonKey(b)),
    );
    const ownFailures = (failures.get(employee.id) ?? []).sort((a, b) => {
      const x = runsById.get(a.runId);
      const y = runsById.get(b.runId);
      const at = (run: Run | undefined) => run?.endedAt ?? run?.updatedAt ?? '';
      return compare(at(y), at(x)) || compare(b.runId, a.runId);
    });
    result.set(employee.id, {
      employeeId: employee.id,
      primary: primaryOf(list),
      reasons: list,
      execution: executing.get(employee.id) ?? { kind: 'none' },
      failures: ownFailures,
    });
  }
  return result;
}

/** One employee's activity (the same rule; use deriveWorkforceActivity for many). */
export function employeeActivity(
  employeeId: EmployeeId,
  sources: ActivitySources,
): EmployeeActivity | null {
  return deriveWorkforceActivity(sources).get(employeeId) ?? null;
}
