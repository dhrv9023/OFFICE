import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { EMP } from '@/test/factories';
import { insertPopulatedOrganization, populatedWorkspace } from './fixtures';
import { randomToken } from './jobHelpers';
import { localStack } from './localStack';
import { realUser, type RealUser } from './realUsers';

/*
 * Phase 2.9 G3 concurrency and races, with SEPARATE DATABASE SESSIONS (one pg
 * connection per worker, each `SET ROLE app_worker`, autocommit) against COMMITTED
 * fixtures. Fixtures are created by the migration role and purged at the end (the
 * audit tables allow DELETE only to that role, for exactly this kind of purge).
 * Run: npm run supabase:start && npm run test:db
 */

const WORKERS = 8;

function defined<T>(value: T | null | undefined, what = 'value'): T {
  if (value === null || value === undefined) throw new Error(`Missing ${what}`);
  return value;
}
let admin: pg.Client;
const workers: pg.Client[] = [];
let api: pg.Client;
let owner: RealUser;
const orgs: string[] = [];
const executors: { id: string; secret: string }[] = [];
let seq = 0;

const connectAs = async (role: string) => {
  const c = new pg.Client({ connectionString: localStack().dbUrl });
  await c.connect();
  await c.query(`set role ${role}`);
  return c;
};

async function purge() {
  if (orgs.length === 0) return;
  await admin.query('begin');
  await admin.query(`delete from app_private.job_events where organization_id = any ($1)`, [orgs]);
  await admin.query(`delete from app_private.claim_attempt_failures where executor_id = any ($1)`, [
    executors.map((e) => e.id),
  ]);
  await admin.query(`delete from app_private.jobs where organization_id = any ($1)`, [orgs]);
  await admin.query(
    `delete from app_private.organization_job_limits where organization_id = any ($1)`,
    [orgs],
  );
  await admin.query(`delete from app_private.executors where id = any ($1)`, [
    executors.map((e) => e.id),
  ]);
  const tables = await admin.query<{ t: string }>(
    `select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'app' and c.relkind = 'r' and c.relname not in ('organizations', 'memberships', 'profiles')`,
  );
  for (const { t } of tables.rows)
    await admin.query(`delete from app.${t} where organization_id = any ($1)`, [orgs]);
  await admin.query(`update app.organizations set status = 'deleted' where id = any ($1)`, [orgs]);
  await admin.query(`delete from app.memberships where organization_id = any ($1)`, [orgs]);
  await admin.query(`delete from app.organizations where id = any ($1)`, [orgs]);
  await admin.query('commit');
}

async function newOrganization(suffix: string) {
  const state = populatedWorkspace(`${suffix}${String(Date.now())}`);
  await admin.query('begin');
  await insertPopulatedOrganization(admin, state, owner.id);
  await admin.query('commit');
  orgs.push(state.organization.id);
  return { id: state.organization.id, employees: Object.keys(state.employees) };
}

/** Operator fixture: a committed job (and its run) in `status` 'completed' ready to finish. */
async function addJob(org: string, employee: string, runStatus = 'completed') {
  seq += 1;
  const runId = `run_cc_${String(seq)}_${String(Date.now())}`;
  const jobId = `job_cc_${String(seq)}_${String(Date.now())}`;
  await admin.query(
    `insert into app.runs (organization_id, id, employee_id, version, status, body) values ($1, $2, $3, 1, $4, $5::jsonb)`,
    [
      org,
      runId,
      employee,
      runStatus,
      JSON.stringify({ id: runId, employeeId: employee, status: runStatus }),
    ],
  );
  await admin.query(
    `insert into app_private.jobs (organization_id, id, run_id, employee_id, requires, idempotency_key)
     values ($1, $2, $3, $4, '{provider:byok,tools:workspace}', $3)`,
    [org, jobId, runId, employee],
  );
  return jobId;
}

async function claimOn(c: pg.Client, e: { id: string; secret: string }) {
  const r = await c.query(`select * from worker_api.claim_job($1, $2)`, [e.id, e.secret]);
  return r.rows[0] as {
    outcome: string;
    job: string | null;
    generation: string | null;
    token: string | null;
  };
}

async function call(c: pg.Client, sql: string, params: unknown[]) {
  try {
    const r = await c.query(sql, params);
    return { ok: true as const, rows: r.rows as Record<string, unknown>[] };
  } catch (error) {
    return { ok: false as const, code: (error as { code?: string }).code ?? '?' };
  }
}

async function cancelViaApi(org: string, jobId: string) {
  await api.query('begin');
  try {
    await api.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify(owner.claims),
    ]);
    await api.query('set local role app_api');
    const r = await api.query<{ r: string }>(`select api_private.request_cancel($1, $2) as r`, [
      org,
      jobId,
    ]);
    await api.query('commit');
    return defined(r.rows[0]).r;
  } catch (error) {
    await api.query('rollback');
    return `error:${(error as { code?: string }).code ?? '?'}`;
  }
}

