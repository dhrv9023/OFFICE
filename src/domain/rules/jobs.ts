import type { EmployeeId, OrganizationId, RunId } from '../ids';
import { err, ok, type Result } from '../result';
import type { RunUsage } from '../types/run';

/*
 * The hybrid execution contract (Phase 2.8): ONE set of rules for every
 * executor (a cloud worker, the founder's local agent, a browser tab) that
 * takes an AI employee's run and executes it. Pure functions over a job record;
 * whoever stores the job (the database in Phase 2.9, in a transaction) applies
 * them. No network, no queue service here: this is the contract they must keep.
 *
 * What an executor may do is limited the same way for all kinds:
 *   - it acts for exactly one organization (its identity is bound to it);
 *   - it can only take a job it has the capability for (a cloud worker without
 *     the local provider cannot take a job that must run on the founder's machine);
 *   - it holds a job only through a lease (token + expiry) it must renew by
 *     heartbeat; a lapsed lease is reclaimed and its holder's later submissions
 *     are refused (no split brain);
 *   - results are idempotent (resubmitting the same result is a no-op; a
 *     different result for a finished job is refused);
 *   - cancellation is cooperative: the founder's request is delivered on the
 *     next heartbeat, and a queued job is cancelled at once;
 *   - an executor never writes workspace data directly: every action the
 *     employee proposes goes through the same command gateway (authorization
 *     layers 1–5, approval floor, tenant boundary) as a local run does.
 */

export const EXECUTOR_KINDS = ['cloud_worker', 'local_agent', 'browser_tab'] as const;
export type ExecutorKind = (typeof EXECUTOR_KINDS)[number];

/** What an executor can run: which provider class, which tools. */
export const EXECUTOR_CAPABILITIES = [
  'provider:managed',
  'provider:byok',
  'provider:local',
  'tools:workspace',
] as const;
export type ExecutorCapability = (typeof EXECUTOR_CAPABILITIES)[number];

/**
 * A registered executor. Cloud: issued by the server when a device is paired or
 * a worker starts, with a credential the server verifies on every call; the
 * client never asserts its own organization.
 */
export interface ExecutorIdentity {
  readonly kind: ExecutorKind;
  readonly id: string;
  readonly organizationId: OrganizationId;
  readonly capabilities: readonly ExecutorCapability[];
}

export type JobId = `job_${string}`;

