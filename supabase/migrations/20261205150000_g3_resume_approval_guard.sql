-- Phase 2.9 G3 correction: resume_job derives approval state from authoritative records.
--
-- Defect (closure audit §11): api_private.resume_job decided "approval still pending"
-- from `pendingExecutionIds` inside the run body, which the worker writes
-- (worker_api.record_run). A compromised worker could empty that list and a manager's
-- resume would re-queue the job while an approval was still pending.
--
-- Fix:
-- 1. Authority: app.approvals rows (status in body->>'status', requester in the
--    requester_id column). The run body is no longer consulted. Org, run and employee
--    come from the locked app_private.jobs row, never from the caller or the worker.
-- 2. Association rule: resume is refused while ANY pending approval exists whose
--    requester_id equals the job's employee_id in the job's organization. This is
--    deliberately broader than a `<run_id>:` request-ID prefix rule: retry runs use
--    request IDs `retry:<executionId>` that carry no run id, so a prefix rule would
--    miss them. An employee has at most one active run, so blocking on any of the
--    employee's pending approvals never blocks unrelated employees or organizations.
-- 3. Concurrency: approvals are written by plain app_api DML and their foreign keys
--    are initially deferred, so no existing lock serializes them with resume. A
--    trigger on app.approvals takes a transaction-scoped advisory lock keyed on
--    hashtextextended('g3-approval:<organization>:<requester>', 0) whenever a row is written in the pending state;
--    resume_job takes the same lock before its check. A pending approval being
--    created concurrently therefore either commits first (resume waits, then sees it
--    and refuses) or commits after the resume (a legitimate serial order).
--    Approval decisions (pending -> decided) need no lock: a resume that sees
--    "pending" refuses, one that sees the decision proceeds.
--
-- Forward-only. Ownership (api_owner), search_path and EXECUTE (app_api only) of
-- resume_job are unchanged. No new grants to app_api, app_worker or lease_owner.

create function app_private.lock_pending_approval()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if new.body ->> 'status' = 'pending' then
    perform pg_advisory_xact_lock(hashtextextended('g3-approval:' || new.organization_id || ':' || new.requester_id, 0));
  end if;
  return new;
end
$$;
revoke all on function app_private.lock_pending_approval() from public;

create trigger approvals_pending_lock
  before insert or update on app.approvals
  for each row execute function app_private.lock_pending_approval();

create or replace function api_private.resume_job(p_organization_id text, p_job_id text)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  j app_private.jobs;
  v_run_status text;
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
    return 'queued';
  end if;
  if j.status <> 'paused' then
    raise exception using errcode = 'P0409', message = 'job_not_paused';
  end if;
  select r.status into v_run_status from app.runs r
   where r.organization_id = j.organization_id and r.id = j.run_id;
  if v_run_status is distinct from 'waiting_for_approval' then
    raise exception using errcode = 'P0409', message = 'run_not_waiting_for_approval';
  end if;
  -- Serialize with any transaction writing a pending approval for this employee.
  perform pg_advisory_xact_lock(hashtextextended('g3-approval:' || j.organization_id || ':' || j.employee_id, 0));
  -- Authoritative check (new statement, so a fresh snapshot after the lock).
  if exists (
    select 1 from app.approvals a
     where a.organization_id = j.organization_id
       and a.requester_id = j.employee_id
       and a.body ->> 'status' = 'pending'
  ) then
    raise exception using errcode = 'P0409', message = 'approval_pending';
  end if;
  update app_private.jobs set status = 'queued', available_at = clock_timestamp()
   where organization_id = j.organization_id and id = j.id;
  insert into app_private.job_events (organization_id, job_id, event, generation, actor_user_id)
  values (j.organization_id, j.id, 'resumed', j.lease_generation, app.request_user_id());
  return 'queued';
end
$$;
