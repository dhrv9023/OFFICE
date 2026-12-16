import type { NotifyInput } from '@/commands';
import type { DomainResult } from '@/domain/errors';
import { assignmentInstruction, startableAssignments } from '@/domain/rules/coordination';
import { deriveWorkforceEvents } from '@/domain/rules/workforceEvents';
import type { Notification, Run, WorkspaceState } from '@/domain/types';
import type { RunResult, StartOptions } from './runtime';

/*
 * The coordination driver and notifier (Phase 2.7), with their dependencies
 * injected so the app and the tests run the same code.
 *
 * Driver: starts each assignment of a LAUNCHED plan whose prerequisites are
 * complete, through the ordinary runtime, linked to the assignment. One run per
 * assignment, ever (the runtime refuses a second, across tabs); failed
 * assignments are never retried automatically.
 *
 * Notifier: raises one notification per real event key.
 */

export interface WorkforceDeps {
  readonly state: () => WorkspaceState;
  readonly runs: () => readonly Run[];
  readonly today: () => string;
  readonly start: (
    employeeId: Run['employeeId'],
    instruction: string,
    options: StartOptions,
  ) => Promise<RunResult>;
  readonly notify: (
    input: NotifyInput,
  ) => DomainResult<{ notification: Notification; duplicate: boolean }>;
  /** Milliseconds clock for retry timing (R1.1). Defaults to `Date.now`. */
  readonly now?: () => number;
  /**
   * How long an assignment that could not start waits before it is tried again
   * without any other change (R1.1). Defaults to `REFUSED_RETRY_MS`.
   */
  readonly retryAfterMs?: number;
}

/**
 * R1.1: an assignment that could not start is retried after this long even if
 * nothing else changes, so a transient failure (storage briefly unavailable, the
 * provider service restarting) cannot strand it. Its notification is keyed by the
 * error, so a repeated failure does not notify twice.
 */
export const REFUSED_RETRY_MS = 30_000;

export function createWorkforceDriver(deps: WorkforceDeps) {
  const inFlight = new Set<string>();
  const now = deps.now ?? (() => Date.now());
  const retryAfterMs = deps.retryAfterMs ?? REFUSED_RETRY_MS;
  /**
   * Assignments that could not start (not configured, not permitted, storage
   * unavailable), with when: retried after a change, or after `retryAfterMs`.
   */
  const refused = new Map<string, number>();
  const isRefused = (key: string): boolean => {
    const at = refused.get(key);
    if (at === undefined) return false;
    if (now() - at < retryAfterMs) return true;
    refused.delete(key);
    return false;
  };

  return {
    /** Starts every assignment that may start now. Resolves when the requested starts settle. */
    async drive(): Promise<RunResult[]> {
      const state = deps.state();
      const runs = deps.runs();
      const starts: Promise<RunResult>[] = [];
      for (const plan of state.plans) {
        for (const assignment of startableAssignments(plan, state, runs)) {
          const key = `${plan.id}:${assignment.id}`;
          if (inFlight.has(key) || isRefused(key)) continue;
          inFlight.add(key);
          starts.push(
            deps
              .start(assignment.employeeId, assignmentInstruction(plan, assignment, state, runs), {
                link: { kind: 'assignment', planId: plan.id, assignmentId: assignment.id },
              })
              .then((result) => {
                // Busy (another run of theirs): picked up on a later change. Anything else
                // is told to the founder once (keyed), and retried after a change or
                // after `retryAfterMs` (R1.1).
                if (!result.ok && result.error.code !== 'run_conflict') {
                  refused.set(key, now());
                  deps.notify({
                    key: `assignment-not-started:${key}:${result.error.code}`,
                    type: 'warning',
                    title: 'Assignment could not start',
                    message: `"${assignment.title}": ${result.error.message}`,
                    relatedEntityId: plan.id,
                  });
                }
                return result;
              })
              .finally(() => {
                inFlight.delete(key);
              }),
          );
        }
      }
      return Promise.all(starts);
    },
    /** Something changed (access, configuration): assignments that could not start may now. */
    reset(): void {
      refused.clear();
    },
    /** Raises a notification for each real event not raised before; returns the new ones. */
    notify(): Notification[] {
      const state = deps.state();
      const known = new Set(state.notifications.map((item) => item.key));
      const raised: Notification[] = [];
      for (const event of deriveWorkforceEvents(state, deps.runs(), deps.today())) {
        if (known.has(event.key)) continue;
        const result = deps.notify(event);
        if (result.ok && !result.value.duplicate) raised.push(result.value.notification);
      }
      return raised;
    },
  };
}

export type WorkforceDriver = ReturnType<typeof createWorkforceDriver>;
