-- Phase 2.9 G3 (2/2): lease helpers, policies, worker and API functions, grants.
--
-- Roles (G1): lease_owner (NOLOGIN, not BYPASSRLS) owns the worker functions;
-- api_owner owns the API job functions; app_worker / app_api only EXECUTE.
-- Every function: explicit SECURITY DEFINER/INVOKER, `search_path = pg_catalog,
-- pg_temp`, schema-qualified references, REVOKE EXECUTE FROM PUBLIC, one grantee.
--
-- Lease context: a worker function computes SHA-256 of the presented token and puts
-- the HASH (never the token) and the generation in transaction-local settings. The
-- lease_owner policies below re-validate them against app_private.jobs on every
-- statement, so pre-setting them without a valid token grants nothing.
--
-- D1 (founder-approved exception): lease_owner may see across organizations ONLY
-- queued jobs (claim candidates), expired leases (the claim-time sweeper) and the
-- active jobs of the single organization being claimed (concurrency count). Every
-- other worker function sees only the job whose token hash it presented.
--
-- Fixed errors: P0401 lease_invalid (any lease failure, no detail), P0409 conflict,
-- P0403 not_authorized (API functions), P0500 job_operation_failed (anything else,
-- so raw exceptions never reach the worker).

-- ── Schema access for the owner roles ───────────────────────────────────────
grant usage on schema app_private to lease_owner, api_owner;
grant usage on schema app to lease_owner;
grant usage on schema extensions to lease_owner;

-- ── Lease-context helpers (owner lease_owner, SECURITY INVOKER) ─────────────
create function app_private.presented_lease_hash() returns bytea
language sql stable security invoker set search_path = pg_catalog, pg_temp as $$
  select case when current_setting('app_private.presented_lease_hash', true) ~ '^[0-9a-f]{64}$'
              then decode(current_setting('app_private.presented_lease_hash', true), 'hex') end
$$;

create function app_private.presented_generation() returns bigint
language sql stable security invoker set search_path = pg_catalog, pg_temp as $$
  select case when current_setting('app_private.presented_generation', true) ~ '^[0-9]{1,18}$'
              then current_setting('app_private.presented_generation', true)::bigint end
$$;

-- The organization of the CURRENTLY VALID lease presented in this transaction, or NULL.
create function app_private.validated_lease_org() returns text
language sql stable security invoker set search_path = pg_catalog, pg_temp as $$
  select j.organization_id from app_private.jobs j
   where j.lease_token_hash = app_private.presented_lease_hash()
     and j.lease_generation = app_private.presented_generation()
     and j.status in ('claimed', 'running')
     and j.lease_expires_at > clock_timestamp()
   limit 1
$$;

create function app_private.validated_lease_run() returns text
language sql stable security invoker set search_path = pg_catalog, pg_temp as $$
  select j.run_id from app_private.jobs j
   where j.lease_token_hash = app_private.presented_lease_hash()
     and j.lease_generation = app_private.presented_generation()
     and j.status in ('claimed', 'running')
     and j.lease_expires_at > clock_timestamp()
   limit 1
$$;

create function app_private.clear_lease_context() returns void
language sql volatile security invoker set search_path = pg_catalog, pg_temp as $$
  select set_config('app_private.presented_lease_hash', '', true),
         set_config('app_private.presented_generation', '', true),
         set_config('app_private.claim_org', '', true),
         set_config('app_private.claim_executor', '', true);
$$;

create function app_private.lease_invalid() returns void
language plpgsql volatile security invoker set search_path = pg_catalog, pg_temp as $$
begin
  perform app_private.clear_lease_context();
  raise exception using errcode = 'P0401', message = 'lease_invalid';
end $$;

-- Keys, tokens and long hex never reach stored error text.
create function app_private.scrub(p_text text) returns text
language sql immutable security invoker set search_path = pg_catalog, pg_temp as $$
  select left(
    regexp_replace(
      regexp_replace(
        regexp_replace(coalesce(p_text, ''), 'AIza[0-9A-Za-z_-]{20,}', '[redacted]', 'g'),
        '(sk|sb)[-_][A-Za-z0-9_-]{16,}', '[redacted]', 'g'),
      '(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9._-]+|[0-9a-fA-F]{32,})', '[redacted]', 'g'),
    300)
$$;

-- Validates (job, token, generation) for a worker call and locks the job row.
-- Sets the presented-hash context first: the jobs policy shows lease_owner this job
-- only if the hash matches. Every failure is the same P0401.
create function app_private.validate_lease(
  p_job text, p_token text, p_generation bigint, p_allowed text[], p_allow_cancel boolean
) returns app_private.jobs
language plpgsql volatile security invoker set search_path = pg_catalog, pg_temp as $$
declare
  v_hash bytea;
  j app_private.jobs;
begin
  if p_job is null or p_token is null or p_generation is null or p_token !~ '^[0-9a-f]{64}$' then
    perform app_private.lease_invalid();
  end if;
  v_hash := extensions.digest(decode(p_token, 'hex'), 'sha256');
  perform set_config('app_private.presented_lease_hash', encode(v_hash, 'hex'), true);
  perform set_config('app_private.presented_generation', p_generation::text, true);
  select * into j from app_private.jobs where id = p_job for update;
  if not found
     or j.lease_token_hash is distinct from v_hash
     or j.lease_generation <> p_generation
     or not (j.status = any (p_allowed))
     or j.lease_expires_at is null
     or j.lease_expires_at <= clock_timestamp()
     or (j.cancel_requested_at is not null and not p_allow_cancel) then
    perform app_private.lease_invalid();
  end if;
  return j;
end $$;

-- The job whose lease (job, token, generation) was CLOSED cleanly and not re-claimed
-- since; lets an identical retry of pause/release/result be answered idempotently.
create function app_private.closed_job(p_job text, p_token text, p_generation bigint)
returns app_private.jobs
language plpgsql volatile security invoker set search_path = pg_catalog, pg_temp as $$
declare
  v_hash bytea;
  j app_private.jobs;
