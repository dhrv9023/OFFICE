import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { EMP } from '@/test/factories';
import { addMember, insertPopulatedOrganization, populatedWorkspace } from './fixtures';
import {
  as,
  claim,
  codeOf,
  createExecutor,
  enqueue,
  insertRun,
  jobRow,
  worker,
  type Executor,
  type Lease,
} from './jobHelpers';
import { connect, localStack } from './localStack';
import { realUser, type RealUser } from './realUsers';

/*
 * Phase 2.9 G3 approval-evidence fix (migration 20261205150000): api_private.resume_job
 * decides "approval pending" from app.approvals (authoritative), never from the
 * worker-written run body. Real roles: app_worker for the worker, app_api with a real
 * verified user's claims for the manager.
 * Run: npm run supabase:start && npm run test:db
 */

function must<T>(value: T | null | undefined, what = 'value'): T {
  if (value === null || value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

const users: Record<string, RealUser> = {};
let seq = 0;

/** Drive a job for `employee` to paused (waiting_for_approval) via the real worker API. */
async function pausedJob(
  c: pg.Client,
  org: string,
  employee: string,
  owner: RealUser,
  executor: Executor,
  pendingExecutionIds: string[],
) {
  seq += 1;
  const runId = `run_ra_${String(seq)}_${String(Date.now())}`;
  const jobId = `job_ra_${String(seq)}_${String(Date.now())}`;
  await insertRun(c, org, runId, employee);
  expect(codeOf(await enqueue(c, owner, org, jobId, runId))).toBe('ok');
  const claimed = await claim(c, executor);
  expect(claimed.outcome).toBe('claimed');
  const lease: Lease = must(claimed.lease);
  expect(lease.job).toBe(jobId);
  expect(codeOf(await worker.heartbeat(c, lease))).toBe('ok');
  const waiting = {
    id: runId,
    employeeId: employee,
    status: 'waiting_for_approval',
    pendingExecutionIds,
  };
  expect(codeOf(await worker.recordRun(c, lease, waiting, 1))).toBe('ok');
  expect(codeOf(await worker.pause(c, lease, 2))).toBe('ok');
  return { runId, jobId, lease };
}

const approvalStatus = async (c: pg.Client, org: string, employee: string) =>
  (
    await c.query<{ s: string }>(
      `select body ->> 'status' as s from app.approvals where organization_id = $1 and requester_id = $2`,
      [org, employee],
    )
  ).rows.map((r) => r.s);

const decide = (c: pg.Client, org: string, employee: string, status: string) =>
  c.query(
    `update app.approvals set body = jsonb_set(body, '{status}', to_jsonb($3::text))
      where organization_id = $1 and requester_id = $2`,
    [org, employee, status],
  );

describe('G3 resume_job: authoritative approval state (rolled-back transactions)', () => {
  let client: pg.Client;
  let orgA = '';
  let orgB = '';
  let e1: Executor;

  beforeAll(async () => {
    client = await connect();
    for (const label of ['aOwner', 'aViewer', 'bOwner']) users[label] = await realUser(label);
  });
  afterAll(async () => {
    await client.end();
  });
  beforeEach(async () => {
    await client.query('begin');
    const a = populatedWorkspace('rfa');
    const b = populatedWorkspace('rfb');
    orgA = a.organization.id;
    orgB = b.organization.id;
    await insertPopulatedOrganization(client, a, must(users.aOwner).id);
    await insertPopulatedOrganization(client, b, must(users.bOwner).id);
    e1 = await createExecutor(client, 'exe_ra_e1');
  });
  afterEach(async () => {
    await client.query('rollback');
  });

  const resume = (org: string, jobId: string, who: RealUser) =>
    as(client, 'app_api', `select api_private.resume_job($1, $2)`, [org, jobId], who.claims);

  it('attack: worker empties pendingExecutionIds → manager resume refused, job stays paused, approval stays pending', async () => {
    // The fixture holds a pending approval requested by alex.
    expect(await approvalStatus(client, orgA, EMP.alex)).toEqual(['pending']);
    const { jobId } = await pausedJob(client, orgA, EMP.alex, must(users.aOwner), e1, []);
    const outcome = await resume(orgA, jobId, must(users.aOwner));
    expect(codeOf(outcome)).toBe('P0409');
    expect(!outcome.ok && outcome.message).toBe('approval_pending');
    expect(must(await jobRow(client, jobId)).status).toBe('paused');
    expect(await approvalStatus(client, orgA, EMP.alex)).toEqual(['pending']);
  });

  it('attack: worker lists an unrelated execution id → still refused (run body ignored)', async () => {
    const { jobId } = await pausedJob(client, orgA, EMP.alex, must(users.aOwner), e1, [
      'exe_does_not_exist',
    ]);
    expect(codeOf(await resume(orgA, jobId, must(users.aOwner)))).toBe('P0409');
  });

  it('positive: approval decided → resume succeeds; job keeps its own run and employee', async () => {
    const { jobId, runId } = await pausedJob(client, orgA, EMP.alex, must(users.aOwner), e1, []);
    await decide(client, orgA, EMP.alex, 'approved');
    expect(codeOf(await resume(orgA, jobId, must(users.aOwner)))).toBe('ok');
    expect(codeOf(await resume(orgA, jobId, must(users.aOwner)))).toBe('ok'); // duplicate resume
    expect(must(await jobRow(client, jobId))).toMatchObject({
      status: 'queued',
      run_id: runId,
      employee_id: EMP.alex,
    });
    const events = await client.query<{ n: number }>(
      `select count(*)::int as n from app_private.job_events where job_id = $1 and event = 'resumed'`,
      [jobId],
    );
    expect(must(events.rows[0]).n).toBe(1);
  });

  it("isolation: another employee's pending approval does not block", async () => {
    // alex's approval stays pending; the job is sarah's.
    const { jobId } = await pausedJob(client, orgA, EMP.sarah, must(users.aOwner), e1, []);
    expect(codeOf(await resume(orgA, jobId, must(users.aOwner)))).toBe('ok');
    expect(await approvalStatus(client, orgA, EMP.alex)).toEqual(['pending']);
  });

  it("isolation: another organization's pending approval never influences resume", async () => {
    expect(await approvalStatus(client, orgB, EMP.alex)).toEqual(['pending']);
    const { jobId } = await pausedJob(client, orgA, EMP.alex, must(users.aOwner), e1, []);
    await decide(client, orgA, EMP.alex, 'approved');
    expect(codeOf(await resume(orgA, jobId, must(users.aOwner)))).toBe('ok');
    // ...and B's owner cannot resume A's job.
    expect(codeOf(await resume(orgA, jobId, must(users.bOwner)))).toBe('P0403');
  });

  it('retry-format request ids (`retry:<execution>`, no run prefix) still block', async () => {
    await client.query(
      `update app.executions set body = jsonb_set(body, '{requestId}', '"retry:exe_old"')
        where organization_id = $1 and actor_id = $2`,
      [orgA, EMP.alex],
    );
    const { jobId } = await pausedJob(client, orgA, EMP.alex, must(users.aOwner), e1, []);
    expect(codeOf(await resume(orgA, jobId, must(users.aOwner)))).toBe('P0409');
  });

  it('the caller cannot supply a run id: resume_job takes only (organization, job)', async () => {
    const sig = await client.query<{ args: string }>(
      `select pg_get_function_identity_arguments('api_private.resume_job(text, text)'::regprocedure) as args`,
    );
    expect(must(sig.rows[0]).args).toBe('p_organization_id text, p_job_id text');
  });

  it('state: viewer refused; worker cannot call; cancelled job refused; unknown job refused', async () => {
    const { jobId } = await pausedJob(client, orgA, EMP.alex, must(users.aOwner), e1, []);
    await addMember(client, orgA, must(users.aViewer).id, 'viewer', 'active');
    expect(codeOf(await resume(orgA, jobId, must(users.aViewer)))).toBe('P0403');
    expect(
      codeOf(
        await as(client, 'app_worker', `select api_private.resume_job($1, $2)`, [orgA, jobId]),
      ),
    ).toBe('42501');
    const cancel = await as(
      client,
      'app_api',
      `select api_private.request_cancel($1, $2)`,
      [orgA, jobId],
      must(users.aOwner).claims,
    );
    expect(codeOf(cancel)).toBe('ok');
    await decide(client, orgA, EMP.alex, 'approved');
    const afterCancel = await resume(orgA, jobId, must(users.aOwner));
    expect(codeOf(afterCancel)).toBe('P0409');
    expect(!afterCancel.ok && afterCancel.message).toBe('job_not_paused');
    const unknown = await resume(orgA, 'job_nope', must(users.aOwner));
    expect(!unknown.ok && unknown.message).toBe('job_not_found');
  });

  it('catalog: resume_job still SECURITY DEFINER owned by api_owner, executable only by app_api; trigger present', async () => {
    const r = await client.query<{
      definer: boolean;
      owner: string;
      app_api: boolean;
      worker: boolean;
      anon: boolean;
      authn: boolean;
      trig: number;
    }>(
      `select p.prosecdef as definer, pg_get_userbyid(p.proowner) as owner,
              has_function_privilege('app_api', p.oid, 'execute') as app_api,
              has_function_privilege('app_worker', p.oid, 'execute') as worker,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authn,
              (select count(*)::int from pg_trigger where tgname = 'approvals_pending_lock' and tgrelid = 'app.approvals'::regclass) as trig
         from pg_proc p where p.oid = 'api_private.resume_job(text, text)'::regprocedure`,
    );
    expect(must(r.rows[0])).toEqual({
      definer: true,
      owner: 'api_owner',
      app_api: true,
      worker: false,
      anon: false,
      authn: false,
      trig: 1,
    });
  });
});

/*
 * Concurrency, with SEPARATE sessions against COMMITTED fixtures (purged afterwards).
 */
describe('G3 resume_job: concurrent approval writes (separate sessions)', () => {
  let admin: pg.Client;
  let writer: pg.Client;
  let api: pg.Client;
  let owner: RealUser;
  let org = '';
  let executor: Executor;

  const connectRaw = async () => {
    const c = new pg.Client({ connectionString: localStack().dbUrl });
    await c.connect();
    return c;
  };

  beforeAll(async () => {
    admin = await connectRaw();
    writer = await connectRaw();
    api = await connectRaw();
    owner = await realUser('raOwner');
    const state = populatedWorkspace(`rac${String(Date.now())}`);
    org = state.organization.id;
    await admin.query('begin');
    await insertPopulatedOrganization(admin, state, owner.id);
    executor = await createExecutor(admin, `exe_rac_${String(Date.now())}`);
    await admin.query('commit');
  });

  afterAll(async () => {
    await admin.query('begin');
    await admin.query(`delete from app_private.job_events where organization_id = $1`, [org]);
    await admin.query(`delete from app_private.jobs where organization_id = $1`, [org]);
    await admin.query(
      `delete from app_private.organization_job_limits where organization_id = $1`,
      [org],
    );
    await admin.query(`delete from app_private.claim_attempt_failures where executor_id = $1`, [
      executor.id,
    ]);
    await admin.query(`delete from app_private.executors where id = $1`, [executor.id]);
    const tables = await admin.query<{ t: string }>(
      `select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'app' and c.relkind = 'r' and c.relname not in ('organizations', 'memberships', 'profiles')`,
    );
    for (const { t } of tables.rows)
      await admin.query(`delete from app.${t} where organization_id = $1`, [org]);
    await admin.query(`update app.organizations set status = 'deleted' where id = $1`, [org]);
    await admin.query(`delete from app.memberships where organization_id = $1`, [org]);
    await admin.query(`delete from app.organizations where id = $1`, [org]);
    await admin.query('commit');
    await Promise.all([admin.end(), writer.end(), api.end()]);
  });

  /** Committed paused job for alex (alex's approval set to `approved` first). */
  async function committedPausedJob() {
    await admin.query('begin');
    await decide(admin, org, EMP.alex, 'approved');
    const { jobId } = await pausedJob(admin, org, EMP.alex, owner, executor, []);
    await admin.query('commit');
    return jobId;
  }

  /** Resume in its own transaction on `api`; `hold` keeps it open until released. */
  async function resumeTx(jobId: string) {
    await api.query('begin');
    await api.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify(owner.claims),
    ]);
    await api.query('set local role app_api');
    try {
      await api.query(`select api_private.resume_job($1, $2)`, [org, jobId]);
      return 'ok';
    } catch (error) {
      await api.query('rollback');
      return `error:${(error as { message?: string }).message ?? '?'}`;
    }
  }

  const waitingOnAdvisory = async () =>
    (
      await admin.query<{ n: number }>(
        `select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted`,
      )
    ).rows[0]?.n ?? 0;

  const until = async (predicate: () => Promise<boolean>) => {
    for (let i = 0; i < 100; i += 1) {
      if (await predicate()) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };

  it('pending approval being created concurrently: resume waits for it, then refuses', async () => {
    const jobId = await committedPausedJob();
    await writer.query('begin');
    await decide(writer, org, EMP.alex, 'pending'); // uncommitted: holds the advisory lock
    let settled = false;
    const resumed = resumeTx(jobId).then((r) => {
      settled = true;
      return r;
    });
    expect(await until(async () => (await waitingOnAdvisory()) > 0)).toBe(true);
    expect(settled).toBe(false);
    await writer.query('commit');
    expect(await resumed).toBe('error:approval_pending');
    expect(must(await jobRow(admin, jobId)).status).toBe('paused');
  });

  it('resume committed first: a concurrent pending write waits for it (serial order resume → approval)', async () => {
    await admin.query('begin');
    await decide(admin, org, EMP.alex, 'approved');
    await admin.query(
      `update app_private.jobs set available_at = clock_timestamp() + interval '1 day' where organization_id = $1 and status = 'queued'`,
      [org],
    );
    await admin.query('commit');
    const jobId = await committedPausedJob();
    expect(await resumeTx(jobId)).toBe('ok'); // transaction still open, lock held
    await writer.query('begin');
    let written = false;
    const write = decide(writer, org, EMP.alex, 'pending').then(() => {
      written = true;
    });
    expect(await until(async () => (await waitingOnAdvisory()) > 0)).toBe(true);
    expect(written).toBe(false);
    await api.query('commit');
    await write;
    await writer.query('commit');
    expect(must(await jobRow(admin, jobId)).status).toBe('queued');
    expect(await approvalStatus(admin, org, EMP.alex)).toEqual(['pending']);
  });

  it('approval decided concurrently: resume either refuses (saw pending) or succeeds (saw decision)', async () => {
    await admin.query('begin');
    await admin.query(
      `update app_private.jobs set available_at = clock_timestamp() + interval '1 day' where organization_id = $1 and status = 'queued'`,
      [org],
    );
    await admin.query('commit');
    const jobId = await committedPausedJob();
    await admin.query('begin');
    await decide(admin, org, EMP.alex, 'pending');
    await admin.query('commit');
    await writer.query('begin');
    await decide(writer, org, EMP.alex, 'approved'); // decision in flight (no lock: not pending)
    const first = await resumeTx(jobId);
    expect(first).toBe('error:approval_pending'); // sees committed "pending"
    await writer.query('commit');
    const second = await resumeTx(jobId);
    expect(second).toBe('ok');
    await api.query('commit');
    expect(must(await jobRow(admin, jobId)).status).toBe('queued');
  });
});
