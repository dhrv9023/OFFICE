-- Phase 2.9 G3 (1/2): durable jobs: tables, constraints, indexes, state machine.
--
-- Design: docs/PHASE_2_9_G3_IMPLEMENTATION_PROPOSAL.md (approved with decisions
-- D1–D4 and the aging fix "priority 0..10"). Policies, functions and grants are in
-- migration 2/2. Every table here gets RLS enabled AND forced; nothing is granted.
--
-- A job is the EXECUTION VEHICLE of one agent run: who may execute it, when, and
-- under which lease. The run (app.runs) stays the record of what happened; the
-- workspace stays the source of truth. One job per run (unique), reused across
-- approval pauses.

-- ── Executors (registry; provisioned by an operator as the migration role) ──
create table app_private.executors (
  id text primary key check (id ~ '^exe_[A-Za-z0-9_-]{1,60}$'),
  kind text not null check (kind in ('cloud_worker', 'local_agent')),
  capabilities text[] not null check (
    cardinality(capabilities) > 0
    and capabilities <@ array['provider:managed', 'provider:byok', 'provider:local', 'tools:workspace']
  ),
  -- SHA-256 of the executor's 256-bit secret; the secret itself is never stored.
  secret_hash bytea not null check (octet_length(secret_hash) = 32),
  status text not null default 'active' check (status in ('active', 'disabled')),
  -- D3: successful claims per executor per rolling minute.
  max_claims_per_minute int not null default 30 check (max_claims_per_minute between 1 and 600),
  created_at timestamptz not null default now(),
  -- A cloud worker can never run a job that must run on the founder's machine.
  check (kind <> 'cloud_worker' or not ('provider:local' = any (capabilities)))
);

-- ── Per-organization limits (D3). Also the per-organization claim lock row. ──
create table app_private.organization_job_limits (
  organization_id text primary key references app.organizations (id) on delete restrict,
  max_concurrent int not null default 2 check (max_concurrent between 1 and 50),
  daily_claims int not null default 200 check (daily_claims between 1 and 100000),
  updated_at timestamptz not null default now()
);