begin
  if p_job is null or p_token is null or p_generation is null or p_token !~ '^[0-9a-f]{64}$' then
    return null;
  end if;
  v_hash := extensions.digest(decode(p_token, 'hex'), 'sha256');
  perform set_config('app_private.presented_lease_hash', encode(v_hash, 'hex'), true);
  select * into j from app_private.jobs
   where id = p_job and closed_lease_hash = v_hash
     and closed_generation = p_generation and lease_generation = p_generation;
  return j;
end $$;

-- Expired leases: back to queued with deterministic backoff 30 s × 2^(losses−1),
-- failed after max_attempts lost leases, cancelled if cancellation was requested.
-- Runs only inside claim_job (D1: cross-organization work is part of claiming).
create function app_private.sweep_expired_leases(p_limit int, p_org text default null,
                                                 p_employee text default null)
returns int
language plpgsql volatile security invoker set search_path = pg_catalog, pg_temp as $$
declare
  r record;
  n int := 0;
  v_prev text := coalesce(current_setting('app_private.claim_org', true), '');
begin
  for r in
    select organization_id, id, attempts, max_attempts, lease_generation, lease_executor_id,
           cancel_requested_at
      from app_private.jobs
     where status in ('claimed', 'running') and lease_expires_at <= clock_timestamp()
       and (p_org is null or organization_id = p_org)
       and (p_employee is null or employee_id = p_employee)
     order by lease_expires_at
     for update skip locked
     limit p_limit
  loop
    -- The row's new state (queued, failed or cancelled) must stay visible to this
    -- role while it is written: scope to this job's organization, as claiming does.
    perform set_config('app_private.claim_org', r.organization_id, true);
    insert into app_private.job_events (organization_id, job_id, event, generation, executor_id, code)
    values (r.organization_id, r.id, 'expired', r.lease_generation, r.lease_executor_id, 'lease_expired');
    if r.cancel_requested_at is not null then
      update app_private.jobs
         set status = 'cancelled', lease_token_hash = null, lease_executor_id = null,
             lease_expires_at = null, attempts = attempts + 1, finished_at = clock_timestamp()
       where organization_id = r.organization_id and id = r.id;
      insert into app_private.job_events (organization_id, job_id, event, generation, code)
      values (r.organization_id, r.id, 'cancelled', r.lease_generation, 'lease_expired');
    elsif r.attempts + 1 >= r.max_attempts then
      update app_private.jobs
         set status = 'failed', lease_token_hash = null, lease_executor_id = null,
             lease_expires_at = null, attempts = attempts + 1, finished_at = clock_timestamp(),
             failure_class = 'attempts_exhausted', last_error_code = 'lease_expired'
       where organization_id = r.organization_id and id = r.id;
      insert into app_private.job_events (organization_id, job_id, event, generation, code)
      values (r.organization_id, r.id, 'failed', r.lease_generation, 'attempts_exhausted');
    else
      update app_private.jobs
         set status = 'queued', lease_token_hash = null, lease_executor_id = null,
             lease_expires_at = null, attempts = attempts + 1,
             available_at = clock_timestamp() + make_interval(secs => 30 * power(2, r.attempts)),
             last_error_code = 'lease_expired'
       where organization_id = r.organization_id and id = r.id;
      insert into app_private.job_events (organization_id, job_id, event, generation, code)
      values (r.organization_id, r.id, 'retry_scheduled', r.lease_generation, 'lease_expired');
    end if;
    n := n + 1;
  end loop;
  perform set_config('app_private.claim_org', v_prev, true);
  return n;
end $$;

-- ── Policies for lease_owner (function owner; NOLOGIN) ──────────────────────
-- D1: the only cross-organization visibility, on app_private.jobs.
create policy jobs_lease_owner_read on app_private.jobs for select to lease_owner
  using (
    status = 'queued'
    or (status in ('claimed', 'running') and lease_expires_at <= clock_timestamp())
    or organization_id = nullif(current_setting('app_private.claim_org', true), '')
    or lease_token_hash = app_private.presented_lease_hash()
    or closed_lease_hash = app_private.presented_lease_hash()
  );
create policy jobs_lease_owner_write on app_private.jobs for update to lease_owner
  using (
    status = 'queued'
    or (status in ('claimed', 'running') and lease_expires_at <= clock_timestamp())
    or organization_id = nullif(current_setting('app_private.claim_org', true), '')
    or lease_token_hash = app_private.presented_lease_hash()
  )
  with check (
    organization_id = nullif(current_setting('app_private.claim_org', true), '')
    or lease_token_hash = app_private.presented_lease_hash()
    or closed_lease_hash = app_private.presented_lease_hash()
    or (lease_token_hash is null and status in ('queued', 'failed', 'cancelled'))
  );
create policy executors_lease_owner on app_private.executors for all to lease_owner
  using (id = nullif(current_setting('app_private.claim_executor', true), ''))
  with check (id = nullif(current_setting('app_private.claim_executor', true), ''));
create policy job_limits_lease_owner on app_private.organization_job_limits for all to lease_owner
  using (organization_id = nullif(current_setting('app_private.claim_org', true), ''))
  with check (organization_id = nullif(current_setting('app_private.claim_org', true), ''));
create policy job_events_lease_owner_read on app_private.job_events for select to lease_owner
  using (executor_id = nullif(current_setting('app_private.claim_executor', true), '')
         or organization_id = nullif(current_setting('app_private.claim_org', true), ''));
-- Integrity of (organization_id, job_id) is the foreign key (checked without RLS).
create policy job_events_lease_owner_insert on app_private.job_events for insert to lease_owner
  with check (event in ('claimed', 'started', 'paused', 'released', 'expired', 'retry_scheduled',
                        'cancelled', 'completed', 'failed'));
