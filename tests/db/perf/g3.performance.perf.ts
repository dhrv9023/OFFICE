import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { claimOrganization } from '@/domain/rules/organization';
import { createSeedWorkspace } from '@/domain/seed';
import type { WorkspaceState } from '@/domain/types';
import { randomToken } from '../jobHelpers';
import { localStack } from '../localStack';
import { realUser } from '../realUsers';
import { insertWorkspace } from '../workspaceRows';

/*
 * Phase 2.9 G3 performance (LOCAL, lightweight). 10,000 queued jobs over 50
 * organizations; 8 worker sessions (SET ROLE app_worker); default organization limits
 * (2 executing, 200 claims/day). Executor rate limits are raised for the measurement
 * (fixture), since 30 claims/min/executor would make 10,000 claims take hours.
 * Correctness is ASSERTED (0 organization-limit violations, 0 forged leases accepted,
 * index plans). Latency is MEASURED and compared with the targets in the report.
 */

const ORGS = 50;
const JOBS_PER_ORG = 200;
const WORKERS = 8;
const RUN_SECONDS = 25;

let admin: pg.Client;
const orgIds: string[] = [];
const executors: { id: string; secret: string }[] = [];
const workers: pg.Client[] = [];

const pct = (values: number[], p: number) => {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return defined(sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]);
};
const round = (n: number) => Math.round(n * 100) / 100;

