import type { EmployeeId, MeetingId, PlanId, RunId, TaskId } from '../ids';
import type { Run } from '../types/run';
import type { WorkspaceState } from '../types/workspace';

/*
 * R7.1: when a failed run stops needing the founder (founder decision B).
 *
 * A run that ended `failed` or `timed_out` (an interrupted run ends `failed`,
 * code `interrupted`) is a failure. It stays "unresolved" until a record shows
 * its work no longer needs attention:
 *  - a later run continues it (`continuesRunId`), for any run;
 *  - for an assignment run: its plan was cancelled or closed, the assignment or
 *    its task now belongs to someone else, or its task is done or cancelled;
 *  - for a meeting-preparation run: the meeting was completed or cancelled.
 *
 * Resolution is derived, never stored: no run, task or plan is changed, and the
 * failed run with its error, steps, deliverable and links stays as it was.
 * "Seen" (a per-browser acknowledgement) is NOT resolution and is not an input
 * here. Missing or inconsistent links (a deleted task, a plan or assignment that
 * cannot be found) never resolve a failure: when in doubt it stays unresolved.
 */

export type FailureResolution =
  | { readonly kind: 'continued'; readonly runId: RunId }
  | { readonly kind: 'plan_cancelled'; readonly planId: PlanId }
  | { readonly kind: 'plan_closed'; readonly planId: PlanId }
  | {
      readonly kind: 'reassigned';
      readonly employeeId: EmployeeId;
      readonly taskId: TaskId | null;
      readonly planId: PlanId | null;
    }
  | { readonly kind: 'task_completed'; readonly taskId: TaskId }
  | { readonly kind: 'task_cancelled'; readonly taskId: TaskId }
  | { readonly kind: 'meeting_ended'; readonly meetingId: MeetingId };

/** The work a run was for, as far as its records say (null: none recorded). */
export interface FailureWork {
  readonly planId: PlanId | null;
  readonly assignmentId: string | null;
  readonly taskId: TaskId | null;
  readonly meetingId: MeetingId | null;
}

export type ResolutionSource = Pick<WorkspaceState, 'tasks' | 'plans' | 'meetings'>;

/** Ended without completing its work: failed (incl. interrupted) or timed out. */
export function isFailedRun(run: Pick<Run, 'status'>): boolean {
  return run.status === 'failed' || run.status === 'timed_out';
}

/** The plan, assignment, task or meeting the run was linked to (only what exists in the records). */
export function failureWork(run: Pick<Run, 'link'>, state: ResolutionSource): FailureWork {
  const link = run.link;
  if (link?.kind === 'assignment') {
    const plan = state.plans.find((item) => item.id === link.planId);
    const assignment = plan?.assignments.find((item) => item.id === link.assignmentId);
    return {
      planId: link.planId,
      assignmentId: link.assignmentId,
      taskId: assignment?.taskId ?? null,
      meetingId: null,
    };
  }
  if (link?.kind === 'meeting_preparation') {
    return { planId: null, assignmentId: null, taskId: null, meetingId: link.meetingId };
  }
  return { planId: null, assignmentId: null, taskId: null, meetingId: null };
}

/**
 * Why a failed run no longer needs the founder, or null while it still does
 * (and for any run that is not a failure).
 */
export function failureResolution(
  run: Pick<Run, 'id' | 'status' | 'employeeId' | 'link'>,
  state: ResolutionSource,
  runs: readonly Pick<Run, 'id' | 'continuesRunId'>[],
): FailureResolution | null {
  if (!isFailedRun(run)) return null;
  const continuation = runs.find((other) => other.continuesRunId === run.id);
  if (continuation) return { kind: 'continued', runId: continuation.id };

  const link = run.link;
  if (link?.kind === 'assignment') {
    const plan = state.plans.find((item) => item.id === link.planId);
    if (!plan) return null; // missing history: stays unresolved
    if (plan.status === 'cancelled') return { kind: 'plan_cancelled', planId: plan.id };
    if (plan.status === 'closed') return { kind: 'plan_closed', planId: plan.id };
    const assignment = plan.assignments.find((item) => item.id === link.assignmentId);
    if (!assignment) return null;
    if (assignment.employeeId !== run.employeeId) {
      return {
        kind: 'reassigned',
        employeeId: assignment.employeeId,
        taskId: assignment.taskId,
        planId: plan.id,
      };
    }
    if (assignment.taskId === null) return null;
    const task = state.tasks[assignment.taskId];
    if (!task) return null; // a deleted task is not evidence that the work was done
    if (task.status === 'done') return { kind: 'task_completed', taskId: task.id };
    if (task.status === 'cancelled') return { kind: 'task_cancelled', taskId: task.id };
    // Only a different, existing assignee counts; an unassigned task is ambiguous.
    if (task.assigneeId !== null && task.assigneeId !== run.employeeId) {
      return { kind: 'reassigned', employeeId: task.assigneeId, taskId: task.id, planId: plan.id };
    }
    return null;
  }
  if (link?.kind === 'meeting_preparation') {
    const meeting = state.meetings[link.meetingId];
    if (meeting?.status === 'completed' || meeting?.status === 'cancelled') {
      return { kind: 'meeting_ended', meetingId: meeting.id };
    }
    return null;
  }
  // A one-off run (instruction, message or retry with no link): only a continuation resolves it.
  return null;
}

/** A failure that still needs the founder: failed or timed out, and not resolved by any record. */
export function isUnresolvedFailure(
  run: Pick<Run, 'id' | 'status' | 'employeeId' | 'link'>,
  state: ResolutionSource,
  runs: readonly Pick<Run, 'id' | 'continuesRunId'>[],
): boolean {
  return isFailedRun(run) && failureResolution(run, state, runs) === null;
}