create policy claim_failures_lease_owner on app_private.claim_attempt_failures for insert to lease_owner
  with check (executor_id is null
              or executor_id = nullif(current_setting('app_private.claim_executor', true), ''));

-- Workspace: lease_owner sees ONE organization, that of the currently valid lease.
do $$
declare
  t text;
begin
  foreach t in array array['organization_settings', 'departments', 'employees', 'projects', 'tasks',
    'meetings', 'activity', 'notifications', 'access_profiles', 'approvals', 'executions',
    'agent_configs', 'messages', 'plans'] loop
    execute format(
      'create policy %I on app.%I for select to lease_owner using (organization_id = (select app_private.validated_lease_org()))',
      t || '_lease_read', t);
  end loop;
end $$;
create policy organizations_lease_read on app.organizations for select to lease_owner
  using (id = (select app_private.validated_lease_org()));
create policy runs_lease_read on app.runs for select to lease_owner
  using (organization_id = (select app_private.validated_lease_org())
         and id = (select app_private.validated_lease_run()));
create policy runs_lease_write on app.runs for update to lease_owner
  using (organization_id = (select app_private.validated_lease_org())
         and id = (select app_private.validated_lease_run()))
  with check (organization_id = (select app_private.validated_lease_org())
              and id = (select app_private.validated_lease_run()));

-- ── Policies for api_owner on the job tables (membership of the verified user) ─
create policy jobs_api_read on app_private.jobs for select to api_owner
  using (app.is_member(organization_id, 'viewer'));
create policy jobs_api_insert on app_private.jobs for insert to api_owner
  with check (app.can_write(organization_id, 'manager'));
create policy jobs_api_update on app_private.jobs for update to api_owner
  using (app.can_write(organization_id, 'manager'))
  with check (app.can_write(organization_id, 'manager'));
create policy job_events_api_insert on app_private.job_events for insert to api_owner
  with check (event in ('enqueued', 'resumed', 'cancel_requested', 'cancelled')
              and app.can_write(organization_id, 'manager'));
create policy runs_api_owner_read on app.runs for select to api_owner
  using (app.is_member(organization_id, 'viewer'));
create policy approvals_api_owner_read on app.approvals for select to api_owner
  using (app.is_member(organization_id, 'viewer'));

-- ── Table privileges for the owner roles ────────────────────────────────────
grant select on app.organizations, app.organization_settings, app.departments, app.employees,
  app.projects, app.tasks, app.meetings, app.activity, app.notifications, app.access_profiles,
  app.approvals, app.executions, app.agent_configs, app.messages, app.plans, app.runs
  to lease_owner;
grant update (version, status, body, updated_at) on app.runs to lease_owner;
grant select, update on app_private.jobs, app_private.executors to lease_owner;
grant select, insert, update on app_private.organization_job_limits to lease_owner;
grant select, insert on app_private.job_events to lease_owner;
grant insert on app_private.claim_attempt_failures to lease_owner;

grant select, insert, update on app_private.jobs to api_owner;
grant insert on app_private.job_events to api_owner;
grant select on app.runs, app.approvals to api_owner;

-- ── Worker functions (worker_api; owner lease_owner; SECURITY DEFINER) ──────

-- Claim the next eligible job. Returns one row; `token` is the raw lease token
-- (returned ONCE, never stored) when outcome = 'claimed'.
create function worker_api.claim_job(p_executor_id text, p_executor_secret text)
returns table (outcome text, job text, generation bigint, token text, expires_at timestamptz)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp as $$
declare
  e app_private.executors;
  cand record;
  v_token bytea;
  v_gen bigint;
  v_expires timestamptz;
  v_active int;
  v_today int;
  v_minute int;
  v_limits app_private.organization_job_limits;
  v_skip_orgs text[] := '{}';
  v_skip_jobs text[] := '{}';
  v_round int := 0;
  v_holding_org boolean := false;