-- ── Jobs ────────────────────────────────────────────────────────────────────
create table app_private.jobs (
  organization_id text not null references app.organizations (id) on delete restrict,
  id text not null check (id ~ '^job_[A-Za-z0-9_-]{1,80}$'),
  run_id text not null,
  employee_id text not null,
  kind text not null default 'agent_run' check (kind = 'agent_run'),
  requires text[] not null check (
    cardinality(requires) > 0
    and requires <@ array['provider:managed', 'provider:byok', 'provider:local', 'tools:workspace']
  ),
  status text not null default 'queued'
    check (status in ('queued', 'claimed', 'running', 'paused', 'completed', 'failed', 'cancelled')),
  -- Founder decision (aging fix): priority 0..10 with a 5-minute aging step, so no
  -- job enqueued more than 50 minutes after another can be claimed before it.
  priority smallint not null default 0 check (priority between 0 and 10),
  available_at timestamptz not null default now(),
  -- Claim order key = available_at − priority × 5 min; maintained by trigger (the
  -- expression is not IMMUTABLE, so it cannot be a generated column or index expression).
  queue_key timestamptz not null default now(),
  -- Lost leases (expired without a clean transition). Pause/resume does not count.
  attempts int not null default 0 check (attempts >= 0),
  max_attempts int not null default 3 check (max_attempts between 1 and 10),
  lease_generation bigint not null default 0 check (lease_generation >= 0),
  lease_token_hash bytea check (octet_length(lease_token_hash) = 32),
  lease_executor_id text references app_private.executors (id),
  lease_expires_at timestamptz,
  heartbeat_at timestamptz,
  -- The last lease that ended cleanly (pause, release, result): lets an identical
  -- retry of that call be recognised as a duplicate without keeping the lease alive.
  closed_lease_hash bytea check (octet_length(closed_lease_hash) = 32),
  closed_generation bigint,
  closed_by text check (closed_by in ('paused', 'released', 'completed', 'failed', 'cancelled')),
  cancel_requested_at timestamptz,
  -- Audit: the verified user who enqueued it. No FK: audit identity outlives the user.
  enqueued_by uuid,
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 200),
  -- Idempotent completion: key + SHA-256 of the canonical result payload.
  result_key text check (char_length(result_key) between 1 and 200),
  result_hash bytea check (octet_length(result_hash) = 32),
  result jsonb,
  failure_class text check (failure_class in ('attempts_exhausted', 'worker_reported')),
  last_error_code text check (last_error_code ~ '^[a-z_]{1,64}$'),
  last_error_message text check (char_length(last_error_message) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  primary key (organization_id, id),
  -- Job ids are globally unique, so a worker presents only (job, token, generation).
  unique (id),
  -- One job per run, and enqueue idempotency.
  unique (organization_id, run_id),
  unique (organization_id, idempotency_key),
  foreign key (organization_id, run_id) references app.runs (organization_id, id)
    deferrable initially deferred,
  foreign key (organization_id, employee_id) references app.employees (organization_id, id)
    deferrable initially deferred,
  -- A lease exists exactly while the job is claimed or running.
  constraint jobs_lease_shape check (
    (status in ('claimed', 'running'))
    = (lease_token_hash is not null and lease_executor_id is not null and lease_expires_at is not null)
  ),
  constraint jobs_terminal_shape check (
    (status in ('completed', 'failed', 'cancelled')) = (finished_at is not null)
  ),
  -- The cancellation flag only exists on an executing job (or the cancelled outcome).
  constraint jobs_cancel_flag check (
    cancel_requested_at is null or status in ('claimed', 'running', 'cancelled')
  ),
  constraint jobs_failure_shape check ((status = 'failed') = (failure_class is not null)),
  constraint jobs_closed_shape check (
    (closed_lease_hash is null) = (closed_generation is null)
    and (closed_lease_hash is null) = (closed_by is null)
  ),
  constraint jobs_result_shape check ((result_key is null) = (result_hash is null))
);

create index jobs_queue on app_private.jobs (queue_key, id) where status = 'queued';
create index jobs_expiring on app_private.jobs (lease_expires_at) where status in ('claimed', 'running');
-- One executing job per AI employee (the cloud counterpart of the Phase 2.2 Web Lock).
create unique index jobs_one_executing_per_employee
  on app_private.jobs (organization_id, employee_id) where status in ('claimed', 'running');

-- ── Lease audit (append-only; never a token or its hash) ────────────────────
create table app_private.job_events (
  seq bigint generated always as identity primary key,
  organization_id text not null,
  job_id text not null,
  event text not null check (event in (
    'enqueued', 'claimed', 'started', 'paused', 'resumed', 'released', 'expired',
    'retry_scheduled', 'cancel_requested', 'cancelled', 'completed', 'failed')),
  generation bigint not null,
  executor_id text references app_private.executors (id),
  actor_user_id uuid, -- audit; no FK (outlives the user)
  code text check (code ~ '^[a-z_]{1,64}$'),
  at timestamptz not null default clock_timestamp(),
  foreign key (organization_id, job_id) references app_private.jobs (organization_id, id)
);
create index job_events_job on app_private.job_events (organization_id, job_id, seq);
create index job_events_claims_by_executor on app_private.job_events (executor_id, at) where event = 'claimed';
create index job_events_claims_by_org on app_private.job_events (organization_id, at) where event = 'claimed';

-- Failed claim attempts, counted SEPARATELY from successful claims (D3).
create table app_private.claim_attempt_failures (
  seq bigint generated always as identity primary key,
  executor_id text references app_private.executors (id),
  reason text not null check (reason in ('bad_credentials', 'executor_disabled', 'rate_limited')),
  at timestamptz not null default clock_timestamp()
);

