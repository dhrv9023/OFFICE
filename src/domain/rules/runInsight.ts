import type { ExecutionId } from '../ids';
import type { AgentConfig } from '../types/agentConfig';
import type { AccessProfile, Execution } from '../types/access';
import {
  EXECUTION_POLICY,
  isTerminalRunStatus,
  isTerminalStepStatus,
  type PlanStep,
  type Run,
  type RunStep,
} from '../types/run';

/*
 * What a run is doing, why it stopped, and how much budget it has left (Phase
 * 2.6), derived only from the durable run record and the execution history.
 * Nothing here guesses: when the record does not say what the model is doing,
 * the answer is the last recorded operation and when it happened.
 */

/* ───────────────────────── Live activity ───────────────────────── */

export type RunPhase =
  | 'starting'
  | 'planning'
  | 'executing'
  | 'working'
  | 'waiting_for_approval'
  | 'waiting_for_provider'
  | 'recovering'
  | 'completed'
  | 'partially_completed'
  | 'failed'
  | 'cancelled'
  | 'timed_out';

export interface RunActivity {
  readonly phase: RunPhase;
  readonly live: boolean;
  /** The plan step in progress (or waiting for the founder), if any. */
  readonly currentStep: Pick<PlanStep, 'id' | 'title' | 'status'> | null;
  readonly stepsDone: number;
  readonly stepsTotal: number;
  /** The last recorded operation: a tool, an action, a note. */
  readonly lastOperation: Pick<RunStep, 'kind' | 'name' | 'status' | 'at' | 'outcome'> | null;
  readonly lastActivityAt: string;
  /** Why it is not moving, in a sentence, when it is waiting. */
  readonly waitingReason: string | null;
}

const NOTE_PHASES: Readonly<Record<string, RunPhase>> = {
  provider_retry: 'waiting_for_provider',
  empty_reply: 'recovering',
};

export function describeRunActivity(run: Run): RunActivity {
  const steps = run.plan?.steps ?? [];
  const currentStep =
    steps.find((step) => step.status === 'running' || step.status === 'awaiting_approval') ?? null;
  const last = run.steps.at(-1) ?? null;
  const base = {
    currentStep: currentStep
      ? { id: currentStep.id, title: currentStep.title, status: currentStep.status }
      : null,
    stepsDone: steps.filter((step) => step.status === 'completed' || step.status === 'skipped')
      .length,
    stepsTotal: steps.length,
    lastOperation: last
      ? {
          kind: last.kind,
          name: last.name,
          status: last.status,
          at: last.at,
          outcome: last.outcome,
        }
      : null,
    lastActivityAt: run.updatedAt,
  };
  if (isTerminalRunStatus(run.status)) {
    const phase: RunPhase =
      run.status === 'completed'
        ? run.deliverable?.status === 'partially_completed'
          ? 'partially_completed'
          : run.deliverable?.status === 'failed'
            ? 'failed'
            : 'completed'
        : (run.status as 'failed' | 'cancelled' | 'timed_out');
    return { ...base, phase, live: false, waitingReason: null };
  }
  if (run.status === 'preparing') {
    return { ...base, phase: 'starting', live: true, waitingReason: null };
  }
  if (run.status === 'waiting_for_approval') {
    const count = run.pendingExecutionIds.length;
    return {
      ...base,
      phase: 'waiting_for_approval',
      live: true,
      waitingReason: `${String(count)} proposed change${count === 1 ? '' : 's'} waiting for your decision.`,
    };
  }
  // Running: the only waits are the model, a provider backoff, or a re-ask.
  const noted = last?.kind === 'note' ? NOTE_PHASES[last.name] : undefined;
  if (noted) {
    return {
      ...base,
      phase: noted,
      live: true,
      waitingReason:
        noted === 'waiting_for_provider'
          ? (last?.outcome.trim() ?? '') || 'The provider was busy; retrying.'
          : 'The model’s last reply was empty; it was asked again.',
    };
  }
  const phase: RunPhase =
    run.origin === 'message' ? 'working' : run.plan === null ? 'planning' : 'executing';
  return { ...base, phase, live: true, waitingReason: null };
}

/* ───────────────────────── Budget ───────────────────────── */

export interface BudgetLine {
  readonly used: number;
  /** null: no limit set (cost only). */
  readonly limit: number | null;
}