begin
  begin
    if p_executor_id is null or p_executor_secret is null
       or p_executor_secret !~ '^[0-9a-f]{64}$' or p_executor_id !~ '^exe_[A-Za-z0-9_-]{1,60}$' then
      insert into app_private.claim_attempt_failures (executor_id, reason) values (null, 'bad_credentials');
      perform app_private.clear_lease_context();
      return query select 'rejected'::text, null::text, null::bigint, null::text, null::timestamptz;
      return;
    end if;
    perform set_config('app_private.claim_executor', p_executor_id, true);
    select * into e from app_private.executors x where x.id = p_executor_id for update;
    if not found or e.secret_hash <> extensions.digest(decode(p_executor_secret, 'hex'), 'sha256') then
      insert into app_private.claim_attempt_failures (executor_id, reason)
      values (case when found then p_executor_id end, 'bad_credentials');
      perform app_private.clear_lease_context();
      return query select 'rejected'::text, null::text, null::bigint, null::text, null::timestamptz;
      return;
    end if;
    if e.status <> 'active' then
      insert into app_private.claim_attempt_failures (executor_id, reason) values (e.id, 'executor_disabled');
      perform app_private.clear_lease_context();
      return query select 'rejected'::text, null::text, null::bigint, null::text, null::timestamptz;
      return;
    end if;
    -- D3: successful claims per executor in the last 60 s (database clock).
    select count(*) into v_minute from app_private.job_events ev
     where ev.executor_id = e.id and ev.event = 'claimed'
       and ev.at > clock_timestamp() - interval '60 seconds';
    if v_minute >= e.max_claims_per_minute then
      insert into app_private.claim_attempt_failures (executor_id, reason) values (e.id, 'rate_limited');
      perform app_private.clear_lease_context();
      return query select 'rate_limited'::text, null::text, null::bigint, null::text, null::timestamptz;
      return;
    end if;

    perform app_private.sweep_expired_leases(50);

    -- One candidate at a time (FOR UPDATE SKIP LOCKED LIMIT 1): concurrent claimers
    -- take DIFFERENT rows instead of one claimer locking a batch the others then skip.
    -- A candidate that fails a check is skipped (its organization when the org limit
    -- is the reason, otherwise just the job) and the next one is examined.
    loop
      v_round := v_round + 1;
      exit when v_round > 20;
      select q.organization_id, q.id, q.employee_id into cand
        from app_private.jobs q
       where q.status = 'queued' and q.available_at <= clock_timestamp()
         and q.cancel_requested_at is null
         and q.requires <@ e.capabilities
         and not (e.kind = 'cloud_worker' and 'provider:local' = any (q.requires))
         and not (q.organization_id = any (v_skip_orgs))
         and not (q.id = any (v_skip_jobs))
       order by q.queue_key, q.id
       for update skip locked
       limit 1;
      exit when not found;
      perform set_config('app_private.claim_org', cand.organization_id, true);
      -- Per-organization serialization: the limits row is the lock (D3, atomic).
      -- Deadlock-free ordering: a claimer BLOCKS on an organization lock only while it
      -- holds no other organization lock (a concurrent claimer waits here, then
      -- re-counts). Once it holds one (after skipping an organization), it never
      -- waits again: a busy organization is skipped (SKIP LOCKED).
      if not v_holding_org then
        insert into app_private.organization_job_limits (organization_id)
        values (cand.organization_id) on conflict do nothing;
        select * into v_limits from app_private.organization_job_limits l
         where l.organization_id = cand.organization_id for update;
      else
        select * into v_limits from app_private.organization_job_limits l
         where l.organization_id = cand.organization_id for update skip locked;
        if not found then
          -- Locked by another claimer → skip. Missing (first claim for this
          -- organization) → create the default row and lock it. A claimer that could
          -- be inserting the same row already holds an organization lock, and such
          -- claimers never wait, so this cannot form a cycle.
          if exists (select 1 from app_private.organization_job_limits l
                      where l.organization_id = cand.organization_id) then
            v_skip_orgs := v_skip_orgs || cand.organization_id;
            continue;
          end if;
          insert into app_private.organization_job_limits (organization_id)
          values (cand.organization_id) on conflict do nothing;
          select * into v_limits from app_private.organization_job_limits l
           where l.organization_id = cand.organization_id for update skip locked;
          if not found then
            v_skip_orgs := v_skip_orgs || cand.organization_id;
            continue;
          end if;
        end if;
      end if;
      v_holding_org := true;
      select count(*) into v_today from app_private.job_events ev
       where ev.organization_id = cand.organization_id and ev.event = 'claimed'
         and ev.at >= (date_trunc('day', clock_timestamp() at time zone 'UTC') at time zone 'UTC');
      if v_today >= v_limits.daily_claims then
        v_skip_orgs := v_skip_orgs || cand.organization_id;
        continue;
      end if;
      -- An expired lease of the same organization still counts until swept: sweep it now.
      perform app_private.sweep_expired_leases(50, cand.organization_id);
      select count(*) into v_active from app_private.jobs a
       where a.organization_id = cand.organization_id and a.status in ('claimed', 'running');
      if v_active >= v_limits.max_concurrent then
        v_skip_orgs := v_skip_orgs || cand.organization_id;
        continue;
      end if;
      if exists (select 1 from app_private.jobs b
                  where b.organization_id = cand.organization_id
                    and b.employee_id = cand.employee_id
                    and b.status in ('claimed', 'running')) then
        v_skip_jobs := v_skip_jobs || cand.id;
        continue;
      end if;
      v_token := extensions.gen_random_bytes(32);
      v_expires := clock_timestamp() + interval '60 seconds';
      v_gen := null;
      begin
        update app_private.jobs u
           set status = 'claimed', lease_generation = u.lease_generation + 1,
               lease_token_hash = extensions.digest(v_token, 'sha256'),
               lease_executor_id = e.id, lease_expires_at = v_expires,
               heartbeat_at = clock_timestamp(),
               closed_lease_hash = null, closed_generation = null, closed_by = null
         where u.organization_id = cand.organization_id and u.id = cand.id and u.status = 'queued'
        returning u.lease_generation into v_gen;
      exception when unique_violation then
        v_skip_jobs := v_skip_jobs || cand.id; -- lost a race for this employee's single slot
        continue;
      end;
      if v_gen is null then
        v_skip_jobs := v_skip_jobs || cand.id;
        continue;
      end if;
      insert into app_private.job_events (organization_id, job_id, event, generation, executor_id)
      values (cand.organization_id, cand.id, 'claimed', v_gen, e.id);
      perform app_private.clear_lease_context();
      return query select 'claimed'::text, cand.id, v_gen, encode(v_token, 'hex'), v_expires;
      return;
    end loop;
    perform app_private.clear_lease_context();
    return query select 'no_job'::text, null::text, null::bigint, null::text, null::timestamptz;
  exception
    when others then
      raise exception using errcode = 'P0500', message = 'job_operation_failed';
  end;
end $$;

-- Renew the lease (first call: claimed → running). Delivers a cancellation request.
create function worker_api.heartbeat(p_job text, p_token text, p_generation bigint)
returns table (expires_at timestamptz, cancel_requested boolean)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp as $$
declare
  j app_private.jobs;
  v_expires timestamptz := clock_timestamp() + interval '60 seconds';