function defined<T>(value: T | null | undefined, what = 'value'): T {
  if (value === null || value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

beforeAll(async () => {
  admin = new pg.Client({ connectionString: localStack().dbUrl });
  await admin.connect();
  const owner = await realUser('perfOwner');
  const stamp = String(Date.now());
  for (let o = 0; o < ORGS; o += 1) {
    const claimed = claimOrganization(
      createSeedWorkspace(),
      () => `org_perf_${String(o)}_${stamp}`,
      '2026-12-05T00:00:00.000Z',
    );
    const state: WorkspaceState = {
      ...claimed,
      organization: { ...claimed.organization, slug: `perf-${String(o)}-${stamp}` },
    };
    await admin.query('begin');
    await insertWorkspace(admin, state, { ownerId: owner.id });
    await admin.query('commit');
    orgIds.push(state.organization.id);
    const employees = Object.keys(state.employees);
    await admin.query(
      `insert into app.runs (organization_id, id, employee_id, version, status, body)
       select $1, 'run_perf_' || g, ($2::text[])[1 + g % cardinality($2::text[])], 1, 'completed',
              jsonb_build_object('id', 'run_perf_' || g, 'employeeId', ($2::text[])[1 + g % cardinality($2::text[])], 'status', 'completed')
         from generate_series(1, $3) g`,
      [state.organization.id, employees, JOBS_PER_ORG],
    );
    await admin.query(
      `insert into app_private.jobs (organization_id, id, run_id, employee_id, requires, priority, idempotency_key)
       select $1, 'job_perf_' || $4 || '_' || g, 'run_perf_' || g, ($2::text[])[1 + g % cardinality($2::text[])],
              '{provider:byok,tools:workspace}', g % 11, 'run_perf_' || g
         from generate_series(1, $3) g`,
      [state.organization.id, employees, JOBS_PER_ORG, String(o)],
    );
  }
  for (let w = 0; w < WORKERS; w += 1) {
    const secret = randomToken();
    const id = `exe_perf_${String(w)}_${stamp}`;
    await admin.query(
      `insert into app_private.executors (id, kind, capabilities, secret_hash, max_claims_per_minute)
       values ($1, 'cloud_worker', '{provider:byok,tools:workspace}', extensions.digest(decode($2, 'hex'), 'sha256'), 600)`,
      [id, secret],
    );
    executors.push({ id, secret });
    const c = new pg.Client({ connectionString: localStack().dbUrl });
    await c.connect();
    await c.query('set role app_worker');
    workers.push(c);
  }
  await admin.query('analyze app_private.jobs');
  await admin.query('analyze app_private.job_events');
});

afterAll(async () => {
  for (const c of workers) await c.end();
  await admin.query('begin');
  await admin.query(`delete from app_private.job_events where organization_id = any ($1)`, [
    orgIds,
  ]);
  await admin.query(`delete from app_private.claim_attempt_failures where executor_id = any ($1)`, [
    executors.map((e) => e.id),
  ]);
  await admin.query(`delete from app_private.jobs where organization_id = any ($1)`, [orgIds]);
  await admin.query(
    `delete from app_private.organization_job_limits where organization_id = any ($1)`,
    [orgIds],
  );
  await admin.query(`delete from app_private.executors where id = any ($1)`, [
    executors.map((e) => e.id),
  ]);
  const tables = await admin.query<{ t: string }>(
    `select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'app' and c.relkind = 'r' and c.relname not in ('organizations', 'memberships', 'profiles')`,
  );
  for (const { t } of tables.rows)
    await admin.query(`delete from app.${t} where organization_id = any ($1)`, [orgIds]);
  await admin.query(`update app.organizations set status = 'deleted' where id = any ($1)`, [
    orgIds,
  ]);
  await admin.query(`delete from app.memberships where organization_id = any ($1)`, [orgIds]);
  await admin.query(`delete from app.organizations where id = any ($1)`, [orgIds]);
  await admin.query('commit');
  await admin.end();
});

describe('G3 performance (local, 10,000 jobs, 8 workers)', () => {
  it('query plans: the claim candidate query and lease lookup use indexes, no sequential scan on jobs', async () => {
    await admin.query('begin');
    await admin.query('set local role lease_owner');
    const plan = async (sql: string, params: unknown[] = []) =>
      JSON.stringify((await admin.query(`explain (analyze, format json) ${sql}`, params)).rows[0]);
    const candidate = await plan(
      `select q.organization_id, q.id, q.employee_id from app_private.jobs q
        where q.status = 'queued' and q.available_at <= clock_timestamp() and q.cancel_requested_at is null
          and q.requires <@ '{provider:byok,tools:workspace}'::text[]
          and not (q.organization_id = any ('{}'::text[])) and not (q.id = any ('{}'::text[]))
        order by q.queue_key, q.id for update skip locked limit 1`,
    );
    const lookup = await plan(`select * from app_private.jobs where id = $1`, ['job_perf_0_1']);
    await admin.query('rollback');
    const seqOnJobs = (p: string) => /"Node Type":"Seq Scan"[^}]*"Relation Name":"jobs"/.test(p);
    console.log(
      `[G3 perf] candidate plan uses jobs_queue: ${String(candidate.includes('jobs_queue'))}; seq scan on jobs: ${String(seqOnJobs(candidate))}`,
    );
    console.log(
      `[G3 perf] lookup plan uses jobs_id_key: ${String(lookup.includes('jobs_id_key'))}; seq scan on jobs: ${String(seqOnJobs(lookup))}`,
    );
    expect(candidate.includes('jobs_queue')).toBe(true);
    expect(seqOnJobs(candidate)).toBe(false);
    expect(lookup.includes('jobs_id_key')).toBe(true);
    expect(seqOnJobs(lookup)).toBe(false);
  });

  it('claims, heartbeats and limits under 8 concurrent workers', async () => {
    const claimMs: number[] = [];
    const claimedMs: number[] = [];
    const heartbeatMs: number[] = [];
    let claims = 0;
    let forgedAccepted = 0;
    let forgedTried = 0;
    let violations = 0;
    let samples = 0;
    const deadline = performance.now() + RUN_SECONDS * 1000;
    const run = { sampling: true };
    const sampler = (async () => {
      while (run.sampling) {
        const r = await admin.query<{ most: number }>(
          `select coalesce(max(n), 0)::int as most from (select organization_id, count(*) as n from app_private.jobs
            where organization_id = any ($1) and status in ('claimed', 'running') group by 1) x`,
          [orgIds],
        );
        samples += 1;
        if ((r.rows[0]?.most ?? 0) > 2) violations += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    })();
    await Promise.all(
      workers.map(async (c, w) => {
        const e = executors[w] as { id: string; secret: string };
        let n = 0;
        while (performance.now() < deadline) {
          const t0 = performance.now();
          const r = (await c.query(`select * from worker_api.claim_job($1, $2)`, [e.id, e.secret]))
            .rows[0] as {
            outcome: string;
            job: string;
            generation: string;
            token: string;
          };
          const dt = performance.now() - t0;
          claimMs.push(dt);
          if (r.outcome !== 'claimed') continue;
          claimedMs.push(dt);
          claims += 1;
          n += 1;
          const h0 = performance.now();
          await c.query(`select * from worker_api.heartbeat($1, $2, $3)`, [
            r.job,
            r.token,
            r.generation,
          ]);
          heartbeatMs.push(performance.now() - h0);
          if (n % 10 === 0) {
            forgedTried += 1;
            try {
              await c.query(`select * from worker_api.heartbeat($1, $2, $3)`, [
                r.job,
                randomToken(),
                r.generation,
              ]);
              forgedAccepted += 1;
            } catch {
              // refused, as required
            }
          }
          await c.query(
            `select worker_api.submit_result($1, $2, $3, 'completed', $1, 1, 'ok', null, null)`,
            [r.job, r.token, r.generation],
          );
        }
      }),
    );
    run.sampling = false;
    await sampler;
    const summary = {
      queuedAtStart: ORGS * JOBS_PER_ORG,
      workers: WORKERS,
      seconds: RUN_SECONDS,
      successfulClaims: claims,
      claimsPerSecond: round(claims / RUN_SECONDS),
      claimCalls: claimMs.length,
      claimP50ms: round(pct(claimedMs, 50)),
      claimP95ms: round(pct(claimedMs, 95)),
      claimP99ms: round(pct(claimedMs, 99)),
      allClaimCallsP95ms: round(pct(claimMs, 95)),
      heartbeatP50ms: round(pct(heartbeatMs, 50)),
      heartbeatP95ms: round(pct(heartbeatMs, 95)),
      orgLimitSamples: samples,
      orgLimitViolations: violations,
      forgedLeasesTried: forgedTried,
      forgedLeasesAccepted: forgedAccepted,
    };
    console.log(`[G3 perf] ${JSON.stringify(summary)}`);
    expect(violations).toBe(0);
    expect(forgedAccepted).toBe(0);
    expect(claims).toBeGreaterThan(0);
  });

  it('expired-lease recovery: 250 expired leases (50 orgs x 5 employees) are swept by ordinary claims', async () => {
    // One executing job per employee is enforced by a unique index, so the most
    // simultaneously executing (here: expired) jobs this dataset allows is 50 × 5 = 250.
    const employees = Object.keys(createSeedWorkspace().employees);
    await admin.query(
      `insert into app.runs (organization_id, id, employee_id, version, status, body)
       select o, 'run_exp_' || e, e, 1, 'running', jsonb_build_object('id', 'run_exp_' || e, 'employeeId', e, 'status', 'running')
         from unnest($1::text[]) o, unnest($2::text[]) e`,
      [orgIds, employees],
    );
    // Operator fixture: jobs whose leases already expired (inserted directly in that
    // state with the transition trigger disabled for the insert only, then re-enabled).
    await admin.query(`alter table app_private.jobs disable trigger jobs_enforce_transition`);
    await admin.query(
      `insert into app_private.jobs (organization_id, id, run_id, employee_id, requires, idempotency_key, status,
                                     lease_generation, lease_token_hash, lease_executor_id, lease_expires_at)
       select o, 'job_exp_' || md5(o || e), 'run_exp_' || e, e, '{provider:byok,tools:workspace}', 'run_exp_' || e,
              'claimed', 1, extensions.digest(o || e, 'sha256'), $3, clock_timestamp() - interval '1 minute'
         from unnest($1::text[]) o, unnest($2::text[]) e`,
      [orgIds, employees, (executors[0] as { id: string }).id],
    );
    await admin.query(`alter table app_private.jobs enable trigger jobs_enforce_transition`);
    const expected = orgIds.length * employees.length;
    // A fresh executor: the measurement executors hit their rate limit above, and a
    // rate-limited claim returns before the sweeper runs (G3 report: limitation).
    const sweeperSecret = randomToken();
    const sweeperId = `exe_perf_sweeper_${String(Date.now())}`;
    await admin.query(
      `insert into app_private.executors (id, kind, capabilities, secret_hash, max_claims_per_minute)
       values ($1, 'cloud_worker', '{provider:byok,tools:workspace}', extensions.digest(decode($2, 'hex'), 'sha256'), 600)`,
      [sweeperId, sweeperSecret],
    );
    executors.push({ id: sweeperId, secret: sweeperSecret });
    const c = defined(workers[0]);
    const e = { id: sweeperId, secret: sweeperSecret };
    const t0 = performance.now();
    let calls = 0;
    for (;;) {
      const left = await admin.query<{ n: number }>(
        `select count(*)::int as n from app_private.jobs where id like 'job_exp_%' and status in ('claimed', 'running')`,
      );
      if (left.rows[0]?.n === 0 || calls > 200) break;
      await c.query(`select * from worker_api.claim_job($1, $2)`, [e.id, e.secret]);
      calls += 1;
    }
    const ms = round(performance.now() - t0);
    const swept = await admin.query<{ n: number }>(
      `select count(*)::int as n from app_private.jobs where id like 'job_exp_%' and status = 'queued' and attempts = 1`,
    );
    console.log(
      `[G3 perf] expiry recovery: ${String(expected)} expired leases swept by ${String(calls)} claim calls in ${String(ms)} ms`,
    );
    expect(swept.rows[0]?.n).toBe(expected);
  });
});
