import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import type { RealUser } from './realUsers';

/*
 * Phase 2.9 G3 test helpers. Every call runs AS A REAL ROLE (`SET LOCAL ROLE`) inside a
 * savepoint: on success the savepoint is released (effects stay in the caller's
 * transaction), on failure it is rolled back and the SQLSTATE returned. Fixtures that
 * only an operator could create (executors, runs, clock manipulation) are written as
 * the migration role, and say so.
 */

export type Outcome<T> = { ok: true; rows: T[] } | { ok: false; code: string; message: string };

export async function as<T = Record<string, unknown>>(
  client: pg.Client,
  role: 'app_worker' | 'app_api' | 'anon' | 'authenticated' | 'service_role' | 'lease_owner',
  sql: string,
  params: unknown[] = [],
  claims: RealUser['claims'] | null = null,
): Promise<Outcome<T>> {
  await client.query('savepoint call');
  try {
    if (claims) {
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify(claims),
      ]);
    }
    await client.query(`set local role ${role}`);
    const result = await client.query(sql, params);
    await client.query('release savepoint call');
    await client.query('reset role');
    await client.query(`select set_config('request.jwt.claims', '', true)`);
    return { ok: true, rows: result.rows as T[] };
  } catch (error) {
    await client.query('rollback to savepoint call');
    const { code = '?', message = '' } = error as { code?: string; message?: string };
    return { ok: false, code, message };
  }
}

export const codeOf = (outcome: Outcome<unknown>) => (outcome.ok ? 'ok' : outcome.code);

export interface Executor {
  readonly id: string;
  readonly secret: string;
}

/** Operator fixture: registers an executor (migration role). */
export async function createExecutor(
  client: pg.Client,
  id: string,
  options: {
    kind?: 'cloud_worker' | 'local_agent';
    capabilities?: string[];
    perMinute?: number;
  } = {},
): Promise<Executor> {
  const secret = randomBytes(32).toString('hex');
  await client.query(
    `insert into app_private.executors (id, kind, capabilities, secret_hash, max_claims_per_minute)
     values ($1, $2, $3, extensions.digest(decode($4, 'hex'), 'sha256'), $5)`,
    [
      id,
      options.kind ?? 'cloud_worker',
      options.capabilities ?? ['provider:byok', 'tools:workspace'],
      secret,
      options.perMinute ?? 30,
    ],
  );
  return { id, secret };
}

/** Operator fixture: a durable run record (version 1). */
export async function insertRun(
  client: pg.Client,
  organizationId: string,
  runId: string,
  employeeId: string,
  status = 'preparing',
) {
  await client.query(
    `insert into app.runs (organization_id, id, employee_id, version, status, body)
     values ($1, $2, $3, 1, $4, $5::jsonb)`,
    [organizationId, runId, employeeId, status, JSON.stringify({ id: runId, employeeId, status })],
  );
}

/** The API (app_api with a real verified user's claims) enqueues a run's job. */
export function enqueue(
  client: pg.Client,
  user: RealUser,
  organizationId: string,
  jobId: string,
  runId: string,
  priority = 0,
  requires: string[] = ['provider:byok', 'tools:workspace'],
) {
  return as<{ enqueue_run_job: string }>(
    client,
    'app_api',
    `select api_private.enqueue_run_job($1, $2, $3, $4::smallint, $5::text[])`,
    [organizationId, jobId, runId, priority, requires],
    user.claims,
  );
}

export interface Lease {
  readonly job: string;
  readonly token: string;
  readonly generation: number;
}

export async function claim(client: pg.Client, executor: Executor) {
  const result = await as<{
    outcome: string;
    job: string | null;
    generation: string | null;
    token: string | null;
  }>(client, 'app_worker', `select * from worker_api.claim_job($1, $2)`, [
    executor.id,
    executor.secret,
  ]);
  if (!result.ok) return { outcome: `error:${result.code}`, lease: null };
  const row = result.rows[0];
  if (row?.outcome !== 'claimed' || !row.job || !row.token || !row.generation) {
    return { outcome: row?.outcome ?? 'none', lease: null };
  }
  return {
    outcome: 'claimed',
    lease: { job: row.job, token: row.token, generation: Number(row.generation) } as Lease,
  };
}

export const worker = {
  heartbeat: (c: pg.Client, l: Lease) =>
    as(c, 'app_worker', `select * from worker_api.heartbeat($1, $2, $3)`, [
      l.job,
      l.token,
      l.generation,
    ]),
  status: (c: pg.Client, l: Lease) =>
    as(c, 'app_worker', `select * from worker_api.lease_status($1, $2, $3)`, [
      l.job,
      l.token,
      l.generation,
    ]),
  context: (c: pg.Client, l: Lease) =>
    as<{ load_context: Record<string, unknown> }>(
      c,
      'app_worker',
      `select worker_api.load_context($1, $2, $3)`,
      [l.job, l.token, l.generation],
    ),
  recordRun: (c: pg.Client, l: Lease, run: object, expected: number) =>
    as<{ record_run: string }>(
      c,
      'app_worker',
      `select worker_api.record_run($1, $2, $3, $4::jsonb, $5)`,
      [l.job, l.token, l.generation, JSON.stringify(run), expected],
    ),
  pause: (c: pg.Client, l: Lease, finalVersion: number) =>
    as(c, 'app_worker', `select worker_api.pause_for_approval($1, $2, $3, $4) as r`, [
      l.job,
      l.token,
      l.generation,
      finalVersion,
    ]),
  submit: (
    c: pg.Client,
    l: Lease,
    outcome: string,
    key: string,
    finalVersion: number,
    summary = 'done',
    errorCode: string | null = null,
    errorMessage: string | null = null,
  ) =>
    as<{ r: string }>(
      c,
      'app_worker',
      `select worker_api.submit_result($1, $2, $3, $4, $5, $6, $7, $8, $9) as r`,
      [l.job, l.token, l.generation, outcome, key, finalVersion, summary, errorCode, errorMessage],
    ),
  release: (c: pg.Client, l: Lease, finalVersion: number) =>
    as<{ r: string }>(c, 'app_worker', `select worker_api.release_lease($1, $2, $3, $4) as r`, [
      l.job,
      l.token,
      l.generation,
      finalVersion,
    ]),
};

/** Operator view of a job (migration role; bypasses RLS). */
export async function jobRow(client: pg.Client, jobId: string) {
  const result = await client.query(`select * from app_private.jobs where id = $1`, [jobId]);
  return result.rows[0] as Record<string, unknown> | undefined;
}

/** Simulates the passage of time for a lease (operator fixture; the clock itself is never mocked). */
export async function expireLease(client: pg.Client, jobId: string) {
  await client.query(
    `update app_private.jobs set lease_expires_at = clock_timestamp() - interval '1 second' where id = $1`,
    [jobId],
  );
}

export async function makeAvailableNow(client: pg.Client, jobId: string) {
  await client.query(
    `update app_private.jobs set available_at = clock_timestamp() - interval '1 second' where id = $1`,
    [jobId],
  );
}

export const randomToken = () => randomBytes(32).toString('hex');
