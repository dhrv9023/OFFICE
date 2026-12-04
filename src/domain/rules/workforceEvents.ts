import type { NotificationType } from '../types/notification';
import type { EntityId } from '../ids';
import { isTerminalRunStatus, type Run } from '../types/run';
import { isTerminalStatus } from '../types/task';
import type { WorkspaceState } from '../types/workspace';
import { assignmentStatus, runsOfAssignment } from './coordination';
import { classifyRunFailure } from './runInsight';

/*
 * Which real events deserve the founder's attention (Phase 2.7), derived from
 * the workspace and the run store. Each has a stable key, so raising it again
 * (another change, another tab, a reload) never creates a second notification.
 * Minor internal steps (each tool call) never produce one.
 */

export interface WorkforceEvent {
  readonly key: string;
  readonly type: NotificationType;
  readonly title: string;
  readonly message: string;
  readonly relatedEntityId: EntityId | null;
}

/** Provider failures that need the founder to do something. */
const NEEDS_FOUNDER = new Set([
  'provider_unavailable',
  'rate_limited',
  'provider_timeout',
  'invalid_response',
  'provider_setup',
  'persistence',
]);

export function deriveWorkforceEvents(
  state: Pick<
    WorkspaceState,
    'plans' | 'tasks' | 'employees' | 'meetings' | 'executions' | 'accessProfiles'
  >,
  runs: readonly Run[],
  today: string,
): WorkforceEvent[] {
  const events: WorkforceEvent[] = [];
  const name = (id: string) => state.employees[id as keyof typeof state.employees]?.name ?? id;

  for (const plan of state.plans) {
    if (plan.status === 'draft' && plan.author.kind === 'coordinator') {
      events.push({
        key: `plan-draft:${plan.id}`,
        type: 'info',
        title: 'A coordination plan is ready for review',
        message: `"${plan.objective}" has ${String(plan.assignments.length)} proposed assignment(s). Nothing starts until you launch it.`,
        relatedEntityId: plan.id,
      });
    }
    if (plan.status !== 'launched') continue;
    const statuses = new Map(
      plan.assignments.map((assignment) => [
        assignment.id,
        assignmentStatus(plan, assignment, state, runs),
      ]),
    );
    for (const assignment of plan.assignments) {
      const status = statuses.get(assignment.id);
      const owner = name(assignment.employeeId);
      if (status === 'completed') {
        events.push({
          key: `assignment-done:${plan.id}:${assignment.id}`,
          type: 'success',
          title: 'Assignment completed',
          message: `${owner} completed "${assignment.title}" for "${plan.objective}".`,
          relatedEntityId: assignment.taskId ?? plan.id,
        });
        const dependents = plan.assignments.filter((other) =>
          other.dependsOn.includes(assignment.id),
        );
        if (dependents.length > 0) {
          events.push({
            key: `dependency-done:${plan.id}:${assignment.id}`,
            type: 'info',
            title: 'A dependency is complete',
            message: `"${assignment.title}" is done; ${dependents.map((item) => `"${item.title}"`).join(', ')} can now proceed.`,
            relatedEntityId: plan.id,
          });
        }
      }
      if (status === 'blocked') {
        events.push({
          key: `assignment-blocked:${plan.id}:${assignment.id}`,
          type: 'warning',
          title: 'Assignment blocked',
          message: `"${assignment.title}" (${owner}) cannot start: a prerequisite failed or was cancelled.`,
          relatedEntityId: plan.id,
        });
      }
      if (status === 'failed') {
        const latest = runsOfAssignment(plan.id, assignment.id, runs).at(-1);
        events.push({
          key: `assignment-failed:${latest?.id ?? `${plan.id}:${assignment.id}`}`,
          type: 'error',
          title: 'Assignment needs you',
          message: `${owner} did not complete "${assignment.title}". Open the run to see why and whether to continue.`,
          relatedEntityId: latest?.id ?? plan.id,
        });
      }
    }
    const settled = [...statuses.values()].every((status) =>
      ['completed', 'failed', 'blocked', 'cancelled'].includes(status),
    );
    if (settled && plan.assignments.length > 0) {
      events.push({
        key: `plan-report:${plan.id}`,
        type: 'info',
        title: 'Consolidated report ready',
        message: `Every assignment of "${plan.objective}" has finished or stopped. Review the report.`,
        relatedEntityId: plan.id,
      });
    }
  }

  // Provider failures that need intervention, on any run (once per run).
  for (const run of runs) {
    if (!isTerminalRunStatus(run.status)) continue;
    const failure = classifyRunFailure(run, state.executions);
    if (!failure || !NEEDS_FOUNDER.has(failure.category)) continue;
    events.push({
      key: `run-failed:${run.id}`,
      type: 'error',
      title: failure.label,
      message: `${name(run.employeeId)}'s run stopped: ${failure.what}`.slice(0, 300),
      relatedEntityId: run.id,
    });
  }

  // Overdue work held by AI employees (or part of coordinated plans), once per deadline.
  const coordinated = new Set(
    state.plans.flatMap((plan) => plan.assignments.map((assignment) => assignment.taskId)),
  );
  for (const task of Object.values(state.tasks)) {
    if (isTerminalStatus(task.status) || task.deadline === null || task.deadline >= today) continue;
    const aiOwned =
      task.assigneeId !== null && state.accessProfiles[task.assigneeId]?.status === 'active';
    if (!aiOwned && !coordinated.has(task.id)) continue;
    events.push({
      key: `overdue:${task.id}:${task.deadline}`,
      type: 'warning',
      title: 'Task overdue',
      message: `"${task.title}" was due ${task.deadline}${task.assigneeId ? ` (${name(task.assigneeId)})` : ''}.`,
      relatedEntityId: task.id,
    });
  }

  // Meetings: preparation finished, and the summary once a meeting is held.
  for (const meeting of Object.values(state.meetings)) {
    const preparation = runs.filter(
      (run) => run.link?.kind === 'meeting_preparation' && run.link.meetingId === meeting.id,
    );
    if (
      preparation.length > 0 &&
      meeting.status !== 'cancelled' &&
      preparation.every((run) => isTerminalRunStatus(run.status))
    ) {
      events.push({
        key: `meeting-prepared:${meeting.id}`,
        type: 'info',
        title: 'Meeting preparation ready',
        message: `${String(preparation.length)} participant update(s) for "${meeting.title}" are in.`,
        relatedEntityId: meeting.id,
      });
    }
    if (
      meeting.status === 'scheduled' &&
      preparation.length === 0 &&
      meeting.startsAt !== null &&
      meeting.startsAt.slice(0, 10) <= today &&
      meeting.participantIds.some((id) => state.accessProfiles[id]?.status === 'active')
    ) {
      events.push({
        key: `meeting-needs-preparation:${meeting.id}`,
        type: 'info',
        title: 'Meeting needs preparation',
        message: `"${meeting.title}" is today; ask the participants to prepare their updates.`,
        relatedEntityId: meeting.id,
      });
    }
    if (meeting.status === 'completed') {
      events.push({
        key: `meeting-summary:${meeting.id}`,
        type: 'success',
        title: 'Meeting summary ready',
        message: `The summary of "${meeting.title}" is ready: ${String(meeting.decisions.length)} recorded decision(s).`,
        relatedEntityId: meeting.id,
      });
    }
  }
  return events;
}
