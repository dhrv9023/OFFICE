import { conflict, validationError, type DomainError, type DomainResult } from '../errors';
import { err, ok } from '../result';
import { checkPlanUpdate, validateStoredPlan } from './plans';
import {
  canChangeRunStatus,
  DELIVERABLE_STATUSES,
  EXECUTION_POLICY,
  isTerminalRunStatus,
  RUN_LIMITS,
  RUN_ORIGINS,
  RUN_STATUSES,
  RUN_STEP_KINDS,
  RUN_STEP_STATUSES,
  type Run,
} from '../types/run';
import {
  DEFAULT_WORKSPACE_SETTINGS,
  WORKSPACE_SETTINGS_LIMITS,
  type WorkspaceSettings,
} from '../types/settings';
import type { ApprovalRequest, ApprovalStatus } from '../types/access';
import type { WorkspaceState } from '../types/workspace';

/*
 * Rules for durable run records (Phase 2.1). Runs are written only by the
 * application's run recorder (never by a model or an agent's gateway); these
 * checks keep the record honest and consistent on every write and on load.
 */

const SECRET_LIKE = /\b(sk-[a-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{20,})\b/;

/** Structural and internal consistency of one run. */
export function validateRun(run: Run, state: Pick<WorkspaceState, 'employees'>): DomainResult<Run> {
  const fail = (message: string) => err(validationError('runs', message));
  if (!state.employees[run.employeeId]) return fail(`Run ${run.id} names an unknown employee.`);
  if (!RUN_STATUSES.includes(run.status)) return fail(`Run ${run.id} has an unknown status.`);
  if (!RUN_ORIGINS.includes(run.origin)) return fail(`Run ${run.id} has an unknown origin.`);
  if (run.instruction.trim() === '' || run.instruction.length > RUN_LIMITS.instruction) {
    return fail(
      `Run ${run.id} needs an instruction of 1–${String(RUN_LIMITS.instruction)} characters.`,
    );
  }
  if (run.steps.length > RUN_LIMITS.steps) return fail(`Run ${run.id} has too many steps.`);
  for (const step of run.steps) {
    if (!RUN_STEP_KINDS.includes(step.kind) || !RUN_STEP_STATUSES.includes(step.status)) {
      return fail(`Run ${run.id} has a malformed step.`);
    }
  }
  if (run.result.length > RUN_LIMITS.result) return fail(`Run ${run.id} has an oversized result.`);
  if (JSON.stringify(run.transcript).length > RUN_LIMITS.transcriptChars) {
    return fail(`Run ${run.id} has an oversized transcript.`);
  }
  const terminal = isTerminalRunStatus(run.status);
  if (terminal !== (run.endedAt !== null)) {
    return fail(`Run ${run.id} must have an end time exactly when it has ended.`);
  }
  if ((run.status === 'waiting_for_approval') !== run.pendingExecutionIds.length > 0) {
    return fail(`Run ${run.id} must list pending actions exactly while waiting for approval.`);
  }
  const { inputTokens, outputTokens, costUsd } = run.usage;
  if (
    !Number.isInteger(inputTokens) ||
    !Number.isInteger(outputTokens) ||
    inputTokens < 0 ||
    outputTokens < 0 ||
    (costUsd !== null && (!Number.isFinite(costUsd) || costUsd < 0))
  ) {
    return fail(`Run ${run.id} has invalid usage figures.`);
  }
  // Phase 2.4: plan, deliverable and tool-call budget.
  if (!Number.isInteger(run.toolCalls) || run.toolCalls < 0) {
    return fail(`Run ${run.id} has an invalid tool-call count.`);
  }
  if (run.plan) {
    const plan = validateStoredPlan(run.plan);
    if (!plan.ok) return fail(`Run ${run.id}: ${plan.error.message}`);
  }
  if (run.deliverable) {
    const { deliverable } = run;
    const P = EXECUTION_POLICY;
    if (
      !DELIVERABLE_STATUSES.includes(deliverable.status) ||
      deliverable.summary.length > P.reportText ||
      [deliverable.findings, deliverable.recommendations, deliverable.outstanding].some(
        (list) => list.length > P.reportItems || list.some((item) => item.length > P.reportItem),
      )
    ) {
      return fail(`Run ${run.id} has a malformed deliverable.`);
    }
    if (!terminal && run.status !== 'waiting_for_approval') {
      return fail(`Run ${run.id} has a deliverable before it ended.`);
    }
  }
  // Defence in depth: nothing that looks like a provider key is ever recorded.
  if (SECRET_LIKE.test(JSON.stringify(run))) {
    return fail(`Run ${run.id} contains something that looks like a credential; it was not saved.`);
  }
  return ok(run);
}

/**
 * One run checked against the business workspace it belongs to (Phase 2.3: runs
 * live in their own store, so this is checked whenever one is loaded or written):
 * its own rules, plus every pending action must exist in the execution history.
 */
export function validateRunInWorkspace(
  run: Run,
  state: Pick<WorkspaceState, 'employees' | 'executions'>,
): DomainResult<Run> {
  const valid = validateRun(run, state);
  if (!valid.ok) return valid;
  for (const executionId of run.pendingExecutionIds) {
    if (!state.executions.some((execution) => execution.id === executionId)) {
      return err(
        validationError(
          'runs',
          `Run ${run.id} waits for action ${executionId}, which is not in the execution history.`,
        ),
      );
    }
  }
  return ok(run);
}

/**
 * A whole run history (an import file, or runs being migrated out of an older
 * workspace record): every run valid against the workspace, no duplicate IDs.
 * Returns every problem (empty = acceptable). All-or-nothing for its callers.
 */
export function validateRunHistory(
  runs: readonly Run[],
  state: Pick<WorkspaceState, 'employees' | 'executions'>,
): readonly DomainError[] {
  const problems: DomainError[] = [];
  const seen = new Set<string>();
  for (const run of runs) {
    if (seen.has(run.id)) {
      problems.push(validationError('runs', `Run ${run.id} appears more than once.`));
    }
    seen.add(run.id);
    const valid = validateRunInWorkspace(run, state);
    if (!valid.ok) problems.push(valid.error);
  }
  return problems;
}

/**
 * Whether `next` may replace the stored version of the same run: same identity
 * and origin, a valid status change (or none), never reopening a finished run.
 */
export function checkRunUpdate(previous: Run | undefined, next: Run): DomainResult<Run> {
  if (!previous) {
    return next.status === 'preparing'
      ? ok(next)
      : err(conflict('run_transition', 'A run is recorded first as preparing.'));
  }
  if (
    previous.employeeId !== next.employeeId ||
    previous.origin !== next.origin ||
    previous.instruction !== next.instruction ||
    previous.continuesRunId !== next.continuesRunId ||
    previous.startedAt !== next.startedAt
  ) {
    return err(conflict('run_transition', 'A run’s identity cannot change.'));
  }
  if (isTerminalRunStatus(previous.status)) {
    return err(conflict('run_transition', `The run already ${previous.status.replace('_', ' ')}.`));
  }
  if (previous.status !== next.status && !canChangeRunStatus(previous.status, next.status)) {
    return err(
      conflict('run_transition', `A run cannot go from ${previous.status} to ${next.status}.`),
    );
  }
  if (next.steps.length < previous.steps.length) {
    return err(conflict('run_transition', 'Run steps are append-only.'));
  }
  // Phase 2.4: the plan only moves forward; the deliverable is written once; the
  // tool-call count never goes back.
  const plan = checkPlanUpdate(previous.plan, next.plan);
  if (!plan.ok) return plan;
  if (
    previous.deliverable !== null &&
    JSON.stringify(next.deliverable) !== JSON.stringify(previous.deliverable)
  ) {
    return err(conflict('run_transition', 'A run’s deliverable is written once.'));
  }
  if (next.toolCalls < previous.toolCalls) {
    return err(conflict('run_transition', 'A run’s tool-call count only grows.'));
  }
  return ok(next);
}

/** Validated settings; unknown fields are refused. */
export function validateSettings(value: unknown): DomainResult<WorkspaceSettings> {
  if (typeof value !== 'object' || value === null) {
    return err(validationError('settings', 'Settings must be an object.'));
  }
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (!(key in DEFAULT_WORKSPACE_SETTINGS)) {
      return err(validationError(key, `"${key}" is not a workspace setting.`));
    }
  }
  const minutes = input.approvalExpiryMinutes;
  const { min, max } = WORKSPACE_SETTINGS_LIMITS.approvalExpiryMinutes;
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < min || minutes > max) {
    return err(
      validationError(
        'approvalExpiryMinutes',
        `Approvals must expire after ${String(min)} minutes to ${String(max / 60 / 24)} days.`,
      ),
    );
  }
  return ok({ approvalExpiryMinutes: minutes });
}

