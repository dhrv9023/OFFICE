-- Phase 2.9 G2 policy catalog checks. Run: npx supabase test db (local stack).
-- Read-only; rolled back. Behavioural isolation is proven by tests/db/g2.rls.test.ts.

begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(6);

-- Policies exist only for the API role and the narrow owner roles (never PUBLIC,
-- anon, authenticated, service_role or the worker). G3 (2026-12-05) added
-- lease_owner, the NOLOGIN owner of the worker functions; its policies are
-- constrained separately in supabase/tests/g3_jobs.test.sql.
select is_empty(
  $$ select schemaname || '.' || tablename || ':' || policyname || ' to ' || array_to_string(roles, ',')
       from pg_policies
      where schemaname in ('app', 'app_private', 'api_private', 'worker_api')
        and not (roles <@ array['app_api', 'api_owner', 'lease_owner']::name[]) $$,
  'every policy targets only app_api, api_owner or lease_owner'
);

-- Every privilege app_api holds on a table is backed by at least one app_api policy
-- for that command (otherwise the grant is dead, or RLS is silently relied on).
select is_empty(
  $$ select g.table_name || ' ' || g.privilege_type
       from information_schema.role_table_grants g
      where g.grantee = 'app_api' and g.table_schema = 'app'
        and not exists (
          select 1 from pg_policies p
           where p.schemaname = 'app' and p.tablename = g.table_name and 'app_api' = any (p.roles)
             and (p.cmd = 'ALL' or p.cmd = g.privilege_type)) $$,
  'every app_api table privilege has a matching app_api policy'
);

-- Column-level UPDATE (organizations.revision) is covered by an UPDATE policy.
select ok(
  exists (select 1 from pg_policies where schemaname = 'app' and tablename = 'organizations'
           and cmd = 'UPDATE' and 'app_api' = any (roles)),
  'organizations has an UPDATE policy for the revision column grant'
);

-- The membership helpers are SECURITY DEFINER, owned by api_owner, with a fixed search_path.
select is(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app' and p.proname in ('is_member', 'can_write')
      and p.prosecdef and pg_get_userbyid(p.proowner) = 'api_owner'
      and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%')),
  2, 'is_member and can_write are definer functions owned by api_owner with a search_path'
);

-- api_owner kept no CREATE on schema app after taking ownership.
select ok(not has_schema_privilege('api_owner', 'app', 'CREATE'), 'api_owner has no CREATE on schema app');

-- The owner invariant triggers exist and are deferred.
select is(
  (select count(*)::int from pg_trigger t
    where t.tgname in ('memberships_keep_an_owner', 'organizations_need_an_owner')
      and t.tgconstraint <> 0 and t.tgdeferrable and t.tginitdeferred),
  2, 'owner invariant constraint triggers exist, deferrable initially deferred'
);

select * from finish();
rollback;