beforeAll(async () => {
  admin = new pg.Client({ connectionString: localStack().dbUrl });
  await admin.connect();
  owner = await realUser('ccOwner');
  for (let i = 0; i < WORKERS; i += 1) {
    workers.push(await connectAs('app_worker'));
    const secret = randomToken();
    const id = `exe_cc_${String(i)}_${String(Date.now())}`;
    await admin.query(
      `insert into app_private.executors (id, kind, capabilities, secret_hash, max_claims_per_minute)
       values ($1, 'cloud_worker', '{provider:byok,tools:workspace}', extensions.digest(decode($2, 'hex'), 'sha256'), 600)`,
      [id, secret],
    );
    executors.push({ id, secret });
  }
  api = new pg.Client({ connectionString: localStack().dbUrl });
  await api.connect();
}, 120_000);

afterAll(async () => {
  await purge();
  for (const c of [...workers, api, admin]) await c.end();
}, 120_000);

describe('G3 concurrency (separate sessions, committed data)', () => {
  it('C1: 8 concurrent workers claim 200 jobs: every job exactly once, one lease per generation', async () => {
    const created: string[] = [];
    for (let o = 0; o < 10; o += 1) {
      const org = await newOrganization(`c1x${String(o)}`);
      for (let j = 0; j < 20; j += 1)
        created.push(await addJob(org.id, defined(org.employees[j % org.employees.length])));
    }
    const received: { job: string; generation: string; worker: number }[] = [];
    await Promise.all(
      workers.map(async (c, w) => {
        let idle = 0;
        while (idle < 40) {
          const r = await claimOn(c, executors[w] as { id: string; secret: string });
          if (r.outcome !== 'claimed' || !r.job || !r.token || !r.generation) {
            idle += 1;
            await new Promise((resolve) => setTimeout(resolve, 5));
            continue;
          }
          idle = 0;
          received.push({ job: r.job, generation: r.generation, worker: w });
          const hb = await call(c, `select * from worker_api.heartbeat($1, $2, $3)`, [
            r.job,
            r.token,
            r.generation,
          ]);
          expect(hb.ok).toBe(true);
          const done = await call(
            c,
            `select worker_api.submit_result($1, $2, $3, 'completed', $1, 1, 'ok', null, null)`,
            [r.job, r.token, r.generation],
          );
          expect(done.ok).toBe(true);
        }
      }),
    );
    const jobs = new Set(received.map((r) => r.job));
    expect(received).toHaveLength(200);
    expect(jobs.size).toBe(200);
    const states = await admin.query(
      `select status, count(*)::int as n from app_private.jobs where id = any ($1) group by status`,
      [created],
    );
    expect(states.rows).toEqual([{ status: 'completed', n: 200 }]);
    const perJob = await admin.query<{ most: number }>(
      `select max(n)::int as most from (select job_id, count(*) as n from app_private.job_events
        where job_id = any ($1) and event = 'claimed' group by job_id) x`,
      [created],
    );
    expect(perJob.rows[0]?.most).toBe(1);
  }, 180_000);

  it('C3: 8 simultaneous claimers never exceed the organization limit of 2 executing jobs', async () => {
    const org = await newOrganization('c3x');
    // 5 jobs for 5 distinct employees (the seed has 5), against a limit of 2.
    expect(org.employees.length).toBeGreaterThanOrEqual(5);
    for (let j = 0; j < 5; j += 1) await addJob(org.id, defined(org.employees[j]));
    const results = await Promise.all(
      workers.map((c, w) => claimOn(c, executors[w] as { id: string; secret: string })),
    );
    expect(results.filter((r) => r.outcome === 'claimed')).toHaveLength(2);
    const active = await admin.query<{ n: number }>(
      `select count(*)::int as n from app_private.jobs where organization_id = $1 and status in ('claimed','running')`,
      [org.id],
    );
    expect(active.rows[0]?.n).toBe(2);
  }, 60_000);

  it('C4: one executing job per employee under simultaneous claims', async () => {
    const org = await newOrganization('c4x');
    await admin.query(
      `insert into app_private.organization_job_limits (organization_id, max_concurrent) values ($1, 10)`,
      [org.id],
    );
    await addJob(org.id, EMP.alex);
    await addJob(org.id, EMP.alex);
    const results = await Promise.all(
      workers.map((c, w) => claimOn(c, executors[w] as { id: string; secret: string })),
    );
    expect(results.filter((r) => r.outcome === 'claimed')).toHaveLength(1);
  }, 60_000);

  it('R6: lease replacement race: a stale heartbeat and a reclaim never both win (10 rounds)', async () => {
    const org = await newOrganization('r6x');
    await admin.query(
      `insert into app_private.organization_job_limits (organization_id, max_concurrent) values ($1, 10)`,
      [org.id],
    );
    const violations: string[] = [];
    for (let round = 0; round < 10; round += 1) {
      const jobId = await addJob(org.id, defined(org.employees[round % org.employees.length]));
      const w0 = defined(workers[0]);
      const w1 = defined(workers[1]);
      let first = await claimOn(w0, executors[0] as { id: string; secret: string });
      while (first.job !== jobId && first.outcome === 'claimed')
        first = await claimOn(w0, executors[0] as { id: string; secret: string });
      await call(w0, `select * from worker_api.heartbeat($1, $2, $3)`, [
        jobId,
        first.token,
        first.generation,
      ]);
      await admin.query(
        `update app_private.jobs set lease_expires_at = clock_timestamp() + interval '30 milliseconds' where id = $1`,
        [jobId],
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
      const [beat, reclaim] = await Promise.all([
        call(w0, `select * from worker_api.heartbeat($1, $2, $3)`, [
          jobId,
          first.token,
          first.generation,
        ]),
        claimOn(w1, executors[1] as { id: string; secret: string }),
      ]);
      const row = (
        await admin.query<{ status: string; g: number }>(
          `select status, lease_generation::int as g from app_private.jobs where id = $1`,
          [jobId],
        )
      ).rows[0];
      // Either the heartbeat landed in time (job still running at the same generation),
      // or the lease expired: then the heartbeat must have failed.
      if (beat.ok && row?.status !== 'running')
        violations.push(`round ${String(round)}: heartbeat ok but job ${String(row?.status)}`);
      if (reclaim.outcome === 'claimed' && reclaim.job === jobId && beat.ok)
        violations.push(`round ${String(round)}: both held the lease`);
      await admin.query(
        `update app_private.jobs set status = 'cancelled', lease_token_hash = null, lease_executor_id = null, lease_expires_at = null, finished_at = now() where id = $1 and status <> 'cancelled'`,
        [jobId],
      );
    }
    expect(violations).toEqual([]);
  }, 120_000);

  it('R7: cancellation racing completion never leaves a job completed after a cancel request (10 rounds)', async () => {
    const org = await newOrganization('r7x');
    await admin.query(
      `insert into app_private.organization_job_limits (organization_id, max_concurrent) values ($1, 10)`,
      [org.id],
    );
    const outcomes: string[] = [];
    for (let round = 0; round < 10; round += 1) {
      const jobId = await addJob(org.id, defined(org.employees[round % org.employees.length]));
      const w = defined(workers[2]);
      let lease = await claimOn(w, executors[2] as { id: string; secret: string });
      while (lease.job !== jobId && lease.outcome === 'claimed')
        lease = await claimOn(w, executors[2] as { id: string; secret: string });
      await call(w, `select * from worker_api.heartbeat($1, $2, $3)`, [
        jobId,
        lease.token,
        lease.generation,
      ]);
      // Alternate which side is delayed so both orderings really occur.
      const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const [cancel, submit] = await Promise.all([
        (async () => {
          if (round % 2 === 1) await delay(15);
          return cancelViaApi(org.id, jobId);
        })(),
        (async () => {
          if (round % 2 === 0) await delay(15);
          return call(
            w,
            `select worker_api.submit_result($1, $2, $3, 'completed', 'k', 1, 'ok', null, null) as r`,
            [jobId, lease.token, lease.generation],
          );
        })(),
      ]);
      const row = defined(
        (
          await admin.query<{ status: string; cancel_requested_at: Date | null }>(
            `select status, cancel_requested_at from app_private.jobs where id = $1`,
            [jobId],
          )
        ).rows[0],
      );
      outcomes.push(`${cancel}/${submit.ok ? 'submitted' : submit.code}/${row.status}`);
      expect(row.status === 'completed' && row.cancel_requested_at !== null).toBe(false);
      if (row.status === 'running') {
        // The cancel won: the worker may now only finish as cancelled.
        await admin.query(
          `update app.runs set status = 'cancelled', body = jsonb_set(body, '{status}', '"cancelled"') where organization_id = $1 and id = (select run_id from app_private.jobs where id = $2)`,
          [org.id, jobId],
        );
        const fin = await call(
          w,
          `select worker_api.submit_result($1, $2, $3, 'cancelled', 'k2', 1, 'stopped', null, null) as r`,
          [jobId, lease.token, lease.generation],
        );
        expect(fin.ok).toBe(true);
      }
    }
    console.log(`[G3] R7 race outcomes (cancel/submit/final): ${outcomes.join(' | ')}`);
    // Both orderings must have been exercised for the test to mean anything.
    expect(outcomes.some((o) => o.endsWith('/completed'))).toBe(true);
    expect(outcomes.some((o) => o.startsWith('cancel_requested/'))).toBe(true);
  }, 120_000);
});
