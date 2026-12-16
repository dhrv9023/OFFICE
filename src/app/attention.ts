import type { ApprovalId, EmployeeId, RunId, TaskId } from '@/domain/ids';
import { isUnresolvedFailure } from '@/domain/rules/failureResolution';
import { classifyRunFailure } from '@/domain/rules/runInsight';
import { awaitsDecision } from '@/domain/rules/runs';
import type { Run, WorkspaceState } from '@/domain/types';

/*
 * R4: what needs the founder, derived only from records (approvals, runs, tasks),
 * never from notifications. Dismissing or reading a notification therefore can
 * never hide an item here; an item leaves only when its record changes (the
 * request is decided, the run is continued, the task is unblocked) or, for a
 * failed run only, when the founder marks it as seen (a per-browser preference
 * that changes nothing in the run).
 */

export type AttentionItem =
  | {
      readonly kind: 'approval';
      readonly id: ApprovalId;
      readonly title: string;
      readonly detail: string;
      readonly employeeId: EmployeeId;
      readonly at: string;
      /** After this the request can no longer be approved. */
      readonly expiresAt: string;
    }
  | {
      readonly kind: 'failed';
      readonly id: RunId;
      readonly title: string;
      readonly detail: string;
      readonly employeeId: EmployeeId;
      readonly at: string;
    }
  | {
      readonly kind: 'blocked';
      readonly id: TaskId;
      readonly title: string;
      readonly detail: string;
      readonly employeeId: EmployeeId | null;
      readonly at: string;
    };

export interface Attention {
  /** In priority order: approvals (soonest expiry first), failed work, blocked work (newest first). */
  readonly items: readonly AttentionItem[];
  readonly approvals: number;
  readonly failed: number;
  readonly blocked: number;
  /** Everything above: the number the badge shows. */
  readonly total: number;
}

const clip = (text: string, length = 140) =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;

/**
 * R7.1: the rule for when a failed run still needs the founder lives in the
 * domain (failureResolution.ts), shared with the employee activity rule.
 */
export { isUnresolvedFailure };

export function deriveAttention(
  state: Pick<
    WorkspaceState,
    'approvals' | 'tasks' | 'employees' | 'executions' | 'plans' | 'meetings'
  >,
  runs: readonly Run[],
  seenRuns: ReadonlySet<string>,
  /**
   * R7.3: now (ISO). A request still recorded as pending but past `expiresAt` can
   * no longer be approved (the commands refuse it by the same rule,
   * `awaitsDecision`), so it is not listed, even before the runtime's sweep records it as
   * expired. Nothing is written here.
   */
  now: string,
): Attention {
  const name = (id: EmployeeId | null) =>
    id === null ? 'Unassigned' : (state.employees[id]?.name ?? 'A former employee');

  const approvals = state.approvals
    .filter((approval) => awaitsDecision(approval, now))
    .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))
    .map((approval): AttentionItem => ({
      kind: 'approval',
      id: approval.id,
      title: clip(approval.summary, 120),
      detail: `${name(approval.requesterId)} asks: ${clip(approval.reason || approval.policyReason, 120)}`,
      employeeId: approval.requesterId,
      at: approval.createdAt,
      expiresAt: approval.expiresAt,
    }));

  const failed = runs
    .filter((run) => isUnresolvedFailure(run, state, runs) && !seenRuns.has(run.id))
    .sort((a, b) => (b.endedAt ?? b.updatedAt).localeCompare(a.endedAt ?? a.updatedAt))
    .map((run): AttentionItem => {
      const failure = classifyRunFailure(run, state.executions);
      return {
        kind: 'failed',
        id: run.id,
        title: `${name(run.employeeId)}: ${run.status === 'timed_out' ? 'run timed out' : 'run failed'}`,
        detail: clip(failure ? `${failure.label}. ${failure.what}` : clip(run.instruction)),
        employeeId: run.employeeId,
        at: run.endedAt ?? run.updatedAt,
      };
    });

  const blocked = Object.values(state.tasks)
    .filter((task) => task.status === 'blocked')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((task): AttentionItem => ({
      kind: 'blocked',
      id: task.id,
      title: clip(task.title, 120),
      detail: `${name(task.assigneeId)} · ${task.blockedReason ? clip(task.blockedReason, 100) : 'No reason given'}`,
      employeeId: task.assigneeId,
      at: task.updatedAt,
    }));

  return {
    items: [...approvals, ...failed, ...blocked],
    approvals: approvals.length,
    failed: failed.length,
    blocked: blocked.length,
    total: approvals.length + failed.length + blocked.length,
  };
}
