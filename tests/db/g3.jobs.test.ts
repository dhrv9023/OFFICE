import { execSync } from 'node:child_process';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { EMP } from '@/test/factories';
import { addMember, insertPopulatedOrganization, populatedWorkspace } from './fixtures';
import {
  as,
  claim,
  codeOf,
  createExecutor,
  enqueue,
  expireLease,
  insertRun,
  jobRow,
  makeAvailableNow,
  randomToken,
  worker,
  type Executor,
  type Lease,
} from './jobHelpers';
import { connect } from './localStack';
import { realUser, type RealUser } from './realUsers';

/*
 * Phase 2.9 gate G3: durable jobs and secure worker leases, against the REAL roles
 * (app_worker, app_api with verified claims, anon, authenticated, service_role) and
 * the real schema. Every test runs in a transaction that is rolled back.
 * Case numbers refer to the 16 worker security cases (G3 report §14).
 * Run: npm run supabase:start && npm run test:db
 */

let client: pg.Client;
const users: Record<string, RealUser> = {};
let orgA = '';
let orgB = '';
let e1: Executor;
let e2: Executor;
let seq = 0;

beforeAll(async () => {
  client = await connect();
  for (const label of ['aOwner', 'aViewer', 'bOwner']) users[label] = await realUser(label);
});
afterAll(async () => {
  await client.end();
});

beforeEach(async () => {
  await client.query('begin');
  const a = populatedWorkspace('g3a');
  const b = populatedWorkspace('g3b');
  orgA = a.organization.id;
  orgB = b.organization.id;
  await insertPopulatedOrganization(client, a, must(users.aOwner).id);
  await insertPopulatedOrganization(client, b, must(users.bOwner).id);
  await addMember(client, orgA, must(users.aViewer).id, 'viewer', 'active');
  e1 = await createExecutor(client, 'exe_g3_e1');
  e2 = await createExecutor(client, 'exe_g3_e2');
});
afterEach(async () => {
  await client.query('rollback');
});