-- ── State machine, enforced by the database ─────────────────────────────────
-- Valid transitions (see the G3 report §4). Identity columns are immutable; the
-- lease generation increases by exactly one on a claim and never otherwise;
-- terminal jobs never change.
create function app_private.enforce_job_transition() returns trigger
language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    if new.status <> 'queued' or new.lease_generation <> 0 or new.attempts <> 0 then
      raise exception using errcode = 'P0409', message = 'job_invalid_initial_state';
    end if;
    new.queue_key := new.available_at - make_interval(mins => new.priority * 5);
    return new;
  end if;
  if new.organization_id <> old.organization_id or new.id <> old.id or new.run_id <> old.run_id
     or new.employee_id <> old.employee_id or new.kind <> old.kind
     or new.idempotency_key <> old.idempotency_key or new.created_at <> old.created_at
     or new.enqueued_by is distinct from old.enqueued_by then
    raise exception using errcode = 'P0409', message = 'job_identity_immutable';
  end if;
  if old.status in ('completed', 'failed', 'cancelled') then
    raise exception using errcode = 'P0409', message = 'job_terminal';
  end if;
  if not (
    (old.status = new.status and old.status in ('queued', 'claimed', 'running', 'paused'))
    or (old.status, new.status) in (
      ('queued', 'claimed'), ('queued', 'cancelled'),
      ('claimed', 'running'), ('claimed', 'queued'), ('claimed', 'failed'),
      ('claimed', 'cancelled'), ('claimed', 'completed'),
      ('running', 'paused'), ('running', 'queued'), ('running', 'completed'),
      ('running', 'failed'), ('running', 'cancelled'),
      ('paused', 'queued'), ('paused', 'cancelled'))
  ) then
    raise exception using errcode = 'P0409', message = 'job_invalid_transition';
  end if;
  if (old.status = 'queued' and new.status = 'claimed') then
    if new.lease_generation <> old.lease_generation + 1 then
      raise exception using errcode = 'P0409', message = 'job_generation_must_increment';
    end if;
  elsif new.lease_generation <> old.lease_generation then
    raise exception using errcode = 'P0409', message = 'job_generation_immutable';
  end if;
  if new.attempts < old.attempts then
    raise exception using errcode = 'P0409', message = 'job_attempts_decrease';
  end if;
  new.queue_key := new.available_at - make_interval(mins => new.priority * 5);
  new.updated_at := clock_timestamp();
  return new;
end $$;
revoke execute on function app_private.enforce_job_transition() from public;

create trigger jobs_enforce_transition
  before insert or update on app_private.jobs
  for each row execute function app_private.enforce_job_transition();

-- Audit tables are append-only: no role may UPDATE them, and only the migration /
-- administrative role (postgres) may DELETE, for an explicit organization purge.
-- Definer functions run as lease_owner / api_owner and are refused like everyone else.
create function app_private.forbid_change() returns trigger
language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op = 'DELETE' and current_user = 'postgres' then
    return old;
  end if;
  raise exception using errcode = 'P0409', message = 'append_only';
end $$;
revoke execute on function app_private.forbid_change() from public;
create trigger job_events_append_only before update or delete on app_private.job_events
  for each row execute function app_private.forbid_change();
create trigger claim_attempt_failures_append_only before update or delete on app_private.claim_attempt_failures
  for each row execute function app_private.forbid_change();

-- RLS enabled AND forced on every new table (catalog check 4.1). Policies: migration 2/2.
alter table app_private.executors enable row level security;
alter table app_private.executors force row level security;
alter table app_private.organization_job_limits enable row level security;
alter table app_private.organization_job_limits force row level security;
alter table app_private.jobs enable row level security;
alter table app_private.jobs force row level security;
alter table app_private.job_events enable row level security;
alter table app_private.job_events force row level security;
alter table app_private.claim_attempt_failures enable row level security;
alter table app_private.claim_attempt_failures force row level security;

revoke all on app_private.executors, app_private.organization_job_limits, app_private.jobs,
  app_private.job_events, app_private.claim_attempt_failures
  from public, anon, authenticated, service_role, app_api, app_worker;
