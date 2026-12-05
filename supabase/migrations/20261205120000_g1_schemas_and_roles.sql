-- Phase 2.9 G1 (1/4): schemas and roles.
--
-- Design: docs/PHASE_2_9_WORKER_SECURITY_DESIGN.md §2, docs/PHASE_2_9_DATABASE_PRIVILEGE_MATRIX.md.
-- Invariant: no application object lives in `public` (Supabase default privileges
-- there grant anon/authenticated full DML and EXECUTE; verified, probe P4).
--
-- Roles are created NOLOGIN. LOGIN and passwords for app_api / app_worker are set
-- per environment outside migrations (never a password in source). The migration
-- role (postgres) is granted membership so tests can `SET ROLE` to them.

create schema if not exists app;
comment on schema app is 'Phase 2.9: tenant tables. Not exposed through PostgREST (W2).';
create schema if not exists app_private;
comment on schema app_private is 'Phase 2.9: internal tables and helpers. Never exposed.';
create schema if not exists api_private;
comment on schema api_private is 'Phase 2.9: functions the API role may execute (from G2/G3).';
create schema if not exists worker_api;
comment on schema worker_api is 'Phase 2.9: functions the worker role may execute (from G3).';

do $$
declare
  r text;
begin
  foreach r in array array['app_api', 'app_worker', 'lease_owner', 'credential_owner', 'api_owner'] loop
    if not exists (select 1 from pg_roles where rolname = r) then
      execute format('create role %I nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls', r);
    else
      execute format('alter role %I nosuperuser nocreatedb nocreaterole nobypassrls', r);
    end if;
  end loop;
end $$;

comment on role app_api is 'Phase 2.9: the API process after JWT verification. RLS applies.';
comment on role app_worker is 'Phase 2.9: the cloud worker. EXECUTE on worker_api only; no table privileges.';
comment on role lease_owner is 'Phase 2.9: owns lease/run functions (G3). NOLOGIN.';
comment on role credential_owner is 'Phase 2.9: owns worker_api.resolve_credential only (G5). NOLOGIN.';
comment on role api_owner is 'Phase 2.9: owns api_private functions. NOLOGIN.';

-- Lets migrations and tests (running as postgres) switch to these roles.
grant app_api, app_worker, lease_owner, credential_owner, api_owner to postgres;

-- Nothing in our schemas for anyone by default.
revoke all on schema app, app_private, api_private, worker_api from public;
revoke all on schema app, app_private, api_private, worker_api from anon, authenticated, service_role;

alter default privileges for role postgres in schema app, app_private, api_private, worker_api
  revoke all on tables from public, anon, authenticated, service_role;
alter default privileges for role postgres in schema app, app_private, api_private, worker_api
  revoke all on sequences from public, anon, authenticated, service_role;
-- Note: a per-schema default cannot remove PostgreSQL's GLOBAL default (EXECUTE on
-- functions to PUBLIC); revoking it globally would also strip extension functions
-- (e.g. pgTAP). Functions are protected instead by (1) no USAGE on these schemas for
-- PUBLIC/anon/authenticated/service_role, and (2) an explicit REVOKE EXECUTE ... FROM
-- PUBLIC on every function we create, asserted by the catalog test (check 5).
alter default privileges for role postgres in schema app, app_private, api_private, worker_api
  revoke all on functions from anon, authenticated, service_role;