function must<T>(value: T | null | undefined, what = 'value'): T {
  if (value === null || value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

/** A run + its job, enqueued by A's (or B's) owner through the API function. */
async function job(org: 'A' | 'B', employee: string = EMP.alex, priority = 0) {
  seq += 1;
  const organization = org === 'A' ? orgA : orgB;
  const runId = `run_g3_${String(seq)}`;
  const jobId = `job_g3_${String(seq)}`;
  await insertRun(client, organization, runId, employee);
  const result = await enqueue(
    client,
    must(org === 'A' ? users.aOwner : users.bOwner),
    organization,
    jobId,
    runId,
    priority,
  );
  expect(codeOf(result)).toBe('ok');
  return { organization, runId, jobId };
}

/** Claim exactly this job (others are made unavailable by construction). */
async function claimed(executor: Executor): Promise<Lease> {
  const result = await claim(client, executor);
  expect(result.outcome).toBe('claimed');
  return must(result.lease);
}

async function running(executor: Executor) {
  const lease = await claimed(executor);
  expect(codeOf(await worker.heartbeat(client, lease))).toBe('ok');
  return lease;
}

const LEASE_INVALID = 'P0401';

describe('G3 worker security cases (real roles)', () => {
  it('[case 1] fabricated token: every lease function refuses it; the job is unchanged', async () => {
    await job('A');
    const lease = await claimed(e1);
    const before = await jobRow(client, lease.job);
    const forged: Lease = { ...lease, token: randomToken() };
    expect(codeOf(await worker.heartbeat(client, forged))).toBe(LEASE_INVALID);
    expect(codeOf(await worker.status(client, forged))).toBe(LEASE_INVALID);
    expect(codeOf(await worker.context(client, forged))).toBe(LEASE_INVALID);
    expect(codeOf(await worker.recordRun(client, forged, {}, 1))).toBe(LEASE_INVALID);
    expect(codeOf(await worker.pause(client, forged, 1))).toBe(LEASE_INVALID);
    expect(codeOf(await worker.submit(client, forged, 'completed', 'k', 1))).toBe(LEASE_INVALID);
    expect(codeOf(await worker.release(client, forged, 1))).toBe(LEASE_INVALID);
    // A malformed token is refused the same way (no different error).
    expect(codeOf(await worker.heartbeat(client, { ...lease, token: 'not-hex' }))).toBe(
      LEASE_INVALID,
    );
    expect(await jobRow(client, lease.job)).toEqual(before);
  });

  it('[case 2] wrong job id: a valid token works only for its own job (other org and same org)', async () => {
    await job('A', EMP.alex);
    const a1 = await claimed(e1);
    await job('A', EMP.sarah);
    const a2 = await claimed(e1);
    await job('B', EMP.alex);
    const b1 = await claimed(e2);
    expect(codeOf(await worker.heartbeat(client, { ...a1, job: a2.job }))).toBe(LEASE_INVALID);
    expect(codeOf(await worker.heartbeat(client, { ...a1, job: b1.job }))).toBe(LEASE_INVALID);
    expect(codeOf(await worker.context(client, { ...a1, job: b1.job }))).toBe(LEASE_INVALID);
    expect(codeOf(await worker.heartbeat(client, a1))).toBe('ok');
  });

  it('[case 3] expired lease: refused by the database clock; reclaim re-queues with backoff', async () => {
    await job('A');
    const lease = await running(e1);
    await expireLease(client, lease.job);
    expect(codeOf(await worker.heartbeat(client, lease))).toBe(LEASE_INVALID);
    expect(codeOf(await worker.context(client, lease))).toBe(LEASE_INVALID);
    expect(codeOf(await worker.recordRun(client, lease, {}, 1))).toBe(LEASE_INVALID);
    expect(codeOf(await worker.submit(client, lease, 'completed', 'k', 1))).toBe(LEASE_INVALID);
    expect((await claim(client, e2)).outcome).toBe('no_job'); // sweep ran; backoff not elapsed
    const row = must(await jobRow(client, lease.job));
    expect(row).toMatchObject({
      status: 'queued',
      attempts: 1,
      lease_token_hash: null,
      last_error_code: 'lease_expired',
    });
    const backoff = await client.query<{ s: number }>(
      `select extract(epoch from (available_at - clock_timestamp()))::int as s from app_private.jobs where id = $1`,
      [lease.job],
    );
    expect(must(backoff.rows[0]).s).toBeGreaterThanOrEqual(28);
    expect(must(backoff.rows[0]).s).toBeLessThanOrEqual(30);
  });

  it('[case 4] replaced lease: the old token dies when a new generation is issued', async () => {
    await job('A');
    const old = await running(e1);
    await expireLease(client, old.job);
    expect((await claim(client, e2)).outcome).toBe('no_job'); // swept, backing off
    await makeAvailableNow(client, old.job);
    const replacement = await claimed(e2);
    expect(replacement.generation).toBe(old.generation + 1);
    expect(codeOf(await worker.heartbeat(client, old))).toBe(LEASE_INVALID);
    expect(
      codeOf(await worker.heartbeat(client, { ...old, generation: replacement.generation })),
    ).toBe(LEASE_INVALID);
    expect(codeOf(await worker.heartbeat(client, replacement))).toBe('ok');
  });

  it('[case 5] altered organization settings cannot change the lease organization', async () => {
    await job('A');
    const lease = await running(e1);
    const forged = await as<{
      load_context: { organization: { id: string }; workspace: { projects: { name: string }[] } };
    }>(
      client,
      'app_worker',
      `select set_config('app.job_org', $4, true), set_config('app_private.claim_org', $4, true),
              set_config('app_private.presented_lease_hash', repeat('ab', 32), true),
              set_config('request.jwt.claims', $5, true),
              worker_api.load_context($1, $2, $3)`,
      [lease.job, lease.token, lease.generation, orgB, JSON.stringify(must(users.bOwner).claims)],
    );
    expect(forged.ok).toBe(true);
    const context = must(forged.ok ? forged.rows[0] : undefined).load_context;
    expect(context.organization.id).toBe(orgA);
    expect(context.workspace.projects.map((p) => p.name)).toEqual(['Project g3a']);
  });

  it('[case 6] the worker role cannot touch any application table', async () => {
    const tables = await client.query<{ name: string }>(
      `select relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'app' and c.relkind = 'r'`,
    );
    expect(tables.rows.length).toBe(27);
    const results: string[] = [];
    for (const { name } of tables.rows) {
      for (const sql of [
        `select count(*) from app.${name}`,
        `delete from app.${name}`,
        `update app.${name} set organization_id = organization_id`,
        `insert into app.${name} default values`,
      ]) {
        results.push(`${name}:${codeOf(await as(client, 'app_worker', sql))}`);
      }
    }
    expect(results.filter((r) => !r.endsWith(':42501'))).toEqual([]);
  });

  it('[case 7] no direct access to the job tables for worker, API, browser or service roles', async () => {
    const { jobId } = await job('A');
    const failures: string[] = [];
    for (const role of [
      'app_worker',
      'app_api',
      'anon',
      'authenticated',
      'service_role',
    ] as const) {
      for (const table of [
        'jobs',
        'executors',
        'organization_job_limits',
        'job_events',
        'claim_attempt_failures',
      ]) {
        for (const sql of [
          `select count(*) from app_private.${table}`,
          `update app_private.${table} set organization_id = organization_id`,
          `delete from app_private.${table}`,
        ]) {
          const code = codeOf(await as(client, role, sql));
          if (code !== '42501') failures.push(`${role} ${sql} → ${code}`);
        }
      }
      const forge = await as(
        client,
        role,
        `update app_private.jobs set status = 'completed' where id = $1`,
        [jobId],
      );
      if (codeOf(forge) !== '42501') failures.push(`${role} forge → ${codeOf(forge)}`);
    }
    expect(failures).toEqual([]);
    expect(must(await jobRow(client, jobId)).status).toBe('queued');
  });

  it('[case 9] cancelled job: flag delivered by heartbeat, only "cancelled" accepted, then the lease is dead', async () => {
    const { runId } = await job('A');
    const lease = await running(e1);
    const cancel = await as<{ request_cancel: string }>(
      client,
      'app_api',
      `select api_private.request_cancel($1, $2)`,
      [orgA, lease.job],
      must(users.aOwner).claims,
    );
    expect(cancel.ok && cancel.rows[0]?.request_cancel).toBe('cancel_requested');
    const beat = await worker.heartbeat(client, lease);
    expect(beat.ok && beat.rows[0]).toMatchObject({ cancel_requested: true });
    expect(codeOf(await worker.context(client, lease))).toBe(LEASE_INVALID); // no new work
    expect(
      codeOf(
        await worker.recordRun(
          client,
          lease,
          { id: runId, employeeId: EMP.alex, status: 'cancelled' },
          1,
        ),
      ),
    ).toBe('ok');
    expect(codeOf(await worker.submit(client, lease, 'completed', 'r1', 2))).toBe('P0409');
    const done = await worker.submit(client, lease, 'cancelled', 'r1', 2);
    expect(done.ok && done.rows[0]?.r).toBe('cancelled');
    expect(codeOf(await worker.heartbeat(client, lease))).toBe(LEASE_INVALID);
    expect(must(await jobRow(client, lease.job))).toMatchObject({
      status: 'cancelled',
      lease_token_hash: null,
    });
  });

  it('[case 10] released, paused or finished lease: the same token is refused afterwards', async () => {
    const released = await (async () => {
      await job('A', EMP.alex);
      const l = await running(e1);
      expect(codeOf(await worker.release(client, l, 1))).toBe('ok');
      return l;
    })();
    expect(codeOf(await worker.heartbeat(client, released))).toBe(LEASE_INVALID);
    expect(must(await jobRow(client, released.job)).status).toBe('queued');

    const { runId } = await job('A', EMP.sarah);
    const paused = await claimed(e2);
    expect(codeOf(await worker.heartbeat(client, paused))).toBe('ok');
    expect(
      codeOf(
        await worker.recordRun(
          client,
          paused,
          { id: runId, employeeId: EMP.sarah, status: 'waiting_for_approval' },
          1,
        ),
      ),
    ).toBe('ok');
    expect(codeOf(await worker.pause(client, paused, 2))).toBe('ok');
    expect(codeOf(await worker.heartbeat(client, paused))).toBe(LEASE_INVALID);
    expect(codeOf(await worker.context(client, paused))).toBe(LEASE_INVALID);
    expect(must(await jobRow(client, paused.job))).toMatchObject({
      status: 'paused',
      lease_token_hash: null,
    });
  });

  it('[case 11] invalid lease generation: the right token with any other generation is refused', async () => {
    await job('A');
    const lease = await running(e1);
    expect(
      codeOf(await worker.heartbeat(client, { ...lease, generation: lease.generation - 1 })),
    ).toBe(LEASE_INVALID);
    expect(
      codeOf(await worker.heartbeat(client, { ...lease, generation: lease.generation + 1 })),
    ).toBe(LEASE_INVALID);
    expect(codeOf(await worker.heartbeat(client, lease))).toBe('ok');
  });

  it('[case 12] stale heartbeat cannot renew a replaced lease or move its expiry', async () => {
    await job('A');
    const old = await running(e1);
    await expireLease(client, old.job);
    await claim(client, e2); // sweeps
    await makeAvailableNow(client, old.job);
    const current = await running(e2);
    const before = must(await jobRow(client, current.job)).lease_expires_at;
    expect(codeOf(await worker.heartbeat(client, old))).toBe(LEASE_INVALID);
    expect(must(await jobRow(client, current.job)).lease_expires_at).toEqual(before);
  });

  it('[case 13] unauthorized function execution is refused for every other role', async () => {
    await job('A');
    const lease = await claimed(e1);
    const calls = [
      [`select * from worker_api.claim_job($1, $2)`, [e1.id, e1.secret]],
      [
        `select * from worker_api.heartbeat($1, $2, $3)`,
        [lease.job, lease.token, lease.generation],
      ],
      [`select worker_api.load_context($1, $2, $3)`, [lease.job, lease.token, lease.generation]],
    ] as const;
    const failures: string[] = [];
    for (const role of ['anon', 'authenticated', 'app_api', 'service_role'] as const) {
      for (const [sql, params] of calls) {
        const code = codeOf(
          await as(
            client,
            role,
            sql,
            [...params],
            role === 'app_api' ? must(users.aOwner).claims : null,
          ),
        );
        if (code !== '42501') failures.push(`${role}: ${sql} → ${code}`);
      }
    }
    for (const sql of [
      `select api_private.resume_job('${orgA}', '${lease.job}')`,
      `select api_private.request_cancel('${orgA}', '${lease.job}')`,
      `select app.is_member('${orgA}', 'viewer')`,
      `select app_private.validated_lease_org()`,
      `select app_private.sweep_expired_leases(10)`,
    ]) {
      const code = codeOf(await as(client, 'app_worker', sql));
      if (code !== '42501') failures.push(`app_worker: ${sql} → ${code}`);
    }
    expect(failures).toEqual([]);
  });

  it('[case 14] the organization comes from the job row, even when ids collide across organizations', async () => {
    // Both organizations have a run with the SAME id for the SAME (seeded) employee id.
    await insertRun(client, orgA, 'run_same', EMP.alex);
    await insertRun(client, orgB, 'run_same', EMP.alex);
    expect(codeOf(await enqueue(client, must(users.aOwner), orgA, 'job_same_a', 'run_same'))).toBe(
      'ok',
    );
    const lease = await running(e1);
    expect(lease.job).toBe('job_same_a');
    expect(
      codeOf(
        await worker.recordRun(
          client,
          lease,
          { id: 'run_same', employeeId: EMP.alex, status: 'running', note: 'org B?' },
          1,
        ),
      ),
    ).toBe('ok');
    const runs = await client.query(
      `select organization_id, version, body->>'note' as note from app.runs where id = 'run_same' order by organization_id`,
    );
    const byOrg = Object.fromEntries(
      runs.rows.map((r: { organization_id: string; version: string; note: string | null }) => [
        r.organization_id,
        r,
      ]),
    );
    expect(byOrg[orgA]).toMatchObject({ version: '2', note: 'org B?' });
    expect(byOrg[orgB]).toMatchObject({ version: '1', note: null });
  });

  it('[case 15] arbitrary SQL is refused, and search_path shadowing cannot redirect the functions', async () => {
    for (const sql of [
      `select count(*) from app.tasks`,
      `select count(*) from app_private.jobs`,
      `select count(*) from vault.secrets`,
      `select count(*) from auth.users`,
    ]) {
      expect(codeOf(await as(client, 'app_worker', sql)), sql).toBe('42501');
    }
    await job('A');
    const lease = await claimed(e1);
    // A worker-defined temporary "digest" that would accept anything, if it were used.
    const shadow = await as(
      client,
      'app_worker',
      `create function pg_temp.digest(bytea, text) returns bytea language sql as $$ select '\\x00'::bytea $$`,
    );
    const forged = { ...lease, token: randomToken() };
    expect(codeOf(await worker.heartbeat(client, forged))).toBe(LEASE_INVALID);
    expect(codeOf(await worker.heartbeat(client, lease))).toBe('ok');
    expect(['ok', '42501']).toContain(codeOf(shadow));
  });

  it('[case 16, worker half] a full job lifecycle changes no workspace table except the leased run', async () => {
    const fingerprint = async () =>
      (
        await client.query<{ t: string; h: string }>(`
          select t, md5(coalesce(string_agg(b, ',' order by b), '')) as h from (
            select 'tasks' t, body::text b from app.tasks union all
            select 'approvals', body::text from app.approvals union all
            select 'executions', body::text from app.executions union all
            select 'projects', body::text from app.projects union all
            select 'employees', body::text from app.employees union all
            select 'activity', body::text from app.activity union all
            select 'notifications', body::text from app.notifications union all
            select 'access_profiles', body::text from app.access_profiles union all
            select 'memberships', role || status from app.memberships union all
            select 'organizations', id || status || revision from app.organizations
          ) x group by t order by t`)
      ).rows;
    const { runId } = await job('A');
    const before = await fingerprint();
    const lease = await running(e1);
    const workspace = await worker.context(client, lease);
    expect(workspace.ok).toBe(true);
    // A run body that tries to smuggle workspace changes is stored as run data only.
    const run = {
      id: runId,
      employeeId: EMP.alex,
      status: 'completed',
      tasks: [{ id: 'tsk_injected', title: 'not a real task' }],
      approval: { status: 'approved' },
    };
    expect(codeOf(await worker.recordRun(client, lease, run, 1))).toBe('ok');
    expect(codeOf(await worker.submit(client, lease, 'completed', 'k16', 2))).toBe('ok');
    expect(await fingerprint()).toEqual(before);
    const injected = await client.query<{ n: number }>(
      `select count(*)::int as n from app.tasks where id = 'tsk_injected'`,
    );
    expect(must(injected.rows[0]).n).toBe(0);
  });
});

describe('G3 lifecycle, idempotency and limits (real roles)', () => {
  it('approval pause/resume: viewer refused, pending approval refused, decided → re-queued, new generation', async () => {
    const { runId } = await job('A');
    const lease = await running(e1);
    const execution = must(
      (
        await client.query<{ id: string }>(
          `select id from app.executions where organization_id = $1 limit 1`,
          [orgA],
        )
      ).rows[0],
    ).id;
    const waiting = {
      id: runId,
      employeeId: EMP.alex,
      status: 'waiting_for_approval',
      pendingExecutionIds: [execution],
    };
    expect(codeOf(await worker.recordRun(client, lease, waiting, 1))).toBe('ok');
    expect(codeOf(await worker.pause(client, lease, 1))).toBe('P0409'); // unflushed version
    expect(codeOf(await worker.pause(client, lease, 2))).toBe('ok');
    expect(codeOf(await worker.pause(client, lease, 2))).toBe('ok'); // duplicate pause
    const resume = (who: RealUser) =>
      as(client, 'app_api', `select api_private.resume_job($1, $2)`, [orgA, lease.job], who.claims);
    expect(codeOf(await resume(must(users.aViewer)))).toBe('P0403');
    expect(codeOf(await resume(must(users.aOwner)))).toBe('P0409'); // approval still pending
    expect(
      codeOf(
        await as(client, 'app_worker', `select api_private.resume_job($1, $2)`, [orgA, lease.job]),
      ),
    ).toBe('42501');
    await client.query(
      `update app.approvals set body = jsonb_set(body, '{status}', '"approved"') where organization_id = $1 and execution_id = $2`,
      [orgA, execution],
    );
    expect(codeOf(await resume(must(users.aOwner)))).toBe('ok');
    expect(codeOf(await resume(must(users.aOwner)))).toBe('ok'); // duplicate resume
    expect(codeOf(await worker.pause(client, lease, 2))).toBe(LEASE_INVALID); // old lease cannot resume itself
    const next = await claimed(e2);
    expect(next.generation).toBe(lease.generation + 1);
  });

  it('crash recovery: three lost leases fail the job with attempts_exhausted; backoff 30 s, 60 s', async () => {
    await job('A');
    const delays: number[] = [];
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const lease = await claimed(e1);
      if (attempt === 2) expect(codeOf(await worker.heartbeat(client, lease))).toBe('ok'); // crash during work
      await expireLease(client, lease.job);
      await claim(client, e2); // sweeper
      const row = must(await jobRow(client, lease.job));
      expect(row.attempts).toBe(attempt);
      if (attempt < 3) {
        const d = await client.query<{ s: number }>(
          `select round(extract(epoch from (available_at - clock_timestamp())))::int as s from app_private.jobs where id = $1`,
          [lease.job],
        );
        delays.push(must(d.rows[0]).s);
        await makeAvailableNow(client, lease.job);
      } else {
        expect(row).toMatchObject({ status: 'failed', failure_class: 'attempts_exhausted' });
      }
    }
    expect(delays[0]).toBeGreaterThanOrEqual(28);
    expect(delays[0]).toBeLessThanOrEqual(30);
    expect(delays[1]).toBeGreaterThanOrEqual(58);
    expect(delays[1]).toBeLessThanOrEqual(60);
  });

  it('idempotency: heartbeat, run write, completion, release and cancellation can be retried safely', async () => {
    const { runId } = await job('A', EMP.alex);
    const lease = await running(e1);
    expect(codeOf(await worker.heartbeat(client, lease))).toBe('ok');
    const body = { id: runId, employeeId: EMP.alex, status: 'completed' };
    expect(codeOf(await worker.recordRun(client, lease, body, 1))).toBe('ok');
    expect(codeOf(await worker.recordRun(client, lease, body, 1))).toBe('ok'); // response lost, retried
    expect(codeOf(await worker.recordRun(client, lease, { ...body, extra: 1 }, 1))).toBe('P0409');
    const first = await worker.submit(client, lease, 'completed', 'result-1', 2, 'done');
    const again = await worker.submit(client, lease, 'completed', 'result-1', 2, 'done');
    expect(first.ok && first.rows[0]?.r).toBe('completed');
    expect(again.ok && again.rows[0]?.r).toBe('completed');
    expect(
      codeOf(await worker.submit(client, lease, 'completed', 'result-1', 2, 'different')),
    ).toBe('P0409');
    expect(codeOf(await worker.submit(client, lease, 'completed', 'result-2', 2, 'done'))).toBe(
      'P0409',
    );
    const events = await client.query<{ n: number }>(
      `select count(*)::int as n from app_private.job_events where job_id = $1 and event = 'completed'`,
      [lease.job],
    );
    expect(must(events.rows[0]).n).toBe(1);

    await job('A', EMP.sarah);
    const second = await running(e1);
    expect(codeOf(await worker.release(client, second, 1))).toBe('ok');
    const dup = await worker.release(client, second, 1);
    expect(dup.ok && dup.rows[0]?.r).toBe('queued');

    const { jobId } = await job('A', EMP.ryan);
    const cancel = () =>
      as<{ request_cancel: string }>(
        client,
        'app_api',
        `select api_private.request_cancel($1, $2)`,
        [orgA, jobId],
        must(users.aOwner).claims,
      );
    const c1 = await cancel();
    const c2 = await cancel();
    expect(c1.ok && c1.rows[0]?.request_cancel).toBe('cancelled');
    expect(c2.ok && c2.rows[0]?.request_cancel).toBe('cancelled');

    // Enqueue: same request → same job; same run with different parameters → conflict.
    const { runId: r4, jobId: j4 } = await job('A', EMP.emma);
    expect(codeOf(await enqueue(client, must(users.aOwner), orgA, j4, r4))).toBe('ok');
    expect(codeOf(await enqueue(client, must(users.aOwner), orgA, j4, r4, 5))).toBe('P0409');
  });

  it('a replacement worker cannot reuse or overwrite a finished operation', async () => {
    const { runId } = await job('A');
    const lease = await running(e1);
    expect(
      codeOf(
        await worker.recordRun(
          client,
          lease,
          { id: runId, employeeId: EMP.alex, status: 'completed' },
          1,
        ),
      ),
    ).toBe('ok');
    expect(codeOf(await worker.submit(client, lease, 'completed', 'k', 2))).toBe('ok');
    const otherWorker: Lease = { ...lease, token: randomToken() };
    expect(codeOf(await worker.submit(client, otherWorker, 'completed', 'k', 2))).toBe(
      LEASE_INVALID,
    );
    expect((await claim(client, e2)).outcome).toBe('no_job');
  });

  it('cancellation: before claim, right after claim, after expiry, and racing a completed job', async () => {
    const cancel = (jobId: string) =>
      as<{ request_cancel: string }>(
        client,
        'app_api',
        `select api_private.request_cancel($1, $2)`,
        [orgA, jobId],
        must(users.aOwner).claims,
      );
    const queued = await job('A', EMP.alex);
    expect((await cancel(queued.jobId)).ok).toBe(true);
    expect(must(await jobRow(client, queued.jobId)).status).toBe('cancelled');
    expect((await claim(client, e1)).outcome).toBe('no_job');

    await job('A', EMP.sarah);
    const justClaimed = await claimed(e1);
    const flagged = await cancel(justClaimed.job);
    expect(flagged.ok && flagged.rows[0]?.request_cancel).toBe('cancel_requested');
    const beat = await worker.heartbeat(client, justClaimed);
    expect(beat.ok && beat.rows[0]).toMatchObject({ cancel_requested: true });
    expect(codeOf(await worker.pause(client, justClaimed, 1))).toBe(LEASE_INVALID);

    await job('A', EMP.ryan);
    const expired = await running(e2);
    await expireLease(client, expired.job);
    const late = await cancel(expired.job);
    expect(late.ok && late.rows[0]?.request_cancel).toBe('cancelled');
    expect(must(await jobRow(client, expired.job))).toMatchObject({
      status: 'cancelled',
      lease_token_hash: null,
    });

    const { runId } = await job('A', EMP.daniel);
    const finishing = await running(e1);
    expect(
      codeOf(
        await worker.recordRun(
          client,
          finishing,
          { id: runId, employeeId: EMP.daniel, status: 'completed' },
          1,
        ),
      ),
    ).toBe('ok');
    expect(codeOf(await worker.submit(client, finishing, 'completed', 'kc', 2))).toBe('ok');
    const tooLate = await cancel(finishing.job);
    expect(tooLate.ok && tooLate.rows[0]?.request_cancel).toBe('completed');
    expect(must(await jobRow(client, finishing.job))).toMatchObject({
      status: 'completed',
      cancel_requested_at: null,
    });
  });

  it('cancellation requested, then the worker dies: the sweeper cancels (does not retry) the job', async () => {
    await job('A');
    const lease = await running(e1);
    const flag = await as<{ request_cancel: string }>(
      client,
      'app_api',
      `select api_private.request_cancel($1, $2)`,
      [orgA, lease.job],
      must(users.aOwner).claims,
    );
    expect(flag.ok && flag.rows[0]?.request_cancel).toBe('cancel_requested');
    await expireLease(client, lease.job);
    expect((await claim(client, e2)).outcome).toBe('no_job');
    expect(must(await jobRow(client, lease.job))).toMatchObject({
      status: 'cancelled',
      attempts: 1,
      lease_token_hash: null,
    });
    expect(codeOf(await worker.heartbeat(client, lease))).toBe(LEASE_INVALID);
  });

  it('invalid transitions fail closed in the database itself (trigger)', async () => {
    const { jobId } = await job('A');
    const attempt = async (sql: string) => {
      await client.query('savepoint t');
      try {
        await client.query(sql, [jobId]);
        await client.query('release savepoint t');
        return 'ok';
      } catch (error) {
        await client.query('rollback to savepoint t');
        return (error as { code?: string }).code ?? '?';
      }
    };
    expect(await attempt(`update app_private.jobs set status = 'running' where id = $1`)).toBe(
      'P0409',
    );
    expect(await attempt(`update app_private.jobs set lease_generation = 7 where id = $1`)).toBe(
      'P0409',
    );
    expect(
      await attempt(
        `update app_private.jobs set organization_id = organization_id || 'x' where id = $1`,
      ),
    ).not.toBe('ok');
    expect(
      await attempt(
        `update app_private.jobs set status = 'cancelled', finished_at = now() where id = $1`,
      ),
    ).toBe('ok');
    expect(
      await attempt(
        `update app_private.jobs set status = 'queued', finished_at = null where id = $1`,
      ),
    ).toBe('P0409');
    expect(await attempt(`update app_private.job_events set code = 'x' where job_id = $1`)).toBe(
      'P0409',
    );
  });

  it('limits: org daily cap, org concurrency, executor rate; failed attempts counted separately', async () => {
    await client.query(
      `insert into app_private.organization_job_limits (organization_id, daily_claims, max_concurrent) values ($1, 2, 2)`,
      [orgA],
    );
    for (const employee of [EMP.alex, EMP.sarah, EMP.ryan]) await job('A', employee);
    const a = await claimed(e1);
    const b = await claimed(e1);
    expect((await claim(client, e1)).outcome).toBe('no_job'); // concurrency 2 reached
    expect(codeOf(await worker.release(client, a, 1))).toBe('ok');
    expect(codeOf(await worker.release(client, b, 1))).toBe('ok');
    expect((await claim(client, e1)).outcome).toBe('no_job'); // daily cap 2 reached
    await job('B', EMP.alex);
    expect((await claim(client, e1)).outcome).toBe('claimed'); // other organizations unaffected

    const slow = await createExecutor(client, 'exe_g3_slow', { perMinute: 1 });
    await job('B', EMP.sarah);
    const s1 = await claimed(slow);
    for (let i = 0; i < 3; i += 1) expect(codeOf(await worker.heartbeat(client, s1))).toBe('ok'); // heartbeats are free
    expect(codeOf(await worker.heartbeat(client, { ...s1, token: randomToken() }))).toBe(
      LEASE_INVALID,
    );
    await job('B', EMP.ryan);
    expect((await claim(client, slow)).outcome).toBe('rate_limited');
    expect((await claim(client, { id: slow.id, secret: randomToken() })).outcome).toBe('rejected');
    const counts = await client.query(
      `select (select count(*)::int from app_private.job_events where executor_id = $1 and event = 'claimed') as claims,
              (select count(*)::int from app_private.claim_attempt_failures where executor_id = $1 and reason = 'rate_limited') as limited,
              (select count(*)::int from app_private.claim_attempt_failures where executor_id = $1 and reason = 'bad_credentials') as bad`,
      [slow.id],
    );
    expect(counts.rows[0]).toEqual({ claims: 1, limited: 1, bad: 1 });
  });

  it('capabilities: a cloud worker never receives a provider:local job; a local agent does', async () => {
    await insertRun(client, orgA, 'run_local', EMP.alex);
    expect(
      codeOf(
        await enqueue(client, must(users.aOwner), orgA, 'job_local', 'run_local', 0, [
          'provider:local',
          'tools:workspace',
        ]),
      ),
    ).toBe('ok');
    expect((await claim(client, e1)).outcome).toBe('no_job');
    const local = await createExecutor(client, 'exe_g3_local', {
      kind: 'local_agent',
      capabilities: ['provider:local', 'tools:workspace'],
    });
    expect((await claim(client, local)).outcome).toBe('claimed');
    const sneaky = await client.query(`select 1`).then(async () => {
      await client.query('savepoint s');
      try {
        await client.query(
          `insert into app_private.executors (id, kind, capabilities, secret_hash) values ('exe_bad', 'cloud_worker', '{provider:local}', '\\x${'00'.repeat(32)}')`,
        );
        return 'ok';
      } catch (error) {
        return (error as { code?: string }).code;
      } finally {
        await client.query('rollback to savepoint s');
      }
    });
    expect(sneaky).toBe('23514');
  });

  it('priority aging: no job available more than 50 minutes after J is claimed before J (priority 0..10)', async () => {
    // J: priority 0, available at T. K_i: priority 10, available at T + i minutes, i = 0..99.
    // Claim order key = available_at − 5 min × priority ⇒ K_i before J iff i < 50 (i = 50 ties).
    await client.query(
      `insert into app_private.organization_job_limits (organization_id, daily_claims, max_concurrent) values ($1, 1000, 50), ($2, 1000, 50)`,
      [orgA, orgB],
    );
    const fast = await createExecutor(client, 'exe_g3_fast', { perMinute: 600 });
    const base = await client.query<{ t: string }>(
      `select (clock_timestamp() - interval '200 minutes')::text as t`,
    );
    const T = must(base.rows[0]).t;
    const add = async (
      id: string,
      priority: number,
      minutes: number,
      employee: string,
      org: string,
    ) => {
      await insertRun(client, org, `run_${id}`, employee);
      await client.query(
        `insert into app_private.jobs (organization_id, id, run_id, employee_id, requires, priority, available_at, idempotency_key)
         values ($1, $2, $3, $4, '{provider:byok,tools:workspace}', $5, $6::timestamptz + make_interval(mins => $7), $3)`,
        [org, id, `run_${id}`, employee, priority, T, minutes],
      );
    };
    await add('job_aging_J', 0, 0, EMP.alex, orgA);
    for (let i = 0; i < 100; i += 1)
      await add(`job_aging_K${String(i).padStart(2, '0')}`, 10, i, EMP.sarah, orgB);
    const order: string[] = [];
    for (let n = 0; n < 101; n += 1) {
      const result = await claimed(fast);
      order.push(result.job);
      // Free the employee slot so the next K can be claimed (operator fixture).
      await client.query(
        `update app_private.jobs set status = 'cancelled', lease_token_hash = null, lease_executor_id = null, lease_expires_at = null, finished_at = now() where id = $1`,
        [result.job],
      );
    }
    const j = order.indexOf('job_aging_J');
    const before = order.slice(0, j).map((id) => Number(id.slice(-2)));
    const after = order.slice(j + 1).map((id) => Number(id.slice(-2)));
    expect(before.every((i) => i <= 50)).toBe(true);
    expect(after.every((i) => i >= 50)).toBe(true);
    expect(before.filter((i) => i < 50)).toHaveLength(50); // all earlier-keyed K went first
  });

  it('secret hygiene: tokens and hashes never appear in job rows, events or failures as text', async () => {
    const { runId } = await job('A');
    const lease = await running(e1);
    await worker.recordRun(client, lease, { id: runId, employeeId: EMP.alex, status: 'failed' }, 1);
    await worker.submit(
      client,
      lease,
      'failed',
      'kf',
      2,
      `token ${lease.token} AIza${'x'.repeat(30)}`,
      'provider_error',
      `key=${lease.token}`,
    );
    const dump = await client.query<{ all_text: string }>(
      `select (select coalesce(string_agg(to_jsonb(j)::text, ''), '') from app_private.jobs j) ||
              (select coalesce(string_agg(to_jsonb(e)::text, ''), '') from app_private.job_events e) ||
              (select coalesce(string_agg(to_jsonb(f)::text, ''), '') from app_private.claim_attempt_failures f) as all_text`,
    );
    const text = must(dump.rows[0]).all_text;
    expect(text.includes(lease.token)).toBe(false);
    expect(text.includes(`AIza${'x'.repeat(30)}`)).toBe(false);
    expect(text.includes('[redacted]')).toBe(true);
    // Failed lease calls are logged by Postgres (log_min_error_statement = error):
    // with bound parameters the log holds the statement, never the token.
    expect(codeOf(await worker.heartbeat(client, lease))).toBe(LEASE_INVALID);
    expect(codeOf(await worker.heartbeat(client, { ...lease, generation: 99 }))).toBe(
      LEASE_INVALID,
    );
    const logs = execSync('docker logs --since 10m supabase_db_OFFICE 2>&1', {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.includes(lease.token)).toBe(false);
  });

  it('D1 regression: the function-owner role sees no workspace data without a valid lease', async () => {
    await job('A');
    await job('B');
    const lease = await running(e1);
    const asOwner = (sql: string, params: unknown[] = []) =>
      as<{ n: number }>(client, 'lease_owner', sql, params);
    // No lease context: workspace invisible in both organizations; jobs limited to queued ones.
    for (const table of ['tasks', 'projects', 'approvals', 'memberships', 'runs']) {
      const r = await asOwner(`select count(*)::int as n from app.${table}`);
      expect(r.ok ? r.rows[0]?.n : -1, table).toBe(table === 'memberships' ? -1 : 0);
    }
    const visibleJobs = await asOwner(
      `select count(*)::int as n from app_private.jobs where status <> 'queued'`,
    );
    expect(visibleJobs.ok && visibleJobs.rows[0]?.n).toBe(0);
    // With A's valid lease hash: only A's workspace, never B's.
    const scoped = await as<{ a: number; b: number }>(
      client,
      'lease_owner',
      `select set_config('app_private.presented_lease_hash', encode(extensions.digest(decode($1, 'hex'), 'sha256'), 'hex'), true),
              set_config('app_private.presented_generation', $2, true),
              (select count(*)::int from app.tasks where organization_id = $3) as a,
              (select count(*)::int from app.tasks where organization_id = $4) as b`,
      [lease.token, String(lease.generation), orgA, orgB],
    );
    expect(scoped.ok && scoped.rows[0]).toMatchObject({ b: 0 });
    expect(scoped.ok && (scoped.rows[0]?.a ?? 0) > 0).toBe(true);
  });
});
