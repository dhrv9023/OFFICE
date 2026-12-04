import type { EmployeeId, RunId, TaskId } from '../ids';
import type { CoordinationPlan } from '../types/coordination';
import type { Meeting } from '../types/meeting';
import { isTerminalRunStatus, type Run } from '../types/run';
import type { WorkspaceState } from '../types/workspace';
import { assignmentStatus, runsOfAssignment, type AssignmentStatus } from './coordination';
import { executionEntityIds } from './runInsight';

/*
 * Consolidated reports (Phase 2.7), derived on demand from records. Three kinds
 * of statement are kept apart and labelled:
 *  - verified: from execution, task, approval and run records;
 *  - reported: an employee's own words in their deliverable (not verified);
 *  - suggested: recommendations, which are model-generated and never actions.
 * Original deliverables are referenced, never rewritten.
 */

export interface VerifiedFact {
  readonly text: string;
  /** Record IDs that back it (tasks, runs, executions, approvals). */
  readonly evidence: readonly string[];
}

export interface Attributed {
  readonly text: string;
  readonly employeeId: EmployeeId;
  readonly runId: RunId;
}

export interface PlanReport {
  readonly objective: string;
  readonly departments: readonly string[];
  readonly employees: readonly EmployeeId[];
  readonly assignments: readonly {
    readonly id: string;
    readonly title: string;
    readonly employeeId: EmployeeId;
    readonly status: AssignmentStatus;
    readonly taskId: TaskId | null;
    readonly runIds: readonly RunId[];
    readonly waitingOn: readonly string[];
  }[];
  readonly counts: Readonly<
    Record<'total' | 'completed' | 'incomplete' | 'blocked' | 'failed', number>
  >;
  readonly verified: readonly VerifiedFact[];
  readonly reported: readonly Attributed[];
  readonly suggested: readonly Attributed[];
  readonly outstanding: readonly Attributed[];
}

export function buildPlanReport(
  plan: CoordinationPlan,
  state: Pick<WorkspaceState, 'tasks' | 'employees' | 'departments' | 'executions' | 'approvals'>,
  runs: readonly Run[],
): PlanReport {
  const assignments = plan.assignments.map((assignment) => {
    const own = runsOfAssignment(plan.id, assignment.id, runs);
    return {
      id: assignment.id,
      title: assignment.title,
      employeeId: assignment.employeeId,
      status: assignmentStatus(plan, assignment, state, runs),
      taskId: assignment.taskId,
      runIds: own.map((run) => run.id),
      waitingOn: assignment.dependsOn.filter((id) => {
        const before = plan.assignments.find((item) => item.id === id);
        return before ? assignmentStatus(plan, before, state, runs) !== 'completed' : true;
      }),
      own,
    };
  });
  const count = (status: AssignmentStatus) =>
    assignments.filter((item) => item.status === status).length;
  const verified: VerifiedFact[] = [];
  const created = assignments.filter((item) => item.taskId && state.tasks[item.taskId]);
  if (created.length > 0) {
    verified.push({
      text: `${String(created.length)} assignment task(s) exist in the workspace.`,
      evidence: created.map((item) => item.taskId as string),
    });
  }
  const runIds = new Set(assignments.flatMap((item) => item.runIds as string[]));
  const actions = state.executions.filter(
    (execution) =>
      [...runIds].some((id) => execution.requestId.startsWith(`${id}:`)) &&
      execution.action.type !== 'sendMessage',
  );
  const approved = actions.filter((execution) =>
    state.approvals.some(
      (approval) => approval.executionId === execution.id && approval.status === 'approved',
    ),
  );
  const executed = actions.filter((execution) => execution.status === 'succeeded');
  if (actions.length > 0) {
    verified.push({
      text: `${String(actions.length)} change(s) proposed by the employees; ${String(approved.length)} approved by you; ${String(executed.length)} executed.`,
      evidence: actions.map((execution) => execution.id),
    });
  }
  for (const execution of executed) {
    verified.push({
      text: `Executed: ${execution.summary}.`,
      evidence: [execution.id, ...executionEntityIds(execution)],
    });
  }
  for (const item of assignments) {
    const latest = item.own.at(-1);
    if (latest && isTerminalRunStatus(latest.status)) {
      verified.push({
        text: `"${item.title}": run ${latest.status === 'completed' ? `ended, deliverable ${latest.deliverable?.status ?? 'none'}` : latest.status}.`,
        evidence: [latest.id],
      });
    }
  }
  const reported: Attributed[] = [];
  const suggested: Attributed[] = [];
  const outstanding: Attributed[] = [];
  for (const item of assignments) {
    const latest = item.own.at(-1);
    const deliverable = latest?.deliverable;
    if (!latest || deliverable?.author !== 'employee') continue;
    const attribute = (text: string) => ({ text, employeeId: item.employeeId, runId: latest.id });
    if (deliverable.summary) reported.push(attribute(deliverable.summary));
    reported.push(...deliverable.findings.map(attribute));
    suggested.push(...deliverable.recommendations.map(attribute));
    outstanding.push(...deliverable.outstanding.map(attribute));
  }
  const departments = [
    ...new Set(
      plan.assignments.map(
        (item) => state.departments[item.departmentId]?.name ?? item.departmentId,
      ),
    ),
  ];
  return {
    objective: plan.objective,
    departments,
    employees: [...new Set(plan.assignments.map((item) => item.employeeId))],
    assignments: assignments.map((item) => ({
      id: item.id,
      title: item.title,
      employeeId: item.employeeId,
      status: item.status,
      taskId: item.taskId,
      runIds: item.runIds,
      waitingOn: item.waitingOn,
    })),
    counts: {
      total: assignments.length,
      completed: count('completed'),
      incomplete: assignments.length - count('completed') - count('blocked') - count('failed'),
      blocked: count('blocked'),
      failed: count('failed'),
    },
    verified,
    reported,
    suggested,
    outstanding,
  };
}

