import type { EmployeeId, OrganizationId, RunId } from '../ids';
import { isTerminalRunStatus, type Run, type RunStatus } from '../types/run';

/*
 * Usage records (Phase 2.8): what a billing or quota system would meter,
 * derived from the run history that already exists. No prices are invented:
 * tokens are what the provider reported, cost is the provider's figure or null.
 * Nothing is charged; there is no billing integration.
 */

export interface UsageRecord {
  /** One per run: re-deriving never double counts (cloud: unique key). */
  readonly idempotencyKey: string;
  readonly organizationId: OrganizationId;
  readonly runId: RunId;
  readonly employeeId: EmployeeId;
  readonly providerId: string | null;
  readonly model: string;
  readonly status: RunStatus;
  /** Failed, cancelled and timed-out runs still used tokens; flagged, not hidden. */
  readonly unsuccessful: boolean;
  readonly modelCalls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** As reported by the provider; null when it reports none. Never estimated. */
  readonly costUsd: number | null;
  readonly endedAt: string;
}

/** Finished runs only: an active run's usage is still growing. */
export function usageRecords(organizationId: OrganizationId, runs: readonly Run[]): UsageRecord[] {
  return runs
    .filter((run) => isTerminalRunStatus(run.status))
    .map((run) => ({
      idempotencyKey: `${organizationId}:usage:${run.id}`,
      organizationId,
      runId: run.id,
      employeeId: run.employeeId,
      providerId: run.providerId,
      model: run.model,
      status: run.status,
      unsuccessful: run.status !== 'completed',
      modelCalls: run.iterations,
      inputTokens: run.usage.inputTokens,
      outputTokens: run.usage.outputTokens,
      costUsd: run.usage.costUsd,
      endedAt: run.endedAt ?? run.updatedAt,
    }));
}

export interface UsageSummary {
  readonly runs: number;
  readonly unsuccessfulRuns: number;
  readonly modelCalls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Sum of reported costs; `costComplete` false when some run reported none. */
  readonly reportedCostUsd: number;
  readonly costComplete: boolean;
}

export function summarizeUsage(records: readonly UsageRecord[]): UsageSummary {
  return records.reduce<UsageSummary>(
    (sum, record) => ({
      runs: sum.runs + 1,
      unsuccessfulRuns: sum.unsuccessfulRuns + (record.unsuccessful ? 1 : 0),
      modelCalls: sum.modelCalls + record.modelCalls,
      inputTokens: sum.inputTokens + record.inputTokens,
      outputTokens: sum.outputTokens + record.outputTokens,
      reportedCostUsd: sum.reportedCostUsd + (record.costUsd ?? 0),
      costComplete: sum.costComplete && record.costUsd !== null,
    }),
    {
      runs: 0,
      unsuccessfulRuns: 0,
      modelCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      reportedCostUsd: 0,
      costComplete: true,
    },
  );
}
