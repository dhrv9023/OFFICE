-- Phase 2.9 G3 ROLLBACK (manual, operator-only; NOT a migration).
--
-- Removes everything the three G3 migrations created and un-records them, so that
-- `supabase migration up` can re-apply them. Runs in ONE transaction.
-- REFUSES (and changes nothing) while any job data exists: jobs, events, executors,
-- limits or failed-claim records. Procedure with data present: cancel queued and
-- paused jobs through the API, wait for executing leases to end, archive the audit
-- tables, purge them as the migration role, then run this file.
-- Never touches organization or workspace data.
-- Run: node scripts/supabase/g3-migration-checks.mjs (tested) or psql -f as postgres.

begin;

do $$
begin
  if exists (select 1 from app_private.jobs)
     or exists (select 1 from app_private.job_events)
     or exists (select 1 from app_private.executors)
     or exists (select 1 from app_private.organization_job_limits)
     or exists (select 1 from app_private.claim_attempt_failures) then
    raise exception using errcode = 'P0409',
      message = 'g3_rollback_refused: job tables contain data (drain, archive and purge first)';
  end if;
end $$;

-- G3 migration 3 (resume approval guard): trigger on a G1 table.
drop trigger approvals_pending_lock on app.approvals;
drop function app_private.lock_pending_approval();

-- Functions (G3 migration 2)
drop function worker_api.claim_job(text, text);
drop function worker_api.heartbeat(text, text, bigint);
drop function worker_api.lease_status(text, text, bigint);
drop function worker_api.load_context(text, text, bigint);
drop function worker_api.record_run(text, text, bigint, jsonb, bigint);
drop function worker_api.pause_for_approval(text, text, bigint, bigint);
drop function worker_api.submit_result(text, text, bigint, text, text, bigint, text, text, text);
drop function worker_api.release_lease(text, text, bigint, bigint);
drop function api_private.enqueue_run_job(text, text, text, smallint, text[]);
drop function api_private.request_cancel(text, text);
drop function api_private.resume_job(text, text);

-- Policies G3 added on G1/G2 tables
do $$
declare
  t text;
begin
  foreach t in array array['organization_settings', 'departments', 'employees', 'projects', 'tasks',
    'meetings', 'activity', 'notifications', 'access_profiles', 'approvals', 'executions',
    'agent_configs', 'messages', 'plans'] loop
    execute format('drop policy %I on app.%I', t || '_lease_read', t);
  end loop;
end $$;
drop policy organizations_lease_read on app.organizations;
drop policy runs_lease_read on app.runs;
drop policy runs_lease_write on app.runs;
drop policy runs_api_owner_read on app.runs;
drop policy approvals_api_owner_read on app.approvals;

-- Functions whose signature uses the jobs row type must go before the table.
drop function app_private.validate_lease(text, text, bigint, text[], boolean);
drop function app_private.closed_job(text, text, bigint);
drop function app_private.sweep_expired_leases(int, text, text);

-- Tables (their own policies and triggers go with them)
drop table app_private.claim_attempt_failures;
drop table app_private.job_events;
drop table app_private.jobs;
drop table app_private.organization_job_limits;
drop table app_private.executors;

-- Helper and trigger functions (after the policies and tables that used them)
drop function app_private.scrub(text);
drop function app_private.lease_invalid();
drop function app_private.clear_lease_context();
drop function app_private.validated_lease_run();
drop function app_private.validated_lease_org();
drop function app_private.presented_generation();
drop function app_private.presented_lease_hash();
drop function app_private.enforce_job_transition();
drop function app_private.forbid_change();

-- Grants G3 added
revoke select on app.organizations, app.organization_settings, app.departments, app.employees,
  app.projects, app.tasks, app.meetings, app.activity, app.notifications, app.access_profiles,
  app.approvals, app.executions, app.agent_configs, app.messages, app.plans, app.runs
  from lease_owner;
revoke update (version, status, body, updated_at) on app.runs from lease_owner;
revoke select on app.runs, app.approvals from api_owner;
revoke usage on schema app, app_private, extensions from lease_owner;
revoke usage on schema app_private from api_owner;
revoke usage on schema worker_api from app_worker;
revoke usage on schema api_private from app_api;

delete from supabase_migrations.schema_migrations
 where version in ('20261205140000', '20261205140100', '20261205150000');

commit;