/* ───────────────────────── Meeting summaries ───────────────────────── */

export interface MeetingSummary {
  /** Recorded by the founder: the only decisions. */
  readonly decisions: readonly { readonly text: string; readonly recordedAt: string }[];
  readonly notes: string;
  /** Participants' preparation, in their own words. */
  readonly updates: readonly Attributed[];
  /** Blockers and open items the participants reported. */
  readonly unresolved: readonly Attributed[];
  /** Model-generated suggestions from the preparation; follow-ups only if the founder creates them. */
  readonly suggestedFollowUps: readonly Attributed[];
  readonly followUpTaskIds: readonly TaskId[];
  /** Participants who were asked to prepare but have not finished. */
  readonly awaiting: readonly EmployeeId[];
}

export function buildMeetingSummary(meeting: Meeting, runs: readonly Run[]): MeetingSummary {
  const preparation = runs.filter(
    (run) => run.link?.kind === 'meeting_preparation' && run.link.meetingId === meeting.id,
  );
  const latestBy = new Map<EmployeeId, Run>();
  for (const run of [...preparation].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    latestBy.set(run.employeeId, run);
  }
  const updates: Attributed[] = [];
  const unresolved: Attributed[] = [];
  const suggestedFollowUps: Attributed[] = [];
  const awaiting: EmployeeId[] = [];
  for (const [employeeId, run] of latestBy) {
    if (!isTerminalRunStatus(run.status)) {
      awaiting.push(employeeId);
      continue;
    }
    const deliverable = run.deliverable;
    const attribute = (text: string) => ({ text, employeeId, runId: run.id });
    if (deliverable?.author !== 'employee') {
      if (run.result) updates.push(attribute(run.result.slice(0, 600)));
      continue;
    }
    updates.push(attribute(deliverable.summary), ...deliverable.findings.map(attribute));
    unresolved.push(...deliverable.outstanding.map(attribute));
    suggestedFollowUps.push(...deliverable.recommendations.map(attribute));
  }
  return {
    decisions: meeting.decisions.map((decision) => ({
      text: decision.text,
      recordedAt: decision.recordedAt,
    })),
    notes: meeting.notes,
    updates,
    unresolved,
    suggestedFollowUps,
    followUpTaskIds: meeting.followUpTaskIds,
    awaiting,
  };
}

/** What a participant is asked to prepare for a meeting. */
export function meetingPreparationInstruction(
  meeting: Meeting,
  state: Pick<WorkspaceState, 'projects'>,
): string {
  const project = meeting.projectId ? state.projects[meeting.projectId] : undefined;
  return [
    `Prepare for the meeting "${meeting.title}"${meeting.startsAt ? ` (${meeting.startsAt.replace('T', ' ')})` : ''}.`,
    meeting.objective ? `Meeting objective: ${meeting.objective}` : '',
    project ? `Project: ${project.name} (${project.id}).` : '',
    meeting.agenda ? `Agenda:\n${meeting.agenda}` : '',
    'Read your own work first. Then report: your status (what is done and in progress), blockers, and relevant findings. Put blockers and open questions under outstanding, and any follow-up you suggest under recommendations. Do not change anything: this is preparation only.',
  ]
    .filter(Boolean)
    .join('\n\n');
}
