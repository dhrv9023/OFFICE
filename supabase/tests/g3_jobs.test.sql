-- Phase 2.9 G3 catalog checks: job tables, D1 scoping, owner roles, function grants.
-- Run: npm run test:db:sql (local stack). Read-only; rolled back.
-- Behaviour (leases, claims, races) is proven by tests/db/g3.*.test.ts.

begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(20);

-- ── Tables ──────────────────────────────────────────────────────────────────
select has_table('app_private', 'jobs', 'jobs table exists in app_private');
select is_empty(
  $$ select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'app_private' and c.relkind = 'r'
        and c.relname in ('jobs', 'executors', 'organization_job_limits', 'job_events', 'claim_attempt_failures')
        and not (c.relrowsecurity and c.relforcerowsecurity) $$,
  'every G3 table has RLS enabled and forced'
);
select ok(
  exists (select 1 from pg_constraint where conrelid = 'app_private.jobs'::regclass and contype = 'u'
           and pg_get_constraintdef(oid) = 'UNIQUE (organization_id, run_id)'),
  'one job per run (unique organization_id, run_id)'
);
select ok(
  exists (select 1 from pg_indexes where schemaname = 'app_private' and indexname = 'jobs_one_executing_per_employee'
           and indexdef like '%UNIQUE%' and indexdef like '%claimed%running%'),
  'at most one executing job per employee (unique partial index)'
);
select ok(
  exists (select 1 from pg_trigger where tgrelid = 'app_private.jobs'::regclass
           and tgname = 'jobs_enforce_transition' and not tgisinternal),
  'state transitions are enforced by a trigger'
);
-- Raw tokens are never stored: no text column could hold one; hashes are 32 bytes.
select is_empty(
  $$ select table_name || '.' || column_name from information_schema.columns
      where table_schema = 'app_private' and column_name ~ 'token' and data_type <> 'bytea' $$,
  'no token column of a non-hash type in app_private'
);
select is_empty(
  $$ select column_name from information_schema.columns
      where table_schema = 'app_private' and table_name in ('job_events', 'claim_attempt_failures')
        and column_name ~ '(token|hash|secret)' $$,
  'audit tables have no token, hash or secret column'
);

-- ── D1: the cross-organization exception is confined to app_private.jobs ────
select is_empty(
  $$ select tablename || ':' || policyname from pg_policies
      where 'lease_owner' = any (roles) and schemaname = 'app'
        and not (qual like '%validated_lease_org()%' and (with_check is null or with_check like '%validated_lease_org()%')) $$,
  'every lease_owner policy on workspace tables is scoped to the validated lease organization'
);
select is_empty(
  $$ select tablename || ':' || policyname || ':' || cmd from pg_policies
      where 'lease_owner' = any (roles) and schemaname = 'app'
        and not (cmd = 'SELECT' or (tablename = 'runs' and cmd = 'UPDATE')) $$,
  'lease_owner workspace policies are read-only, except updating the leased run'
);
select is_empty(
  $$ select policyname from pg_policies
      where 'lease_owner' = any (roles) and schemaname = 'app_private' and tablename <> 'jobs'
        and qual like '%status = ''queued''%' $$,
  'the queued-jobs visibility (D1) exists only on app_private.jobs'
);

