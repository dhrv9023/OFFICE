import { describe, expect, it } from 'vitest';
import type { OrganizationId } from '../ids';
import {
  claimJob,
  createJob,
  heartbeat,
  reclaimExpired,
  requestCancel,
  submitResult,
  type ExecutionJob,
  type ExecutorIdentity,
  type JobResult,
} from './jobs';

/*
 * Phase 2.8: the hybrid execution contract. The same functions govern every
 * executor kind; these tests run each scenario for a cloud worker and for the
 * founder's local agent and expect identical behaviour.
 */

const ORG = 'org_a' as OrganizationId;
const T0 = '2026-12-04T10:00:00.000Z';
const at = (seconds: number) => new Date(Date.parse(T0) + seconds * 1000).toISOString();
const LEASE = 30_000;

const job = (overrides: Partial<ExecutionJob> = {}): ExecutionJob => ({
  ...createJob({
    id: 'job_1',
    organizationId: ORG,
    runId: 'run_1',
    employeeId: 'emp_1',
    requires: ['tools:workspace'],
    now: T0,
  }),
  ...overrides,
});

const cloud: ExecutorIdentity = {
  kind: 'cloud_worker',
  id: 'worker-1',
  organizationId: ORG,
  capabilities: ['provider:managed', 'provider:byok', 'tools:workspace'],
};
const local: ExecutorIdentity = {
  kind: 'local_agent',
  id: 'device-1',
  organizationId: ORG,
  capabilities: ['provider:local', 'tools:workspace'],
};

const result = (key = 'res-1', outcome: JobResult['outcome'] = 'completed'): JobResult => ({
  idempotencyKey: key,
  outcome,
  summary: 'Done.',
  usage: { inputTokens: 10, outputTokens: 5, costUsd: null },
});

const leased = (executor: ExecutorIdentity, token = 'tok-1') => {
  const claimed = claimJob(job(), executor, token, T0, LEASE);
  if (!claimed.ok) throw new Error(claimed.error.message);
  return claimed.value;
};

describe.each([
  ['cloud worker', cloud],
  ['local agent', local],
])('one execution contract: %s', (_label, executor) => {
  it('claims a queued job of its organization with a lease', () => {
    const claimed = leased(executor);
    expect(claimed).toMatchObject({ status: 'leased', attempts: 1 });
    expect(claimed.lease).toMatchObject({
      executorId: executor.id,
      executorKind: executor.kind,
      expiresAt: at(30),
    });
  });

  it('cannot claim another organization’s job, whatever it claims to be', () => {
    const foreign = job({ organizationId: 'org_b' });
    expect(claimJob(foreign, executor, 't', T0, LEASE)).toMatchObject({
      ok: false,
      error: { code: 'wrong_organization' },
    });
  });

  it('cannot claim a job that is already leased', () => {
    const other = { ...executor, id: 'other' };
    expect(claimJob(leased(executor), other, 't2', at(1), LEASE)).toMatchObject({
      ok: false,
      error: { code: 'not_claimable' },
    });
  });

  it('heartbeats extend the lease; a lapsed lease is reclaimed and the old holder refused', () => {
    const claimed = leased(executor);
    const beat = heartbeat(claimed, executor, 'tok-1', at(20), LEASE);
    expect(beat.ok && beat.value.job.lease?.expiresAt).toBe(at(50));
    // No heartbeat: at 31 s the lease has lapsed.
    expect(heartbeat(claimed, executor, 'tok-1', at(31), LEASE)).toMatchObject({
      ok: false,
      error: { code: 'lease_expired' },
    });
    const other = { ...executor, id: 'other' };
    const reclaimed = claimJob(claimed, other, 'tok-2', at(31), LEASE);
    expect(reclaimed).toMatchObject({ ok: true, value: { attempts: 2 } });
    if (!reclaimed.ok) return;
    // The first holder's late result is refused: no split brain.
    expect(submitResult(reclaimed.value, executor, 'tok-1', result(), at(32))).toMatchObject({
      ok: false,
      error: { code: 'not_lease_holder' },
    });
  });

  it('results are idempotent; a different result for a finished job is refused', () => {
    const first = submitResult(leased(executor), executor, 'tok-1', result(), at(5));
    expect(first).toMatchObject({ ok: true, value: { duplicate: false } });
    if (!first.ok) return;
    expect(first.value.job).toMatchObject({ status: 'completed', lease: null });
    const again = submitResult(first.value.job, executor, 'tok-1', result(), at(6));
    expect(again).toMatchObject({ ok: true, value: { duplicate: true } });
    expect(again.ok && again.value.job).toBe(first.value.job);
    expect(
      submitResult(first.value.job, executor, 'tok-1', result('res-2', 'failed'), at(7)),
    ).toMatchObject({ ok: false, error: { code: 'conflicting_result' } });
  });

  it('cancellation: immediate when queued, delivered on the next heartbeat when running', () => {
    expect(requestCancel(job(), T0)).toMatchObject({ ok: true, value: { status: 'cancelled' } });
    const requested = requestCancel(leased(executor), at(1));
    if (!requested.ok) throw new Error('cancel');
    const beat = heartbeat(requested.value, executor, 'tok-1', at(2), LEASE);
    expect(beat).toMatchObject({ ok: true, value: { cancel: true } });
    expect(
      submitResult(requested.value, executor, 'tok-1', result('r', 'completed'), at(3)),
    ).toMatchObject({ ok: false, error: { code: 'invalid_transition' } });
    expect(
      submitResult(requested.value, executor, 'tok-1', result('r', 'cancelled'), at(3)),
    ).toMatchObject({ ok: true, value: { job: { status: 'cancelled' } } });
  });

  it('a job fails after its last attempt lapses; a cancelled one ends cancelled', () => {
    const last = { ...leased(executor), attempts: 3 };
    expect(reclaimExpired(last, at(31)).status).toBe('failed');
    expect(reclaimExpired({ ...last, status: 'cancel_requested' }, at(31)).status).toBe(
      'cancelled',
    );
    expect(reclaimExpired(leased(executor), at(31)).status).toBe('queued');
  });
});

describe('capabilities route work between cloud and local (Phase 2.8)', () => {
  it('a job that must use the local provider can only be taken by a local executor', () => {
    const localOnly = job({ requires: ['provider:local', 'tools:workspace'] });
    expect(claimJob(localOnly, cloud, 't', T0, LEASE)).toMatchObject({
      ok: false,
      error: { code: 'missing_capability' },
    });
    expect(claimJob(localOnly, local, 't', T0, LEASE).ok).toBe(true);
  });

  it('a job that needs a managed provider is not taken by the local agent', () => {
    const managed = job({ requires: ['provider:managed'] });
    expect(claimJob(managed, local, 't', T0, LEASE).ok).toBe(false);
    expect(claimJob(managed, cloud, 't', T0, LEASE).ok).toBe(true);
  });
});
