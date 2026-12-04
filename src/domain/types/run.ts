import type { EmployeeId, ExecutionId, MeetingId, MessageId, PlanId, RunId } from '../ids';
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

/* ───────── Execution plans and deliverables (Phase 2.4) ───────── */

/**
 * One step of an execution plan. Its lifecycle (PLAN_STEP_TRANSITIONS):
 *
 *   pending → ready → running ⇄ awaiting_approval
 *                        ├→ completed   (closed by the employee; no unresolved action)
 *                        └→ failed      (an action failed, or the employee said so)
 *   pending | ready → skipped           (not done; always with a reason)
 *   any unfinished → cancelled          (the run ended before it)
 *
 * `pending` = a dependency is not finished; `ready` = it may begin. Terminal
 * states never change. Only the runtime moves steps, from what actually happened.
 */
export const PLAN_STEP_STATUSES = [
  'pending',
  'ready',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'skipped',
  'cancelled',
] as const;
export type PlanStepStatus = (typeof PLAN_STEP_STATUSES)[number];

export const PLAN_STEP_TRANSITIONS: Readonly<Record<PlanStepStatus, readonly PlanStepStatus[]>> = {
  pending: ['ready', 'skipped', 'cancelled'],
  ready: ['running', 'skipped', 'cancelled'],
  running: ['awaiting_approval', 'completed', 'failed', 'cancelled'],
  awaiting_approval: ['running', 'failed', 'cancelled'],
  completed: [],
  failed: [],
  skipped: [],
  cancelled: [],
};

export const isTerminalStepStatus = (status: PlanStepStatus): boolean =>
  PLAN_STEP_TRANSITIONS[status].length === 0;

/** What a step can do: read only, or propose changes to business data. Derived from its tools. */
export type PlanStepRisk = 'read_only' | 'business_change';

export interface PlanStep {
  /** Chosen by the employee, unique in the plan (e.g. "s1"). */
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly expectedOutput: string;
  /** Registered tool names this step may use (validated when the plan is submitted). */
  readonly tools: readonly string[];
  /** Steps that must be finished (completed or skipped) before this one can begin. */
  readonly dependsOn: readonly string[];
  /** Derived by the runtime from `tools`, never taken from the model. */
  readonly risk: PlanStepRisk;
  /** Whether the step's actions will need the founder (derived from policy and access). */
  readonly needsApproval: boolean;
  readonly status: PlanStepStatus;
  /** Tool calls made during this step. */
  readonly toolCalls: number;
  /** Calls refused or failed during this step; at the policy limit the step fails. */
  readonly failures: number;
  /** Actions (Phase 1.8 executions) submitted during this step, in order. */
  readonly executionIds: readonly ExecutionId[];
  /** How it ended, in a sentence: the employee's summary, or the recorded failure/skip reason. */
  readonly outcome: string;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
}

/**
 * The employee's plan for an assignment, kept on its run (so it is versioned,
 * synced, exported and recovered with it). There is no stored plan status: it
 * is always derived from the steps (`planStatus`).
 */
export interface ExecutionPlan {
  readonly objective: string;
  readonly steps: readonly PlanStep[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const DELIVERABLE_STATUSES = [
  'completed',
  'partially_completed',
  'failed',
  'cancelled',
  'waiting_for_approval',
] as const;
export type DeliverableStatus = (typeof DELIVERABLE_STATUSES)[number];

/** One action behind a deliverable, exactly as the execution history records it. */
export interface DeliverableAction {
  readonly executionId: ExecutionId;
  readonly action: string;
  readonly summary: string;
  readonly status: ExecutionStatus;
  /** Entities the action targeted or created, from the execution record. */
  readonly entityIds: readonly string[];
  /** The plan step it was submitted in, if any. */
  readonly stepId: string | null;
}

/**
 * The employee's final report. The narrative fields are the employee's own words
 * and prove nothing; `actions`, `completedSteps`, `failedSteps`, `entityIds` and
 * `status` are derived by the runtime from execution records and the plan.
 */
export interface Deliverable {
  readonly objective: string;
  readonly summary: string;
  readonly findings: readonly string[];
  readonly recommendations: readonly string[];
  readonly outstanding: readonly string[];
  readonly completedSteps: readonly {
    readonly stepId: string;
    readonly title: string;
    readonly outcome: string;
  }[];
  readonly failedSteps: readonly {
    readonly stepId: string;
    readonly title: string;
    readonly reason: string;
  }[];
  readonly actions: readonly DeliverableAction[];
  readonly entityIds: readonly string[];
  readonly status: DeliverableStatus;
  /** `employee`: submitted by the employee; `runtime`: written because the run ended otherwise. */
  readonly author: 'employee' | 'runtime';
  readonly createdAt: string;
}

/**
 * Hard limits for agent execution (Phase 2.4), in one place. The model cannot
 * change them; per-employee settings (turns, time, tokens, cost) stay in
 * AgentConfig and are capped by it.
 */
export const EXECUTION_POLICY = {
  /** Steps in one plan. */
  maxPlanSteps: 8,
  /** Tools one step may list. */
  maxStepTools: 6,
  /** Dependencies one step may have. */
  maxStepDependencies: 7,
  /** Tool calls in one run (every tool, including planning). */
  maxToolCalls: 40,
  /** Refused or failed calls in one step before the step fails (bounded retries). */
  maxStepFailures: 3,
  /** Plans one run may submit (no re-planning loops). */
  maxPlans: 1,
  /** Text sizes. */
  objective: 600,
  stepTitle: 120,
  stepText: 600,
  reportText: 4_000,
  reportItems: 12,
  reportItem: 600,
} as const;

export type RunLink =
  | { readonly kind: 'assignment'; readonly planId: PlanId; readonly assignmentId: string }
  | {
      readonly kind: 'meeting_preparation';
      readonly meetingId: MeetingId;
      /** One preparation per participant. */
      readonly employeeId: EmployeeId;
    };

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
  /**
   * Phase 2.6: the earlier run of the same assignment this run continues, after
   * it failed or stopped part-way (null: a new assignment). Actions that run
   * already completed are never repeated by this one.
   */
  readonly continuesRunId: RunId | null;
  /**
   * Phase 2.7: what the run was started for, when not a free instruction: an
   * assignment of a coordination plan, or preparation for a meeting. One run
   * per link is started; a continuation keeps its predecessor's link.
   */
  readonly link: RunLink | null;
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
  /** Phase 2.4: the employee's execution plan, once submitted (null: none). */
  readonly plan: ExecutionPlan | null;
  /** Phase 2.4: the final report, written when the run ends (null until then). */
  readonly deliverable: Deliverable | null;
  /** Phase 2.4: tool calls made so far (bounded by EXECUTION_POLICY.maxToolCalls). */
  readonly toolCalls: number;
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
