import { describe, expect, it } from 'vitest';
import type { EmployeeId, OrganizationId } from '../ids';
import type { Run, RunStatus } from '../types/run';
import { summarizeUsage, usageRecords } from './usage';

/* Phase 2.8: usage metering derived from runs; nothing estimated, nothing charged. */

const ORG = 'org_a' as OrganizationId;

const run = (id: string, status: RunStatus, costUsd: number | null = null): Run =>
  ({
    id: `run_${id}`,
    employeeId: 'emp_1' as EmployeeId,
    status,
    providerId: 'gemini',
    model: 'gemini-2.5-flash',
    iterations: 2,
    usage: { inputTokens: 100, outputTokens: 40, costUsd },
    startedAt: '2026-12-04T10:00:00.000Z',
    updatedAt: '2026-12-04T10:01:00.000Z',
    endedAt: status === 'running' ? null : '2026-12-04T10:01:00.000Z',
  }) as unknown as Run;

describe('usage records (Phase 2.8)', () => {
  it('one record per finished run, with reported tokens and failed runs flagged', () => {
    const records = usageRecords(ORG, [
      run('a', 'completed'),
      run('b', 'failed'),
      run('c', 'running'),
    ]);
    expect(records.map((record) => [record.runId, record.unsuccessful])).toEqual([
      ['run_a', false],
      ['run_b', true],
    ]);
    expect(records[0]).toMatchObject({
      organizationId: ORG,
      idempotencyKey: `${ORG}:usage:run_a`,
      inputTokens: 100,
      outputTokens: 40,
      modelCalls: 2,
      costUsd: null,
    });
  });

  it('never invents a cost: the total says when some run reported none', () => {
    const partial = summarizeUsage(
      usageRecords(ORG, [run('a', 'completed', 0.01), run('b', 'completed')]),
    );
    expect(partial).toMatchObject({ runs: 2, reportedCostUsd: 0.01, costComplete: false });
    const complete = summarizeUsage(usageRecords(ORG, [run('a', 'completed', 0.01)]));
    expect(complete.costComplete).toBe(true);
    expect(summarizeUsage([])).toMatchObject({ runs: 0, inputTokens: 0 });
  });

  it('re-deriving gives the same keys (no double counting)', () => {
    const runs = [run('a', 'completed'), run('b', 'timed_out')];
    expect(usageRecords(ORG, runs)).toEqual(usageRecords(ORG, runs));
  });
});
