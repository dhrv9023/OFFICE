import type { EmployeeId, ExecutionId, MessageId, RunId } from '../ids';
import type { ExecutionStatus } from './access';

/*
 * A run (Phase 2.1): one piece of work an AI employee did for the founder, from
 * an instruction (or a message, or a retry) to a terminal state. Durable since
 * schema v6, so history and pending approvals survive a reload.
 *
 * Runs are an operational record. What actually changed in the company is in
 * the Phase 1.8 Execution records (linked from the steps) and in activity; a run
 * never claims an outcome the pipeline did not confirm.
 */

/**
 *   preparing → running ⇄ (tools, proposals) → completed
 *                  │  └→ waiting_for_approval → running (resumed) | cancelled | timed_out (expired)
 *                  └→ failed | cancelled | timed_out
 * Terminal states never change again.
 */
export const RUN_STATUSES = [
  'preparing',
  'running',
  'waiting_for_approval',
  'completed',
  'failed',
  'cancelled',
  'timed_out',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const RUN_STATUS_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  preparing: ['running', 'failed', 'cancelled', 'timed_out'],
  running: ['waiting_for_approval', 'completed', 'failed', 'cancelled', 'timed_out'],
  waiting_for_approval: ['running', 'completed', 'failed', 'cancelled', 'timed_out'],
  completed: [],
  failed: [],
  cancelled: [],
  timed_out: [],
};

export const ACTIVE_RUN_STATUSES: ReadonlySet<RunStatus> = new Set([
  'preparing',
  'running',
  'waiting_for_approval',
]);

export function isTerminalRunStatus(status: RunStatus): boolean {
  return RUN_STATUS_TRANSITIONS[status].length === 0;
}

export function canChangeRunStatus(from: RunStatus, to: RunStatus): boolean {
  return RUN_STATUS_TRANSITIONS[from].includes(to);
}

/** What started the run. */
export const RUN_ORIGINS = ['instruction', 'message', 'retry'] as const;
export type RunOrigin = (typeof RUN_ORIGINS)[number];

/**
 * One operational step, shown to the founder. Summaries only: the model's
 * private reasoning is never recorded.
 *  - read:   a read tool call (through the employee's scoped reader)
 *  - action: a proposal handed to the gateway, with the pipeline's outcome
 *  - reply:  the employee's message to the founder (sent through the gateway)
 *  - note:   something the runtime did (resumed after approval, refused a call)
 */
export const RUN_STEP_KINDS = ['read', 'action', 'reply', 'note'] as const;
export type RunStepKind = (typeof RUN_STEP_KINDS)[number];

export const RUN_STEP_STATUSES = [
  'ok',
  'refused',
  'awaiting_approval',
  'succeeded',
  'failed',
  'denied',
  'rejected',
  'cancelled',
  'expired',
] as const satisfies readonly (ExecutionStatus | 'ok' | 'refused')[];
export type RunStepStatus = (typeof RUN_STEP_STATUSES)[number];

export interface RunStep {
  readonly at: string;
  readonly kind: RunStepKind;
  /** Tool name or action type. */
  readonly name: string;
  /** Short summary of the input (never secrets; capped). */
  readonly input: string;
  /** Short summary of the result, exactly as reported (capped). */
  readonly outcome: string;
  readonly status: RunStepStatus;
  /** The Phase 1.8 execution behind an action or reply, if one was recorded. */
  readonly executionId: ExecutionId | null;
}

/* ───────── Provider-neutral transcript (kept so a run can resume after approval) ───────── */

export interface ModelCall {
  /** Unique within the run. */
  readonly id: string;
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
}

export interface ToolResult {
  readonly callId: string;
  readonly name: string;
  /** JSON-safe data returned to the model. Workspace content is untrusted data. */
  readonly content: unknown;
}

export type ModelMessage =
  | { readonly role: 'user'; readonly content: string }
  | {
      readonly role: 'assistant';
      readonly content: string;
      readonly calls: readonly ModelCall[];
      /**
       * Provider-specific echo of the model's turn (e.g. Gemini parts with their
       * call signatures), returned verbatim on the next call. Opaque; never shown.
       */
      readonly raw: unknown;
    }
  | { readonly role: 'tool'; readonly results: readonly ToolResult[] };

export interface RunUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** US dollars, only when the provider reports cost; null otherwise. */
  readonly costUsd: number | null;
}

export interface Run {
  readonly id: RunId;
  readonly employeeId: EmployeeId;
  readonly origin: RunOrigin;
  /** The founder's instruction (or message), verbatim. */
  readonly instruction: string;
  /** The founder's message that started it (origin `message`). */
  readonly messageId: MessageId | null;
  /** The failed execution this run retries (origin `retry`). */
  readonly retryOf: ExecutionId | null;
  readonly status: RunStatus;
  readonly providerId: string | null;
  readonly model: string;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly endedAt: string | null;
  /** Model round trips so far. */
  readonly iterations: number;
  /** Time spent preparing or running (not waiting for the founder), in ms. */
  readonly activeMs: number;
  readonly usage: RunUsage;
  readonly steps: readonly RunStep[];
  /** Executions awaiting the founder; non-empty exactly while waiting for approval. */
  readonly pendingExecutionIds: readonly ExecutionId[];
  /** The employee's final words (also sent as a message when permitted); unverified claims. */
  readonly result: string;
  readonly error: { readonly code: string; readonly message: string } | null;
  readonly transcript: readonly ModelMessage[];
}

export const RUN_LIMITS = {
  instruction: 4_000,
  steps: 200,
  stepText: 600,
  result: 8_000,
  /** Serialized transcript size; a run that would exceed it ends safely. */
  transcriptChars: 400_000,
  /** Runs kept in the workspace; the oldest finished ones are dropped. */
  kept: 300,
} as const;