export interface RunBudget {
  readonly turns: BudgetLine;
  readonly toolCalls: BudgetLine;
  readonly tokens: BudgetLine;
  readonly activeMs: BudgetLine;
  readonly costUsd: BudgetLine | null;
}

/**
 * Budget used and the limits that apply now. Limits are read from the current
 * configuration (the runtime re-reads it every turn); tool calls are capped by
 * the execution policy, which no configuration changes.
 */
export function runBudget(
  run: Pick<Run, 'iterations' | 'toolCalls' | 'usage' | 'activeMs'>,
  config: Pick<AgentConfig, 'maxIterations' | 'maxTokens' | 'timeoutMs' | 'maxCostUsd'> | undefined,
): RunBudget {
  return {
    turns: { used: run.iterations, limit: config?.maxIterations ?? null },
    toolCalls: { used: run.toolCalls, limit: EXECUTION_POLICY.maxToolCalls },
    tokens: {
      used: run.usage.inputTokens + run.usage.outputTokens,
      limit: config?.maxTokens ?? null,
    },
    activeMs: { used: run.activeMs, limit: config?.timeoutMs ?? null },
    costUsd:
      run.usage.costUsd === null && (config?.maxCostUsd ?? null) === null
        ? null
        : { used: run.usage.costUsd ?? 0, limit: config?.maxCostUsd ?? null },
  };
}

/**
 * The entities an execution touched: its target, plus what it created (a
 * creation records the new entity's ID as its result, "Done: task_0006").
 */
export function executionEntityIds(
  execution: Pick<Execution, 'target' | 'result'>,
): readonly string[] {
  // IDs are UUID-based in the app ("task_b6720ac7-90dc-…"): anything up to whitespace.
  const created = /^Done: ([a-z]+_\S+)$/.exec(execution.result)?.[1] ?? null;
  return [...new Set([execution.target.id, created].filter((id): id is string => Boolean(id)))];
}

/* ───────────────────────── Why it stopped ───────────────────────── */

export type FailureCategory =
  | 'provider_unavailable'
  | 'rate_limited'
  | 'provider_timeout'
  | 'invalid_response'
  | 'provider_setup'
  | 'invalid_plan'
  | 'invalid_arguments'
  | 'missing_permission'
  | 'approval_rejected'
  | 'approval_expired'
  | 'stale_target'
  | 'budget_exhausted'
  | 'tool_failure'
  | 'persistence'
  | 'cancelled'
  | 'interrupted'
  | 'stopped_early'
  | 'unknown';

export const FAILURE_LABELS: Readonly<Record<FailureCategory, string>> = {
  provider_unavailable: 'Provider unavailable',
  rate_limited: 'Rate limited',
  provider_timeout: 'Provider timed out',
  invalid_response: 'Invalid model response',
  provider_setup: 'Provider not set up',
  invalid_plan: 'Invalid execution plan',
  invalid_arguments: 'Invalid tool arguments',
  missing_permission: 'Missing permission',
  approval_rejected: 'Approval rejected',
  approval_expired: 'Approval expired',
  stale_target: 'Target changed',
  budget_exhausted: 'Budget exhausted',
  tool_failure: 'Action failed',
  persistence: 'Saving failed',
  cancelled: 'Stopped by you',
  interrupted: 'Interrupted',
  stopped_early: 'Stopped before finishing',
  unknown: 'Unknown cause',
};

/** What a later attempt can do about it. */
export type RetryAdvice =
  | { readonly kind: 'continue'; readonly safe: true; readonly note: string }
  | { readonly kind: 'fix_first'; readonly safe: true; readonly note: string }
  | { readonly kind: 'none'; readonly safe: false; readonly note: string };

/** R7.5: the record a category was read from, so the founder can check it. */
export type FailureBasis =
  /** The run's recorded error code maps to the category. */
  | { readonly kind: 'error_code'; readonly code: string }
  /** A general provider error, recognised by the wording of its message. */
  | { readonly kind: 'error_message'; readonly code: string }
  /** No error was recorded: the last unsuccessful operation shows it. */
  | { readonly kind: 'step'; readonly name: string; readonly status: RunStep['status'] }
  /** An error was recorded, but it does not identify a cause. */
  | { readonly kind: 'unrecognised_error'; readonly code: string }
  /** The run ended normally, without finishing: no error and no failed operation. */
  | { readonly kind: 'ended_early' }
  /** It is recorded as failed, with nothing saying why. */
  | { readonly kind: 'nothing_recorded' };