-- ── Nobody can become an owner role ─────────────────────────────────────────
select is_empty(
  $$ select r.rolname || ' can assume ' || o.rolname
       from pg_roles r cross join pg_roles o
      where o.rolname in ('lease_owner', 'api_owner', 'credential_owner')
        and r.rolname in ('anon', 'authenticated', 'authenticator', 'service_role', 'app_api', 'app_worker')
        and (pg_has_role(r.oid, o.oid, 'MEMBER') or pg_has_role(r.oid, o.oid, 'SET')) $$,
  'browser, API, worker and PostgREST roles cannot assume lease_owner/api_owner/credential_owner'
);
select is_empty(
  $$ select m.rolname from pg_auth_members a join pg_roles m on m.oid = a.member join pg_roles g on g.oid = a.roleid
      where g.rolname in ('lease_owner', 'api_owner', 'credential_owner') and m.rolname <> 'postgres' $$,
  'only the migration/admin role is a member of the owner roles'
);
select is_empty(
  $$ select rolname from pg_roles where rolname in ('lease_owner', 'api_owner')
      and (rolcanlogin or rolsuper or rolbypassrls) $$,
  'owner roles are NOLOGIN, not superuser, not BYPASSRLS'
);
select ok(
  not has_schema_privilege('lease_owner', 'worker_api', 'CREATE')
  and not has_schema_privilege('lease_owner', 'app_private', 'CREATE')
  and not has_schema_privilege('api_owner', 'api_private', 'CREATE'),
  'owner roles kept no CREATE on schemas after taking ownership'
);

-- ── Functions: owners, definer, search_path, single grantee ─────────────────
select is_empty(
  $$ select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'worker_api'
        and not (p.prosecdef and pg_get_userbyid(p.proowner) = 'lease_owner'
                 and exists (select 1 from unnest(p.proconfig) c where c = 'search_path=pg_catalog, pg_temp')
                 and has_function_privilege('app_worker', p.oid, 'EXECUTE')
                 and not has_function_privilege('app_api', p.oid, 'EXECUTE')
                 and not has_function_privilege('authenticated', p.oid, 'EXECUTE')
                 and not has_function_privilege('anon', p.oid, 'EXECUTE')
                 and not has_function_privilege('service_role', p.oid, 'EXECUTE')) $$,
  'worker_api: definer, owned by lease_owner, fixed search_path, executable only by app_worker'
);
select is_empty(
  $$ select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'api_private'
        and not (p.prosecdef and pg_get_userbyid(p.proowner) = 'api_owner'
                 and exists (select 1 from unnest(p.proconfig) c where c = 'search_path=pg_catalog, pg_temp')
                 and has_function_privilege('app_api', p.oid, 'EXECUTE')
                 and not has_function_privilege('app_worker', p.oid, 'EXECUTE')
                 and not has_function_privilege('authenticated', p.oid, 'EXECUTE')
                 and not has_function_privilege('anon', p.oid, 'EXECUTE')) $$,
  'api_private: definer, owned by api_owner, fixed search_path, executable only by app_api'
);
select is_empty(
  $$ select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'app_private'
        and (has_function_privilege('app_worker', p.oid, 'EXECUTE')
             or has_function_privilege('app_api', p.oid, 'EXECUTE')
             or has_function_privilege('authenticated', p.oid, 'EXECUTE')) $$,
  'internal lease helpers are not executable by worker, API or browser roles'
);
select is(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'worker_api'),
  8, 'exactly the 8 approved worker functions exist (no credential resolver: D2 → G5)'
);

-- ── Case 16 (worker half), at the privilege level ───────────────────────────
-- Even a buggy worker function cannot write the workspace: its owner holds no
-- INSERT/UPDATE/DELETE on any workspace table except UPDATE on app.runs.
select is_empty(
  $$ select table_name || ' ' || privilege_type from information_schema.role_table_grants
      where grantee = 'lease_owner' and table_schema = 'app'
        and privilege_type in ('INSERT', 'DELETE', 'TRUNCATE')
     union all
     select table_name || ' UPDATE' from information_schema.role_column_grants
      where grantee = 'lease_owner' and table_schema = 'app' and privilege_type = 'UPDATE'
        and table_name <> 'runs' $$,
  'lease_owner cannot insert, delete or update any workspace table except the leased run'
);
select is_empty(
  $$ select table_schema || '.' || table_name || ' ' || privilege_type from information_schema.role_table_grants
      where grantee in ('app_worker', 'app_api', 'anon', 'authenticated', 'service_role')
        and table_schema = 'app_private' $$,
  'worker, API, browser and service roles have no privilege on any app_private table'
);

select * from finish();
rollback;