/** `createdAt` plus the configured expiry, as an ISO timestamp. */
export function approvalExpiry(createdAt: string, settings: WorkspaceSettings): string {
  return new Date(Date.parse(createdAt) + settings.approvalExpiryMinutes * 60_000).toISOString();
}

export function isExpired(expiresAt: string, now: string): boolean {
  return Date.parse(now) >= Date.parse(expiresAt);
}

/**
 * R7.7: what a request counts as at `now`. Past `expiresAt` nobody can decide it any
 * more (the commands refuse), so it counts as expired even before the minute sweep
 * records that. Every screen that says "waiting for you" asks this, and nothing else.
 */
export function approvalStatusAt(
  approval: Pick<ApprovalRequest, 'status' | 'expiresAt'>,
  now: string,
): ApprovalStatus {
  return approval.status === 'pending' && isExpired(approval.expiresAt, now)
    ? 'expired'
    : approval.status;
}

/** Whether the founder can still decide this request. */
export const awaitsDecision = (
  approval: Pick<ApprovalRequest, 'status' | 'expiresAt'>,
  now: string,
): boolean => approvalStatusAt(approval, now) === 'pending';

/**
 * A run recorded as waiting whose requests have all gone, at least one by expiry: it
 * is about to be ended, and there is nothing left for the founder to decide.
 */
export function waitsOnExpired(
  run: Pick<Run, 'status' | 'pendingExecutionIds'>,
  approvals: readonly Pick<ApprovalRequest, 'status' | 'expiresAt' | 'executionId'>[],
  now: string,
): boolean {
  if (run.status !== 'waiting_for_approval') return false;
  const own = approvals
    .filter((approval) => run.pendingExecutionIds.includes(approval.executionId))
    .map((approval) => approvalStatusAt(approval, now));
  return own.includes('expired') && !own.includes('pending');
}

/**
 * Whether an assignment can be continued (Phase 2.6): it ended without
 * finishing. A run still waiting for the founder is not ended.
 */
export function continuable(run: Run): { ok: true } | { ok: false; reason: string } {
  if (!isTerminalRunStatus(run.status)) {
    return { ok: false, reason: 'The run has not ended yet. Stop it first, or wait for it.' };
  }
  if (run.origin !== 'instruction') {
    return {
      ok: false,
      reason: 'Only assignments can be continued. Reply in Talk, or retry the failed action.',
    };
  }
  const finished =
    run.status === 'completed' &&
    (run.deliverable === null || run.deliverable.status === 'completed');
  if (finished) {
    return { ok: false, reason: 'The assignment finished; there is nothing to continue.' };
  }
  return { ok: true };
}