export interface RunFailure {
  readonly category: FailureCategory;
  readonly label: string;
  readonly basis: FailureBasis;
  /** What happened, in a sentence. */
  readonly what: string;
  /** The operation that failed, as recorded (a model call, a tool, an action). */
  readonly operation: string;
  /** Actions of this run that are confirmed done, with what they changed. */
  readonly succeeded: readonly {
    readonly executionId: ExecutionId;
    readonly summary: string;
    readonly entityIds: readonly string[];
  }[];
  /** Proposed changes of this run still waiting for the founder. */
  readonly pending: number;
  readonly retry: RetryAdvice;
  /** What the founder can do next. */
  readonly next: readonly string[];
}

const PROVIDER_CODES: Readonly<Record<string, FailureCategory>> = {
  provider_unavailable: 'provider_unavailable',
  rate_limited: 'rate_limited',
  provider_timeout: 'provider_timeout',
  invalid_response: 'invalid_response',
  missing_credential: 'provider_setup',
  not_configured: 'provider_setup',
  budget_exceeded: 'budget_exhausted',
  budget_unenforceable: 'budget_exhausted',
  timeout: 'budget_exhausted',
  approval_expired: 'approval_expired',
  cancelled: 'cancelled',
  interrupted: 'interrupted',
  persistence_unavailable: 'persistence',
  record_failed: 'persistence',
  not_permitted: 'missing_permission',
};

/** The latest recorded outcome of each action the run submitted, in order. */
function actionOutcomes(run: Run): RunStep[] {
  const latest = new Map<string, RunStep>();
  for (const step of run.steps) {
    // Steps are append-only: the founder's decision on an action is a later step
    // on the same execution, so the last one per execution is its outcome.
    if (step.executionId && step.kind !== 'reply') latest.set(step.executionId, step);
  }
  return [...latest.values()];
}

const STALE = /changed after the request|no longer exists|out of date/i;

interface Categorized {
  readonly category: FailureCategory;
  readonly step: RunStep | null;
  readonly basis: FailureBasis;
}

/** The category, from the run's error, or else from its last unsuccessful operation. */
function categorize(run: Run): Categorized {
  if (run.error) {
    const { code, message } = run.error;
    // Own keys only: a stored code such as "constructor" must not reach Object.prototype (R7.5).
    const mapped = Object.hasOwn(PROVIDER_CODES, code) ? PROVIDER_CODES[code] : undefined;
    if (mapped) return { category: mapped, step: null, basis: { kind: 'error_code', code } };
    if (code === 'provider_error' && /key|credential|auth|permission denied/i.test(message)) {
      return { category: 'provider_setup', step: null, basis: { kind: 'error_message', code } };
    }
    return { category: 'unknown', step: null, basis: { kind: 'unrecognised_error', code } };
  }
  const found = (category: FailureCategory, step: RunStep): Categorized => ({
    category,
    step,
    basis: { kind: 'step', name: step.name, status: step.status },
  });
  const outcomes = actionOutcomes(run);
  const problem = [...outcomes].reverse().find((step) => step.status !== 'succeeded');
  if (problem) {
    switch (problem.status) {
      case 'denied':
        return found('missing_permission', problem);
      case 'rejected':
        return found('approval_rejected', problem);
      case 'expired':
        return found('approval_expired', problem);
      case 'failed':
        return found(STALE.test(problem.outcome) ? 'stale_target' : 'tool_failure', problem);
      default:
        break;
    }
  }
  const refused = [...run.steps].reverse().find((step) => step.status === 'refused');
  if (refused) {
    if (/^Invalid arguments/i.test(refused.outcome)) {
      return found('invalid_arguments', refused);
    }
    if (refused.name === 'submit_plan' || /plan/i.test(refused.outcome)) {
      return found('invalid_plan', refused);
    }
    if (/not permitted|not allowed|permission|no tool named/i.test(refused.outcome)) {
      return found('missing_permission', refused);
    }
  }
  // R7.5: "stopped early" means it ended normally. A run recorded as failed with nothing
  // saying why (an imported or damaged record) has an unknown cause.
  if (run.status === 'failed' || run.status === 'timed_out') {
    return { category: 'unknown', step: null, basis: { kind: 'nothing_recorded' } };
  }
  return { category: 'stopped_early', step: null, basis: { kind: 'ended_early' } };
}