begin
  begin
    j := app_private.validate_lease(p_job, p_token, p_generation, array['claimed', 'running'], true);
    update app_private.jobs
       set status = 'running', lease_expires_at = v_expires, heartbeat_at = clock_timestamp(),
           started_at = coalesce(started_at, clock_timestamp())
     where organization_id = j.organization_id and id = j.id;
    if j.status = 'claimed' then
      insert into app_private.job_events (organization_id, job_id, event, generation, executor_id)
      values (j.organization_id, j.id, 'started', j.lease_generation, j.lease_executor_id);
    end if;
    perform app_private.clear_lease_context();
    return query select v_expires, j.cancel_requested_at is not null;
  exception
    when sqlstate 'P0401' then raise;
    when others then raise exception using errcode = 'P0500', message = 'job_operation_failed';
  end;
end $$;

-- Cancel-aware status check without renewing the lease.
create function worker_api.lease_status(p_job text, p_token text, p_generation bigint)
returns table (status text, cancel_requested boolean, expires_at timestamptz)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp as $$
declare
  j app_private.jobs;
begin
  begin
    j := app_private.validate_lease(p_job, p_token, p_generation, array['claimed', 'running'], true);
    perform app_private.clear_lease_context();
    return query select j.status, j.cancel_requested_at is not null, j.lease_expires_at;
  exception
    when sqlstate 'P0401' then raise;
    when others then raise exception using errcode = 'P0500', message = 'job_operation_failed';
  end;
end $$;

-- Everything the run needs, from the lease's organization only. Read-only.
create function worker_api.load_context(p_job text, p_token text, p_generation bigint)
returns jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp as $$
declare
  j app_private.jobs;
  v jsonb;
begin
  begin
    j := app_private.validate_lease(p_job, p_token, p_generation, array['running'], false);
    select jsonb_build_object(
      'job', jsonb_build_object('id', j.id, 'runId', j.run_id, 'employeeId', j.employee_id,
                                'generation', j.lease_generation),
      'organization', (select jsonb_build_object('id', o.id, 'name', o.name, 'slug', o.slug,
                                                 'status', o.status, 'revision', o.revision)
                         from app.organizations o where o.id = j.organization_id),
      'run', (select jsonb_build_object('version', r.version, 'body', r.body)
                from app.runs r where r.organization_id = j.organization_id and r.id = j.run_id),
      'settings', (select s.body from app.organization_settings s where s.organization_id = j.organization_id),
      'workspace', jsonb_build_object(
        'departments', coalesce((select jsonb_agg(x.body order by x.id) from app.departments x where x.organization_id = j.organization_id), '[]'),
        'employees', coalesce((select jsonb_agg(x.body order by x.id) from app.employees x where x.organization_id = j.organization_id), '[]'),
        'projects', coalesce((select jsonb_agg(x.body order by x.id) from app.projects x where x.organization_id = j.organization_id), '[]'),
        'tasks', coalesce((select jsonb_agg(x.body order by x.id) from app.tasks x where x.organization_id = j.organization_id), '[]'),
        'meetings', coalesce((select jsonb_agg(x.body order by x.id) from app.meetings x where x.organization_id = j.organization_id), '[]'),
        'activity', coalesce((select jsonb_agg(x.body order by x.seq) from app.activity x where x.organization_id = j.organization_id), '[]'),
        'notifications', coalesce((select jsonb_agg(x.body order by x.seq) from app.notifications x where x.organization_id = j.organization_id), '[]'),
        'accessProfiles', coalesce((select jsonb_agg(x.body order by x.employee_id) from app.access_profiles x where x.organization_id = j.organization_id), '[]'),
        'approvals', coalesce((select jsonb_agg(x.body order by x.seq) from app.approvals x where x.organization_id = j.organization_id), '[]'),
        'executions', coalesce((select jsonb_agg(x.body order by x.seq) from app.executions x where x.organization_id = j.organization_id), '[]'),
        'agentConfigs', coalesce((select jsonb_agg(x.body order by x.employee_id) from app.agent_configs x where x.organization_id = j.organization_id), '[]'),
        'messages', coalesce((select jsonb_agg(x.body order by x.seq) from app.messages x where x.organization_id = j.organization_id), '[]'),
        'plans', coalesce((select jsonb_agg(x.body order by x.seq) from app.plans x where x.organization_id = j.organization_id), '[]')
      )
    ) into v;
    perform app_private.clear_lease_context();
    return v;
  exception
    when sqlstate 'P0401' then raise;
    when others then raise exception using errcode = 'P0500', message = 'job_operation_failed';
  end;
end $$;

-- Persist the next version of THIS job's run (compare-and-set). Idempotent: the same
-- (expected_version, body) again returns the stored version.
create function worker_api.record_run(p_job text, p_token text, p_generation bigint,
                                      p_run jsonb, p_expected_version bigint)
returns bigint
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp as $$
declare
  j app_private.jobs;
  v_new bigint;
  v_version bigint;
  v_body jsonb;
begin
  begin
    j := app_private.validate_lease(p_job, p_token, p_generation, array['running'], true);
    if p_run is null or jsonb_typeof(p_run) <> 'object' or p_expected_version is null
       or p_run ->> 'id' is distinct from j.run_id
       or p_run ->> 'employeeId' is distinct from j.employee_id
       or coalesce(p_run ->> 'status', '') not in ('preparing', 'running', 'waiting_for_approval',
                                                   'completed', 'failed', 'cancelled', 'timed_out')
       or octet_length(p_run::text) > 2000000 then
      raise exception using errcode = 'P0409', message = 'run_rejected';
    end if;
    update app.runs r
       set version = r.version + 1, body = p_run, status = p_run ->> 'status', updated_at = clock_timestamp()
     where r.organization_id = j.organization_id and r.id = j.run_id and r.version = p_expected_version
    returning r.version into v_new;
    if v_new is null then
      select r.version, r.body into v_version, v_body
        from app.runs r where r.organization_id = j.organization_id and r.id = j.run_id;
      if v_version = p_expected_version + 1 and v_body = p_run then
        v_new := v_version; -- identical retry of a write that already landed
      else
        raise exception using errcode = 'P0409', message = 'run_version_conflict';
      end if;
    end if;
    perform app_private.clear_lease_context();
    return v_new;
  exception
    when sqlstate 'P0401' or sqlstate 'P0409' then raise;
    when others then raise exception using errcode = 'P0500', message = 'job_operation_failed';
  end;
