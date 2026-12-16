import type { ExecutionId } from '../ids';
import type { Execution } from '../types/access';
import { isTerminalRunStatus, type Run } from '../types/run';
import {
  failureResolution,
  type FailureResolution,
  type ResolutionSource,
} from './failureResolution';
import type { RunFailure } from './runInsight';
import { continuable } from './runs';

/*
 * R7.5: which EXISTING recovery actions a run that stopped may be offered, and why
 * not otherwise. Two exist for an ended run:
 *  - continue the assignment (`agentRuntime.continueRun`);
 *  - retry one failed action (`agentRuntime.retryAction` → `retryExecution`).
 *
 * This only decides what is SHOWN. It asks the rules the runtime applies and is
 * never looser than them; the runtime and the gateway check everything again when
 * the founder presses a button (identity, access, validation, approval, repeats).
 *
 * It is stricter in one way: when the records show the work is settled (R7.1: plan
 * ended, task done, given to someone else, already continued), nothing is offered,
 * because continuing would do work nobody is waiting for, or do it twice.
 *
 * Reassigning is not here: `reassignAssignment` refuses an assignment that has
 * started, and one with a failed run always has.
 */

export interface ActionRetry {
  readonly executionId: ExecutionId;
  readonly summary: string;
  /** Why the action failed, as recorded. */
  readonly error: string | null;
  /** The run that already retried it: an action is retried once. */
  readonly retriedBy: Run | null;
  /** Null when it can be retried now. */
  readonly unavailable: string | null;
}

export interface RunRecovery {
  /** The record that settled the work, if one did. */
  readonly settled: FailureResolution | null;
  readonly canContinue: boolean;
  /** Why Continue is not offered (null when it is, or when `settled` says it). */
  readonly continueUnavailable: string | null;
  readonly retries: readonly ActionRetry[];
}

/**
 * The record that settled the work, if one did. The same records settle a run that was
 * stopped or ended early (R7.1 asks only about failures; here the question is whether
 * anyone still waits for the work).
 */
const settledBy = (run: Run, state: ResolutionSource, runs: readonly Run[]) =>
  failureResolution({ ...run, status: 'failed' }, state, runs);

const busyReasonFor = (run: Run, runs: readonly Run[]): string | null =>
  runs.some((other) => other.employeeId === run.employeeId && !isTerminalRunStatus(other.status))
    ? 'They are working on another run now. Wait for it to end.'
    : null;

/**
 * The failed actions of an ended run, and whether each can be retried now. On its own
 * (R7.7) because a run that completed can still hold one: run cards show it too.
 */
export function actionRetries(input: {
  readonly run: Run;
  readonly state: ResolutionSource;
  readonly runs: readonly Run[];
  readonly executions: readonly Execution[];
  /** Whether their AI access is active: a retry is refused without it. */
  readonly accessActive: boolean;
}): readonly ActionRetry[] {
  const { run, state, runs, executions, accessActive } = input;
  if (!isTerminalRunStatus(run.status)) return [];
  const settled = settledBy(run, state, runs);
  const busyReason = busyReasonFor(run, runs);
  const submitted = new Set<ExecutionId>(
    run.steps.flatMap((step) =>
      step.kind === 'action' && step.executionId !== null ? [step.executionId] : [],
    ),
  );
  return (
    executions
      .filter(
        (execution) =>
          submitted.has(execution.id) &&
          execution.status === 'failed' &&
          execution.actorId === run.employeeId,
      )
      .map((execution): ActionRetry => {
        const retriedBy =
          runs.find((other) => other.origin === 'retry' && other.retryOf === execution.id) ?? null;
        return {
          executionId: execution.id,
          summary: execution.summary,
          error: execution.error?.message ?? null,
          retriedBy,
          unavailable: retriedBy
            ? 'Already retried.'
            : (busyReason ?? (accessActive ? null : 'Their AI access is not active.')),
        };
      })
      // Settled work: what was already retried stays visible, nothing new is offered.
      .filter((retry) => settled === null || retry.retriedBy !== null)
  );
}

export function runRecovery(input: {
  readonly run: Run;
  readonly failure: RunFailure;
  readonly state: ResolutionSource;
  readonly runs: readonly Run[];
  readonly executions: readonly Execution[];
  /** What stops this employee from running at all (access, provider, model), in words. */
  readonly notReady: readonly string[];
  /** Whether their AI access is active: a retry is refused without it. */
  readonly accessActive: boolean;
}): RunRecovery {
  const { run, failure, state, runs, notReady } = input;
  const settled = settledBy(run, state, runs);
  const busyReason = busyReasonFor(run, runs);

  const allowed = continuable(run);
  const continueUnavailable = settled
    ? null
    : !allowed.ok
      ? allowed.reason
      : failure.retry.kind === 'none'
        ? failure.retry.note
        : (busyReason ?? (notReady.length > 0 ? notReady.join(' ') : null));

  return {
    settled,
    canContinue: settled === null && continueUnavailable === null,
    continueUnavailable,
    retries: actionRetries(input),
  };
}