/** The recorded error came from calling the model (other codes are the app's own checks). */
const MODEL_CALL_CODES: ReadonlySet<string> = new Set([
  'provider_unavailable',
  'rate_limited',
  'provider_timeout',
  'invalid_response',
  'provider_error',
]);

const ADVICE: Readonly<Record<FailureCategory, { retry: RetryAdvice; next: string[] }>> = {
  provider_unavailable: {
    retry: {
      kind: 'continue',
      safe: true,
      note: 'The provider was down; nothing about the work was wrong.',
    },
    next: ['Continue the assignment once the provider responds again.'],
  },
  rate_limited: {
    retry: {
      kind: 'continue',
      safe: true,
      note: 'The provider limited requests; wait before continuing.',
    },
    next: [
      'Wait for the provider’s limit to reset, then continue.',
      'Or choose another model for this employee.',
    ],
  },
  provider_timeout: {
    retry: { kind: 'continue', safe: true, note: 'The model did not answer in time.' },
    next: [
      'Continue the assignment.',
      'If it keeps happening, raise the time limit or choose a faster model.',
    ],
  },
  invalid_response: {
    retry: {
      kind: 'continue',
      safe: true,
      note: 'The provider sent something the app could not use.',
    },
    next: ['Continue the assignment.', 'If it repeats, try another model.'],
  },
  provider_setup: {
    retry: {
      kind: 'fix_first',
      safe: true,
      note: 'The provider is not set up (key, connection or model).',
    },
    next: ['Check Settings → AI providers and this employee’s model, then continue.'],
  },
  invalid_plan: {
    retry: {
      kind: 'continue',
      safe: true,
      note: 'The plan broke the planning rules and was refused.',
    },
    next: [
      'Continue the assignment; it plans again from scratch.',
      'A more capable model plans more reliably.',
    ],
  },
  invalid_arguments: {
    retry: {
      kind: 'continue',
      safe: true,
      note: 'The model called a tool with arguments it does not take.',
    },
    next: ['Continue the assignment.', 'A more capable model makes fewer of these mistakes.'],
  },
  missing_permission: {
    retry: {
      kind: 'fix_first',
      safe: true,
      note: 'The employee lacks a permission the work needs; continuing as-is would be refused again.',
    },
    next: [
      'Change their access if they should be able to do it, then continue.',
      'Or give the work to someone who has the permission.',
    ],
  },
  approval_rejected: {
    retry: {
      kind: 'none',
      safe: false,
      note: 'You rejected the proposal. Continuing would only propose it again.',
    },
    next: ['Give a new instruction if you want something different done.'],
  },
  approval_expired: {
    retry: {
      kind: 'continue',
      safe: true,
      note: 'Nobody decided in time. A continuation asks again; nothing old is reused.',
    },
    next: ['Continue the assignment and decide on the new request.'],
  },
  stale_target: {
    retry: {
      kind: 'continue',
      safe: true,
      note: 'What the proposal targeted changed before you approved it.',
    },
    next: ['Continue the assignment; it reads the current state and proposes again.'],
  },
  budget_exhausted: {
    retry: {
      kind: 'continue',
      safe: true,
      note: 'A limit stopped the run; everything it did is kept.',
    },
    next: ['Continue the assignment, or raise this employee’s limits first.'],
  },
  tool_failure: {
    retry: { kind: 'continue', safe: true, note: 'An action failed its checks when it ran.' },
    next: [
      'Read the failed action’s reason below.',
      'Retry that action, or continue the assignment.',
    ],
  },
  persistence: {
    retry: {
      kind: 'fix_first',
      safe: true,
      note: 'Saving stopped working, so the run stopped to avoid losing work.',
    },
    next: ['Check Settings → Storage. Continue once saving works.'],
  },
  cancelled: {
    retry: { kind: 'continue', safe: true, note: 'You stopped it.' },
    next: ['Continue the assignment if you still want it done.'],
  },
  interrupted: {
    retry: { kind: 'continue', safe: true, note: 'The tab running it closed or reloaded mid-run.' },
    next: ['Continue the assignment.'],
  },
  stopped_early: {
    retry: { kind: 'continue', safe: true, note: 'The employee ended without finishing its plan.' },
    next: ['Read the report for what is outstanding, then continue if needed.'],
  },
  unknown: {
    retry: { kind: 'continue', safe: true, note: 'The cause was not recognised.' },
    next: ['Read the run’s steps below, then continue if appropriate.'],
  },
};

