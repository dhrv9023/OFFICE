import type { ExecutionId, TaskId } from '../ids';
import type { ApprovalRequest, Execution } from '../types/access';
import type { CoordinationPlan } from '../types/coordination';
import type { DeliverableStatus, Run, RunStep } from '../types/run';
import { claimedChanges } from './claims';
import { runsOfAssignment } from './coordination';
import { executionsOfRun } from './runContext';
import { executionEntityIds } from './runInsight';
import { approvalStatusAt } from './runs';

/*
 * R7.6: what a run reported and what it actually did, read once for every screen.
 *
 * The two are never mixed. The report is words: the employee's, or Project HQ's own
 * when it wrote the text. The actions come from the execution and approval records
 * or, once an execution record is no longer kept, from the steps the run recorded at
 * the time (marked `run`). A reply in Talk is a message, not a change to the work, so
 * it never counts as evidence.
 */

export interface ReportAction {
  readonly executionId: ExecutionId;
  readonly summary: string;
  readonly status: RunStep['status'];
  /** What it targeted or created. */
  readonly entityIds: readonly string[];
  readonly approval: ApprovalRequest['status'] | null;
  readonly error: string | null;
  /** `execution`: the record itself. `run`: only the run's own steps still say so. */
  readonly source: 'execution' | 'run';
}

export interface RunReport {
  /** Who wrote the words; null when nothing was written. */
  readonly author: 'employee' | 'runtime' | null;
  /** Derived by the runtime from the plan and the records; null for a run without a deliverable. */
  readonly status: DeliverableStatus | null;
  readonly writtenAt: string | null;
  readonly objective: string;
  readonly summary: string;
  readonly findings: readonly string[];
  readonly recommendations: readonly string[];
  readonly outstanding: readonly string[];
  readonly actions: readonly ReportAction[];
  /** The employee's claims of a change, when this run changed nothing. */
  readonly unverified: readonly string[];
}

function actionsOfRun(
  run: Run,
  executions: readonly Execution[],
  approvals: readonly ApprovalRequest[],
  now: string | null,
): ReportAction[] {
  const { records } = executionsOfRun(run, executions);
  const approvalOf = (id: ExecutionId) => {
    const approval = approvals.find((item) => item.executionId === id);
    if (!approval) return null;
    return now === null ? approval.status : approvalStatusAt(approval, now);
  };
  const actions = records.map((execution): ReportAction => ({
    executionId: execution.id,
    summary: execution.summary,
    // A request nobody can decide any more is not waiting (R7.7).
    status:
      execution.status === 'awaiting_approval' && approvalOf(execution.id) === 'expired'
        ? 'expired'
        : execution.status,
    entityIds: execution.status === 'succeeded' ? executionEntityIds(execution) : [],
    approval: approvalOf(execution.id),
    error: execution.error?.message ?? null,
    source: 'execution',
  }));
  const kept = new Set(actions.map((action) => action.executionId));
  for (const first of run.steps) {
    const id = first.executionId;
    if (first.kind !== 'action' || id === null || kept.has(id)) continue;
    kept.add(id);
    // Steps are append-only: the last one on an execution is its outcome.
    const last = run.steps.filter((step) => step.executionId === id).at(-1) ?? first;
    actions.push({
      executionId: id,
      summary: first.input,
      status: last.status,
      entityIds:
        last.status === 'succeeded'
          ? (run.deliverable?.actions.find((action) => action.executionId === id)?.entityIds ?? [])
          : [],
      approval: approvalOf(id),
      error: last.status === 'succeeded' ? null : last.outcome.trim() || null,
      source: 'run',
    });
  }
  return actions;
}

/** What the runtime stores when the employee ended without saying anything. */
const NO_REPORT = 'No report.';

export function runReport(
  run: Run,
  executions: readonly Execution[],
  approvals: readonly ApprovalRequest[],
  /** ISO time, to show a request past its expiry as expired; null: as recorded. */
  now: string | null = null,
): RunReport {
  const actions = actionsOfRun(run, executions, approvals, now);
  const deliverable = run.deliverable;
  const silent =
    deliverable !== null && run.result.trim() === '' && deliverable.summary === NO_REPORT;
  const summary = silent ? '' : (deliverable?.summary ?? run.result);
  const findings = deliverable?.findings ?? [];
  const recommendations = deliverable?.recommendations ?? [];
  const outstanding = deliverable?.outstanding ?? [];
  const wrote = [summary, ...findings, ...recommendations, ...outstanding].some(
    (text) => text.trim() !== '',
  );
  // A retry run's result is the runtime's own sentence: the employee said nothing.
  const author = !wrote
    ? null
    : (deliverable?.author ?? (run.origin === 'retry' ? 'runtime' : 'employee'));
  const changed = actions.some((action) => action.status === 'succeeded');
  return {
    author,
    status: deliverable?.status ?? null,
    writtenAt: deliverable?.createdAt ?? (wrote ? run.endedAt : null),
    objective: deliverable?.objective ?? '',
    summary,
    findings,
    recommendations,
    outstanding,
    actions,
    unverified:
      author !== 'employee' || changed
        ? []
        : claimedChanges([summary, ...findings, ...recommendations].join('\n')),
  };
}

/**
 * The runs that worked on a task, newest first, by stored IDs only: the plan assignment
 * that names the task, then the runs started for it. `planned` is false when no plan
 * names it; a one-off instruction records no task, so none is suggested.
 */
export function runsOfTask(
  taskId: TaskId,
  plans: readonly CoordinationPlan[],
  runs: readonly Run[],
): { readonly planned: boolean; readonly runs: readonly Run[] } {
  const links = plans.flatMap((plan) =>
    plan.assignments
      .filter((assignment) => assignment.taskId === taskId)
      .map((assignment) => [plan.id, assignment.id] as const),
  );
  return {
    planned: links.length > 0,
    runs: links
      .flatMap(([planId, assignmentId]) => runsOfAssignment(planId, assignmentId, runs))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id)),
  };
}