end $$;

-- The run waits for a human decision: release the lease (the token dies at once).
create function worker_api.pause_for_approval(p_job text, p_token text, p_generation bigint,
                                              p_final_run_version bigint)
returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp as $$
declare
  j app_private.jobs;
  c app_private.jobs;
  v_version bigint;
  v_status text;
begin
  begin
    c := app_private.closed_job(p_job, p_token, p_generation);
    if c.id is not null and c.closed_by = 'paused' and c.status = 'paused' then
      perform app_private.clear_lease_context();
      return 'paused';
    end if;
    j := app_private.validate_lease(p_job, p_token, p_generation, array['running'], false);
    select r.version, r.status into v_version, v_status
      from app.runs r where r.organization_id = j.organization_id and r.id = j.run_id;
    if v_version is distinct from p_final_run_version then
      raise exception using errcode = 'P0409', message = 'run_not_flushed';
    end if;
    if v_status <> 'waiting_for_approval' then
      raise exception using errcode = 'P0409', message = 'run_not_waiting_for_approval';
    end if;
    update app_private.jobs
       set status = 'paused', lease_token_hash = null, lease_executor_id = null, lease_expires_at = null,
           closed_lease_hash = j.lease_token_hash, closed_generation = j.lease_generation, closed_by = 'paused'
     where organization_id = j.organization_id and id = j.id;
    insert into app_private.job_events (organization_id, job_id, event, generation, executor_id)
    values (j.organization_id, j.id, 'paused', j.lease_generation, j.lease_executor_id);
    perform app_private.clear_lease_context();
    return 'paused';
  exception
    when sqlstate 'P0401' or sqlstate 'P0409' then raise;
    when others then raise exception using errcode = 'P0500', message = 'job_operation_failed';
  end;
end $$;

-- Finish the job. Idempotent by (idempotency key, canonical payload hash):
-- same key + same payload → same answer; same key + different payload → P0409.
create function worker_api.submit_result(p_job text, p_token text, p_generation bigint,
                                         p_outcome text, p_idempotency_key text,
                                         p_final_run_version bigint, p_summary text,
                                         p_error_code text, p_error_message text)
returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp as $$
declare
  j app_private.jobs;
  c app_private.jobs;
  v_hash bytea;
  v_version bigint;
  v_status text;
begin
  begin
    if p_outcome is null or p_outcome not in ('completed', 'failed', 'cancelled')
       or p_idempotency_key is null or char_length(p_idempotency_key) not between 1 and 200
       or (p_error_code is not null and p_error_code !~ '^[a-z_]{1,64}$') then
      raise exception using errcode = 'P0409', message = 'result_rejected';
    end if;
    v_hash := extensions.digest(
      jsonb_build_object('outcome', p_outcome, 'summary', coalesce(p_summary, ''),
                         'errorCode', coalesce(p_error_code, ''),
                         'errorMessage', coalesce(p_error_message, ''))::text, 'sha256');
    c := app_private.closed_job(p_job, p_token, p_generation);
    if c.id is not null and c.closed_by in ('completed', 'failed', 'cancelled') then
      perform app_private.clear_lease_context();
      if c.result_key = p_idempotency_key and c.result_hash = v_hash then
        return c.status;
      end if;
      raise exception using errcode = 'P0409', message = 'result_conflict';
    end if;
    j := app_private.validate_lease(p_job, p_token, p_generation, array['claimed', 'running'], true);
    if j.cancel_requested_at is not null and p_outcome <> 'cancelled' then
      raise exception using errcode = 'P0409', message = 'cancellation_requested';
    end if;
    select r.version, r.status into v_version, v_status
      from app.runs r where r.organization_id = j.organization_id and r.id = j.run_id;
    if v_version is distinct from p_final_run_version then
      raise exception using errcode = 'P0409', message = 'run_not_flushed';
    end if;
    if not ((p_outcome = 'completed' and v_status = 'completed')
            or (p_outcome = 'failed' and v_status in ('failed', 'timed_out'))
            or (p_outcome = 'cancelled' and v_status = 'cancelled')) then
      raise exception using errcode = 'P0409', message = 'run_status_mismatch';
    end if;
    update app_private.jobs
       set status = p_outcome, lease_token_hash = null, lease_executor_id = null, lease_expires_at = null,
           closed_lease_hash = j.lease_token_hash, closed_generation = j.lease_generation,
           closed_by = p_outcome, result_key = p_idempotency_key, result_hash = v_hash,
           result = jsonb_build_object('summary', app_private.scrub(p_summary)),
           failure_class = case when p_outcome = 'failed' then 'worker_reported' end,
           last_error_code = p_error_code,
           last_error_message = case when p_error_message is null then null
                                     else app_private.scrub(p_error_message) end,
           finished_at = clock_timestamp()
     where organization_id = j.organization_id and id = j.id;
    insert into app_private.job_events (organization_id, job_id, event, generation, executor_id, code)
    values (j.organization_id, j.id, p_outcome, j.lease_generation, j.lease_executor_id, p_error_code);
    perform app_private.clear_lease_context();
    return p_outcome;
  exception
    when sqlstate 'P0401' or sqlstate 'P0409' then raise;
    when others then raise exception using errcode = 'P0500', message = 'job_operation_failed';
  end;
end $$;

-- Give the job back (graceful shutdown): queued again without an attempt penalty,
-- or cancelled if cancellation was requested. Refused while run writes are unflushed.
create function worker_api.release_lease(p_job text, p_token text, p_generation bigint,
                                         p_final_run_version bigint)
returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp as $$
declare
  j app_private.jobs;
  c app_private.jobs;
  v_version bigint;
begin
  begin
    c := app_private.closed_job(p_job, p_token, p_generation);
    if c.id is not null and c.closed_by in ('released', 'cancelled')
       and c.status in ('queued', 'cancelled') then
      perform app_private.clear_lease_context();
      return c.status;
    end if;
    j := app_private.validate_lease(p_job, p_token, p_generation, array['claimed', 'running'], true);
    select r.version into v_version
      from app.runs r where r.organization_id = j.organization_id and r.id = j.run_id;
    if v_version is distinct from p_final_run_version then
      raise exception using errcode = 'P0409', message = 'run_not_flushed';
    end if;
    if j.cancel_requested_at is not null then
      update app_private.jobs
         set status = 'cancelled', lease_token_hash = null, lease_executor_id = null, lease_expires_at = null,
             closed_lease_hash = j.lease_token_hash, closed_generation = j.lease_generation,
             closed_by = 'cancelled', finished_at = clock_timestamp()
       where organization_id = j.organization_id and id = j.id;
      insert into app_private.job_events (organization_id, job_id, event, generation, executor_id)
      values (j.organization_id, j.id, 'cancelled', j.lease_generation, j.lease_executor_id);
      perform app_private.clear_lease_context();
      return 'cancelled';
    end if;
    update app_private.jobs
       set status = 'queued', available_at = clock_timestamp(),
           lease_token_hash = null, lease_executor_id = null, lease_expires_at = null,
           closed_lease_hash = j.lease_token_hash, closed_generation = j.lease_generation, closed_by = 'released'
     where organization_id = j.organization_id and id = j.id;
    insert into app_private.job_events (organization_id, job_id, event, generation, executor_id)
    values (j.organization_id, j.id, 'released', j.lease_generation, j.lease_executor_id);
    perform app_private.clear_lease_context();
    return 'queued';
  exception
    when sqlstate 'P0401' or sqlstate 'P0409' then raise;
    when others then raise exception using errcode = 'P0500', message = 'job_operation_failed';
  end;
end $$;

-- ── API job functions (api_private; owner api_owner; SECURITY DEFINER) ──────
-- Callable by app_api after JWT verification (G4); authorized with the G2 helpers
-- against the verified subject. The organization comes from the request route and
-- is accepted only with a manager membership of it.

create function api_private.enqueue_run_job(p_organization_id text, p_job_id text, p_run_id text,
                                            p_priority smallint default 0,
                                            p_requires text[] default array['provider:byok', 'tools:workspace'])
returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_run record;
  v_existing app_private.jobs;
begin
  if not app.can_write(p_organization_id, 'manager') then
    raise exception using errcode = 'P0403', message = 'not_authorized';
  end if;
  select * into v_existing from app_private.jobs
   where organization_id = p_organization_id and run_id = p_run_id;
  if found then
    if v_existing.id = p_job_id and v_existing.priority = coalesce(p_priority, 0)
       and v_existing.requires = p_requires then
      return v_existing.id; -- idempotent: same run, same request
    end if;
    raise exception using errcode = 'P0409', message = 'job_conflict';
  end if;
  select r.employee_id, r.status into v_run from app.runs r
   where r.organization_id = p_organization_id and r.id = p_run_id;
  if not found or v_run.status not in ('preparing', 'running', 'waiting_for_approval') then
    raise exception using errcode = 'P0409', message = 'run_not_enqueueable';
  end if;
  begin
    insert into app_private.jobs (organization_id, id, run_id, employee_id, requires, priority,
                                  idempotency_key, enqueued_by)
    values (p_organization_id, p_job_id, p_run_id, v_run.employee_id, p_requires,
            coalesce(p_priority, 0), p_run_id, app.request_user_id());
  exception
    when unique_violation or check_violation then
      raise exception using errcode = 'P0409', message = 'job_conflict';
  end;
  insert into app_private.job_events (organization_id, job_id, event, generation, actor_user_id)
  values (p_organization_id, p_job_id, 'enqueued', 0, app.request_user_id());
  return p_job_id;
end $$;

-- Cancel a job. Queued or paused: cancelled now. Executing: flagged; the worker learns
-- it on its next heartbeat and may only finish as cancelled. Executing with an
-- EXPIRED lease: cancelled now (no live worker). Terminal: unchanged (idempotent;
-- a completion that won the race stays completed).
create function api_private.request_cancel(p_organization_id text, p_job_id text)
returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp as $$
declare
  j app_private.jobs;
begin
  if not app.can_write(p_organization_id, 'manager') then
    raise exception using errcode = 'P0403', message = 'not_authorized';
  end if;
  select * into j from app_private.jobs
   where organization_id = p_organization_id and id = p_job_id for update;
  if not found then
    raise exception using errcode = 'P0409', message = 'job_not_found';
  end if;
  if j.status in ('completed', 'failed', 'cancelled') then
    return j.status;
  end if;
  if j.status in ('queued', 'paused')
     or (j.status in ('claimed', 'running') and j.lease_expires_at <= clock_timestamp()) then
    update app_private.jobs
       set status = 'cancelled', lease_token_hash = null, lease_executor_id = null, lease_expires_at = null,
           cancel_requested_at = coalesce(cancel_requested_at, clock_timestamp()),
           finished_at = clock_timestamp()
     where organization_id = j.organization_id and id = j.id;
    insert into app_private.job_events (organization_id, job_id, event, generation, actor_user_id)
    values (j.organization_id, j.id, 'cancelled', j.lease_generation, app.request_user_id());
    return 'cancelled';
  end if;
  if j.cancel_requested_at is null then
    update app_private.jobs set cancel_requested_at = clock_timestamp()
     where organization_id = j.organization_id and id = j.id;
    insert into app_private.job_events (organization_id, job_id, event, generation, actor_user_id)
    values (j.organization_id, j.id, 'cancel_requested', j.lease_generation, app.request_user_id());
  end if;
  return 'cancel_requested';