/**
 * Why a run did not complete, what is already done, and whether continuing is
 * safe. null for a run that is still going or finished its assignment.
 * "Safe" means no confirmed action can be repeated (the runtime refuses repeats
 * of an earlier attempt's actions) and nothing old is reused; it says nothing
 * about whether the model will succeed this time.
 */
export function classifyRunFailure(
  run: Run,
  executions: readonly Pick<Execution, 'id' | 'status' | 'summary' | 'target' | 'result'>[],
): RunFailure | null {
  if (!isTerminalRunStatus(run.status)) return null;
  if (run.status === 'completed' && (run.deliverable?.status ?? 'completed') === 'completed') {
    return null;
  }
  const { category, step, basis } = categorize(run);
  const byId = new Map(executions.map((execution) => [execution.id, execution]));
  const succeeded = actionOutcomes(run).flatMap((item) => {
    const executionId = item.executionId;
    if (item.status !== 'succeeded' || executionId === null) return [];
    const execution = byId.get(executionId);
    return [
      {
        executionId,
        summary: execution?.summary ?? item.input,
        entityIds: execution ? executionEntityIds(execution) : [],
      },
    ];
  });
  const advice = ADVICE[category];
  const lastModelStep = run.steps.at(-1);
  const operation = step
    ? `${step.name}${step.input ? `: ${step.input}` : ''}`
    : run.error
      ? MODEL_CALL_CODES.has(run.error.code)
        ? 'Model call'
        : `After ${lastModelStep ? `“${lastModelStep.name}”` : 'starting'}`
      : basis.kind === 'nothing_recorded'
        ? 'Not recorded'
        : 'The employee’s final reply';
  // Recorded words, or a plain statement that there are none: never a made-up reason.
  const recorded = run.error ? run.error.message : step?.outcome;
  const what =
    recorded === undefined
      ? basis.kind === 'nothing_recorded'
        ? 'The run is recorded as failed, without an error.'
        : 'The employee stopped before its plan was finished.'
      : recorded.trim() || 'No description was recorded.';
  const retry: RetryAdvice =
    run.origin !== 'instruction'
      ? { kind: 'none', safe: false, note: 'Only assignments can be continued.' }
      : advice.retry;
  return {
    category,
    label: FAILURE_LABELS[category],
    basis,
    what,
    operation,
    succeeded,
    pending: run.pendingExecutionIds.length,
    retry,
    next: advice.next,
  };
}

/* ───────────────────────── The office ───────────────────────── */

/** What an AI employee is doing right now, for the office and roster (Phase 2.6). */
export type AgentPresence = 'running' | 'waiting_for_approval' | 'blocked' | 'unavailable' | null;

/**
 * From the run store and the access profile only: a run in progress → running;
 * waiting for the founder → waiting_for_approval; access suspended →
 * unavailable; otherwise null (task status decides, as before).
 */
export function deriveAgentPresence(
  employeeId: string,
  runs: readonly Pick<Run, 'employeeId' | 'status'>[],
  access: Pick<AccessProfile, 'status'> | undefined,
  /** Phase 2.7: an open coordinated assignment of theirs is blocked or needs the founder. */
  blockedAssignment = false,
): AgentPresence {
  const active = runs.find(
    (run) => run.employeeId === employeeId && !isTerminalRunStatus(run.status),
  );
  if (active) return active.status === 'waiting_for_approval' ? 'waiting_for_approval' : 'running';
  if (access?.status === 'suspended') return 'unavailable';
  if (blockedAssignment) return 'blocked';
  return null;
}

/** Plan steps left to do (not finished), for "n of m" displays. */
export const stepsRemaining = (run: Pick<Run, 'plan'>): number =>
  (run.plan?.steps ?? []).filter((step) => !isTerminalStepStatus(step.status)).length;