export const JOB_STATUSES = [
  'queued',
  'leased',
  'cancel_requested',
  'completed',
  'failed',
  'cancelled',
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export interface JobLease {
  readonly executorId: string;
  readonly executorKind: ExecutorKind;
  /** Opaque, unique per claim: a reclaimed job gets a new token. */
  readonly token: string;
  readonly acquiredAt: string;
  readonly heartbeatAt: string;
  readonly expiresAt: string;
}

export interface JobResult {
  /** Chosen by the executor once per result; resubmission reuses it. */
  readonly idempotencyKey: string;
  readonly outcome: 'completed' | 'failed' | 'cancelled';
  readonly summary: string;
  /** As the provider reported it (Phase 2.8 usage records derive from it). */
  readonly usage: RunUsage;
}

export interface ExecutionJob {
  readonly id: JobId;
  readonly organizationId: OrganizationId;
  readonly kind: 'agent_run';
  readonly runId: RunId;
  readonly employeeId: EmployeeId;
  /** The capabilities an executor must have to take it. */
  readonly requires: readonly ExecutorCapability[];
  /** Enqueueing the same work twice yields the same job (e.g. `${runId}`). */
  readonly idempotencyKey: string;
  readonly status: JobStatus;
  /** Claims so far (a lapsed lease counts). */
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly lease: JobLease | null;
  readonly result: JobResult | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type JobError =
  | { readonly code: 'wrong_organization'; readonly message: string }
  | { readonly code: 'missing_capability'; readonly message: string }
  | { readonly code: 'not_claimable'; readonly message: string }
  | { readonly code: 'not_lease_holder'; readonly message: string }
  | { readonly code: 'lease_expired'; readonly message: string }
  | { readonly code: 'conflicting_result'; readonly message: string }
  | { readonly code: 'invalid_transition'; readonly message: string };

export type JobOutcome<T = ExecutionJob> = Result<T, JobError>;

const plus = (at: string, ms: number) => new Date(Date.parse(at) + ms).toISOString();
const expired = (lease: JobLease, now: string) => Date.parse(now) >= Date.parse(lease.expiresAt);

export const isTerminalJob = (job: Pick<ExecutionJob, 'status'>): boolean =>
  job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled';

export function createJob(input: {
  readonly id: JobId;
  readonly organizationId: OrganizationId;
  readonly runId: RunId;
  readonly employeeId: EmployeeId;
  readonly requires: readonly ExecutorCapability[];
  readonly maxAttempts?: number;
  readonly now: string;
}): ExecutionJob {
  return {
    id: input.id,
    organizationId: input.organizationId,
    kind: 'agent_run',
    runId: input.runId,
    employeeId: input.employeeId,
    requires: input.requires,
    idempotencyKey: input.runId,
    status: 'queued',
    attempts: 0,
    maxAttempts: input.maxAttempts ?? 3,
    lease: null,
    result: null,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

/**
 * The check every executor operation starts with, for every executor kind: the
 * job belongs to the executor's organization, and the executor can run it.
 */
export function checkExecutor(
  job: ExecutionJob,
  executor: ExecutorIdentity,
): Result<null, JobError> {
  if (executor.organizationId !== job.organizationId) {
    return err({
      code: 'wrong_organization',
      message: 'This job belongs to another organization.',
    });
  }
  const missing = job.requires.filter((need) => !executor.capabilities.includes(need));
  if (missing.length > 0) {
    return err({
      code: 'missing_capability',
      message: `This executor cannot run the job (needs ${missing.join(', ')}).`,
    });
  }
  return ok(null);
}

/** The lease holder check for heartbeat and result submission. */
function checkHolder(
  job: ExecutionJob,
  executor: ExecutorIdentity,
  token: string,
  now: string,
): Result<JobLease, JobError> {
  const allowed = checkExecutor(job, executor);
  if (!allowed.ok) return allowed;
  const lease = job.lease;
  if (lease?.executorId !== executor.id || lease.token !== token) {
    return err({ code: 'not_lease_holder', message: 'This executor does not hold the job.' });
  }
  if (expired(lease, now)) {
    return err({ code: 'lease_expired', message: 'The lease lapsed; the job may be reassigned.' });
  }
  return ok(lease);
}

/**
 * Lapsed leases go back to the queue (or fail, after the last attempt). Run by
 * the server's sweeper, and before every claim, so expiry needs no timer.
 */
export function reclaimExpired(job: ExecutionJob, now: string): ExecutionJob {
  if (!job.lease || !expired(job.lease, now) || isTerminalJob(job)) return job;
  if (job.status === 'cancel_requested') {
    return { ...job, status: 'cancelled', lease: null, updatedAt: now };
  }
  return job.attempts >= job.maxAttempts
    ? { ...job, status: 'failed', lease: null, updatedAt: now }
    : { ...job, status: 'queued', lease: null, updatedAt: now };
}

export function claimJob(
  current: ExecutionJob,
  executor: ExecutorIdentity,
  token: string,
  now: string,
  leaseMs: number,
): JobOutcome {
  const allowed = checkExecutor(current, executor);
  if (!allowed.ok) return allowed;
  const job = reclaimExpired(current, now);
  if (job.status !== 'queued') {
    return err({ code: 'not_claimable', message: `The job is ${job.status}.` });
  }
  return ok({
    ...job,
    status: 'leased',
    attempts: job.attempts + 1,
    lease: {
      executorId: executor.id,
      executorKind: executor.kind,
      token,
      acquiredAt: now,
      heartbeatAt: now,
      expiresAt: plus(now, leaseMs),
    },
    updatedAt: now,
  });
}

/** Renews the lease. `cancel` tells the executor to stop (the founder asked). */
export function heartbeat(
  job: ExecutionJob,
  executor: ExecutorIdentity,
  token: string,
  now: string,
  leaseMs: number,
): JobOutcome<{ readonly job: ExecutionJob; readonly cancel: boolean }> {
  const held = checkHolder(job, executor, token, now);
  if (!held.ok) return held;
  return ok({
    job: {
      ...job,
      lease: { ...held.value, heartbeatAt: now, expiresAt: plus(now, leaseMs) },
      updatedAt: now,
    },
    cancel: job.status === 'cancel_requested',
  });
}

/** The founder cancels: a queued job at once; a running one at its next heartbeat. */
export function requestCancel(job: ExecutionJob, now: string): JobOutcome {
  if (isTerminalJob(job)) return ok(job);
  if (job.status === 'queued') return ok({ ...job, status: 'cancelled', updatedAt: now });
  return ok({ ...job, status: 'cancel_requested', updatedAt: now });
}

/**
 * Records the executor's result. Idempotent: the same result again (same
 * idempotency key) is accepted as a duplicate without change; a different one
 * for a finished job is refused. A job whose cancellation was requested can
 * only end as cancelled.
 */
export function submitResult(
  job: ExecutionJob,
  executor: ExecutorIdentity,
  token: string,
  result: JobResult,
  now: string,
): JobOutcome<{ readonly job: ExecutionJob; readonly duplicate: boolean }> {
  if (isTerminalJob(job) && job.result) {
    const allowed = checkExecutor(job, executor);
    if (!allowed.ok) return allowed;
    if (job.result.idempotencyKey === result.idempotencyKey) return ok({ job, duplicate: true });
    return err({ code: 'conflicting_result', message: 'The job already has another result.' });
  }
  const held = checkHolder(job, executor, token, now);
  if (!held.ok) return held;
  if (job.status === 'cancel_requested' && result.outcome !== 'cancelled') {
    return err({
      code: 'invalid_transition',
      message: 'The founder cancelled this job; it can only end as cancelled.',
    });
  }
  return ok({
    job: { ...job, status: result.outcome, result, lease: null, updatedAt: now },
    duplicate: false,
  });
}