end $$;

-- Resume a paused job after the human decision. Refused while any approval the run
-- is waiting on is still pending: a job field can never stand in for an approval.
-- G4 calls this in the SAME transaction as the decision (approve/reject/expire).
create function api_private.resume_job(p_organization_id text, p_job_id text)
returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp as $$
declare
  j app_private.jobs;
  v_run record;
begin
  if not app.can_write(p_organization_id, 'manager') then
    raise exception using errcode = 'P0403', message = 'not_authorized';
  end if;
  select * into j from app_private.jobs
   where organization_id = p_organization_id and id = p_job_id for update;
  if not found then
    raise exception using errcode = 'P0409', message = 'job_not_found';
  end if;
  if j.status = 'queued' then
    return 'queued'; -- already resumed (idempotent)
  end if;
  if j.status <> 'paused' then
    raise exception using errcode = 'P0409', message = 'job_not_paused';
  end if;
  select r.status, r.body into v_run from app.runs r
   where r.organization_id = j.organization_id and r.id = j.run_id;
  if v_run.status is distinct from 'waiting_for_approval' then
    raise exception using errcode = 'P0409', message = 'run_not_waiting_for_approval';
  end if;
  if exists (
    select 1 from app.approvals a
     where a.organization_id = j.organization_id
       and a.body ->> 'status' = 'pending'
       and a.execution_id in (select jsonb_array_elements_text(coalesce(v_run.body -> 'pendingExecutionIds', '[]')))
  ) then
    raise exception using errcode = 'P0409', message = 'approval_pending';
  end if;
  update app_private.jobs set status = 'queued', available_at = clock_timestamp()
   where organization_id = j.organization_id and id = j.id;
  insert into app_private.job_events (organization_id, job_id, event, generation, actor_user_id)
  values (j.organization_id, j.id, 'resumed', j.lease_generation, app.request_user_id());
  return 'queued';
end $$;

-- ── Ownership (CREATE granted only around the change, then revoked) ─────────
grant create on schema app_private, worker_api to lease_owner;
grant create on schema api_private to api_owner;

alter function app_private.presented_lease_hash() owner to lease_owner;
alter function app_private.presented_generation() owner to lease_owner;
alter function app_private.validated_lease_org() owner to lease_owner;
alter function app_private.validated_lease_run() owner to lease_owner;
alter function app_private.clear_lease_context() owner to lease_owner;
alter function app_private.lease_invalid() owner to lease_owner;
alter function app_private.scrub(text) owner to lease_owner;
alter function app_private.validate_lease(text, text, bigint, text[], boolean) owner to lease_owner;
alter function app_private.closed_job(text, text, bigint) owner to lease_owner;
alter function app_private.sweep_expired_leases(int, text, text) owner to lease_owner;
alter function worker_api.claim_job(text, text) owner to lease_owner;
alter function worker_api.heartbeat(text, text, bigint) owner to lease_owner;
alter function worker_api.lease_status(text, text, bigint) owner to lease_owner;
alter function worker_api.load_context(text, text, bigint) owner to lease_owner;
alter function worker_api.record_run(text, text, bigint, jsonb, bigint) owner to lease_owner;
alter function worker_api.pause_for_approval(text, text, bigint, bigint) owner to lease_owner;
alter function worker_api.submit_result(text, text, bigint, text, text, bigint, text, text, text) owner to lease_owner;
alter function worker_api.release_lease(text, text, bigint, bigint) owner to lease_owner;
alter function api_private.enqueue_run_job(text, text, text, smallint, text[]) owner to api_owner;
alter function api_private.request_cancel(text, text) owner to api_owner;
alter function api_private.resume_job(text, text) owner to api_owner;

revoke create on schema app_private, worker_api from lease_owner;
revoke create on schema api_private from api_owner;

-- ── EXECUTE: revoked from PUBLIC on every function, granted to exactly one role ─
revoke execute on function
  app_private.presented_lease_hash(), app_private.presented_generation(),
  app_private.validated_lease_org(), app_private.validated_lease_run(),
  app_private.clear_lease_context(), app_private.lease_invalid(), app_private.scrub(text),
  app_private.validate_lease(text, text, bigint, text[], boolean),
  app_private.closed_job(text, text, bigint), app_private.sweep_expired_leases(int, text, text),
  worker_api.claim_job(text, text), worker_api.heartbeat(text, text, bigint),
  worker_api.lease_status(text, text, bigint), worker_api.load_context(text, text, bigint),
  worker_api.record_run(text, text, bigint, jsonb, bigint),
  worker_api.pause_for_approval(text, text, bigint, bigint),
  worker_api.submit_result(text, text, bigint, text, text, bigint, text, text, text),
  worker_api.release_lease(text, text, bigint, bigint),
  api_private.enqueue_run_job(text, text, text, smallint, text[]),
  api_private.request_cancel(text, text), api_private.resume_job(text, text)
  from public;

grant usage on schema worker_api to app_worker;
grant execute on function
  worker_api.claim_job(text, text), worker_api.heartbeat(text, text, bigint),
  worker_api.lease_status(text, text, bigint), worker_api.load_context(text, text, bigint),
  worker_api.record_run(text, text, bigint, jsonb, bigint),
  worker_api.pause_for_approval(text, text, bigint, bigint),
  worker_api.submit_result(text, text, bigint, text, text, bigint, text, text, text),
  worker_api.release_lease(text, text, bigint, bigint)
  to app_worker;

grant usage on schema api_private to app_api;
grant execute on function
  api_private.enqueue_run_job(text, text, text, smallint, text[]),
  api_private.request_cancel(text, text), api_private.resume_job(text, text)
  to app_api;
