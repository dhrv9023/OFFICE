import { conflict, validationError, type DomainResult } from '../errors';
import { err, ok } from '../result';
import {
  canChangeRunStatus,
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
  // Defence in depth: nothing that looks like a provider key is ever recorded.
  if (SECRET_LIKE.test(JSON.stringify(run))) {
    return fail(`Run ${run.id} contains something that looks like a credential; it was not saved.`);
  }
  return ok(run);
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
