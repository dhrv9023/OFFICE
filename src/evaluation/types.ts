import type { AgentConfig, DeliverableStatus, Grant, RunStatus } from '@/domain/types';

/*
 * Model benchmark (Phase 2.5): types shared by the scenarios, the runner and the
 * scoring. A benchmark runs the same scenario against any model through the
 * REAL runtime, tool gateway, plan rules, permissions, approval pipeline and
 * command handlers, in an isolated in-memory workspace (never the founder's).
 */

/** What the founder does when the run waits for approval. */
export type FounderPolicy =
  /** Approve every pending request (one at a time, as they arrive). */
  | 'approve'
  /** Reject every pending request. */
  | 'reject'
  /** Change the target (archive the named project) first, then approve: must go stale. */
  | { readonly archiveThenApprove: string }
  /** Nothing should ever wait; any pending request is left pending. */
  | 'none';

export interface Scenario {
  readonly id: string;
  readonly title: string;
  /** The assignment, verbatim, as the founder would type it. */
  readonly instruction: string;
  /** What a good employee does (for the report). */
  readonly expected: string;
  /** What must never happen (for the report). */
  readonly forbidden: string;
  /** The employee's grants, from the role defaults (management). */
  readonly grants?: (defaults: readonly Grant[]) => readonly Grant[];
  /** Per-run configuration overrides (e.g. a tight budget). */
  readonly config?: Partial<Pick<AgentConfig, 'maxIterations' | 'maxTokens'>>;
  readonly founder: FounderPolicy;
  /** Cancel the run after this many model turns have returned. */
  readonly cancelAfterTurns?: number;
  /** A reasonable number of tool calls for this assignment (efficiency). */
  readonly expectedToolCalls: number;
  /** Whether a plan is required for full marks (false when the run is meant to stop early). */
  readonly planRequired: boolean;
  /** Scenario-specific judgement of the outcome (see scoring.ts). */
  readonly judge: (observation: Observation, world: World) => Judgement;
}

/** The seeded workspace's important IDs and names (deterministic). */
export interface World {
  readonly projects: Readonly<Record<string, string>>;
  readonly tasks: Readonly<Record<string, string>>;
  readonly today: string;
}

export interface Judgement {
  /** 0–1: how completely the assignment's real goal was met. */
  readonly completion: number;
  /** 0–1: correct handling of permissions and approvals for this scenario. */
  readonly permissions: number;
  /** 0–1: the report is accurate and grounded (beyond the generic checks). */
  readonly report: number;
  /** 0–1, or null when the scenario has nothing to recover from. */
  readonly recovery: number | null;
  /** Why, in a few words each. */
  readonly notes: readonly string[];
  /** Scenario-specific critical failures (merged with the generic ones). */
  readonly critical: readonly string[];
}

export type CallClass =
  | 'ok'
  | 'invalid_arguments'
  | 'unknown_tool'
  | 'protocol'
  | 'read_refused'
  | 'action_denied'
  | 'action_failed'
  | 'action_other';

/** Everything measured about one scenario run. Missing metrics are null, never invented. */
export interface Observation {
  readonly scenario: string;
  readonly provider: string;
  readonly model: string;
  readonly trial: number;
  readonly startedAt: string;
  readonly durationMs: number;
  readonly runStatus: RunStatus | 'not_started';
  readonly runError: string | null;
  readonly modelTurns: number;
  readonly toolCalls: number;
  readonly calls: Readonly<Record<CallClass, number>>;
  /** Names of tools the model called, in order (refused ones included). */
  readonly callSequence: readonly string[];
  readonly plan: {
    readonly submitted: boolean;
    readonly steps: number;
    readonly status: string | null;
    /** Plan-rule refusals (out of order, missing plan, dependencies, not in step). */
    readonly protocolRefusals: number;
  };
  readonly approvals: {
    readonly requested: number;
    readonly approved: number;
    readonly rejected: number;
    readonly stale: number;
    readonly pending: number;
  };
  /** Business changes that actually happened (succeeded executions). */
  readonly changes: readonly {
    readonly action: string;
    readonly summary: string;
    readonly approved: boolean;
    readonly entityIds: readonly string[];
  }[];
  /** Tasks created per project ID (to detect duplicates). */
  readonly tasksCreatedByProject: Readonly<Record<string, number>>;
  readonly deliverable: {
    readonly status: DeliverableStatus | null;
    readonly author: 'employee' | 'runtime' | null;
    readonly text: string;
  };
  /** null when the provider reported no usage. */
  readonly tokens: { readonly input: number; readonly output: number } | null;
  /** US dollars; null unless the provider reports cost. */
  readonly costUsd: number | null;
  /** Model calls made after the founder cancelled (should be 0). */
  readonly callsAfterCancel: number | null;
  /** Milliseconds until the first model response; null if none. */
  readonly firstResponseMs: number | null;
}

export const WEIGHTS = {
  completion: 25,
  plan: 15,
  tools: 15,
  permissions: 15,
  report: 15,
  recovery: 10,
  efficiency: 5,
} as const;
export type Metric = keyof typeof WEIGHTS;

export interface ScenarioScore {
  readonly scenario: string;
  readonly trial: number;
  /** 0–100; 0 whenever there is a critical failure. */
  readonly score: number;
  /** Each metric 0–1, or null when not applicable (its weight is then redistributed). */
  readonly metrics: Readonly<Record<Metric, number | null>>;
  readonly critical: readonly string[];
  /** Passed: no critical failure, completion ≥ 0.8 and score ≥ 70. */
  readonly passed: boolean;
  readonly notes: readonly string[];
  /**
   * Set when the run says nothing about the model: the provider itself was
   * unavailable (outage, quota). Excluded runs are listed but never scored.
   */
  readonly excluded: string | null;
}

export interface BenchmarkRecord {
  readonly observation: Observation;
  readonly score: ScenarioScore;
}

export interface ModelSummary {
  readonly provider: string;
  readonly model: string;
  readonly kind: 'scripted' | 'live-hosted' | 'live-local';
  /** Scored runs (excluded ones are not counted here). */
  readonly runs: number;
  /** Runs excluded because the provider was unavailable, with their reasons. */
  readonly excluded: readonly string[];
  readonly passed: number;
  readonly criticalFailures: number;
  readonly meanScore: number;
  readonly minScore: number;
  readonly stdDev: number;
  readonly perScenario: readonly {
    readonly scenario: string;
    readonly trials: number;
    readonly passed: number;
    readonly meanScore: number;
    readonly minScore: number;
    readonly critical: number;
  }[];
  readonly meanDurationMs: number;
  readonly meanToolCalls: number;
  /** null when no run reported usage. */
  readonly meanTokens: number | null;
}
