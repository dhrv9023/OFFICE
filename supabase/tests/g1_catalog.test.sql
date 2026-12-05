-- Phase 2.9 G1 catalog checks (docs/PHASE_2_9_DATABASE_PRIVILEGE_MATRIX.md §4).
-- Run: npx supabase test db   (local stack). Read-only; wrapped in a rolled-back transaction.
-- The FK-vs-REFERENCES drift check (§4.8) and the PostgREST exposure check (§4.9)
-- live in tests/db (they need the TypeScript REFERENCES and HTTP).

begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(21);

-- Our schemas.
create temporary table g1_schemas (name text) on commit drop;
insert into g1_schemas values ('app'), ('app_private'), ('api_private'), ('worker_api');

select has_schema(s) from (values ('app'), ('app_private'), ('api_private'), ('worker_api')) v(s);

-- §4.1 RLS enabled and FORCED on every table.
select is_empty(
  $$ select n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname in (select name from g1_schemas) and c.relkind in ('r', 'p')
        and not (c.relrowsecurity and c.relforcerowsecurity) $$,
  '4.1 every application table has RLS enabled and forced'
);

-- §4.2 no permissive-everything policy.
select is_empty(
  $$ select schemaname || '.' || tablename || ':' || policyname from pg_policies
      where schemaname in (select name from g1_schemas)
        and (btrim(coalesce(qual, '')) in ('true', '(true)') or btrim(coalesce(with_check, '')) in ('true', '(true)')) $$,
  '4.2 no USING (true) / WITH CHECK (true) policy'
);

-- §4.3 browser roles, service_role and PUBLIC: nothing on our schemas or their objects.
select is_empty(
  $$ select r.rolname || ' on schema ' || s.name from pg_roles r cross join g1_schemas s
      where r.rolname in ('anon', 'authenticated', 'service_role') and has_schema_privilege(r.oid, s.name, 'USAGE') $$,
  '4.3a anon/authenticated/service_role have no USAGE on application schemas'
);
select is_empty(
  $$ select n.nspname || ' (PUBLIC)' from pg_namespace n
      where n.nspname in (select name from g1_schemas)
        and exists (select 1 from aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a where a.grantee = 0) $$,
  '4.3b PUBLIC has no privilege on application schemas'
);
select is_empty(
  $$ select grantee || ' ' || privilege_type || ' ' || table_schema || '.' || table_name
       from information_schema.role_table_grants
      where table_schema in (select name from g1_schemas)
        and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC') $$,
  '4.3c no table privilege for anon/authenticated/service_role/PUBLIC'
);
select is_empty(
  $$ select r.rolname || ' ' || n.nspname || '.' || c.relname from pg_class c
       join pg_namespace n on n.oid = c.relnamespace cross join pg_roles r
      where n.nspname in (select name from g1_schemas) and c.relkind = 'S'
        and r.rolname in ('anon', 'authenticated', 'service_role')
        and has_sequence_privilege(r.oid, c.oid, 'USAGE,SELECT,UPDATE') $$,
  '4.3d no sequence privilege for anon/authenticated/service_role'
);
select is_empty(
  $$ select n.nspname || '.' || p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in (select name from g1_schemas)
        and (p.proacl is null
             or exists (select 1 from aclexplode(p.proacl) a
                         where a.grantee = 0 or a.grantee in (select oid from pg_roles
                               where rolname in ('anon', 'authenticated', 'service_role')))) $$,
  '4.3e no function in application schemas is executable by PUBLIC/anon/authenticated/service_role'
);

-- §4.4 nothing of ours in public; no default ACL in our schemas that grants to those roles.
select is_empty(
  $$ select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
        and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass
                         and d.objid = c.oid and d.deptype = 'e') $$,
  '4.4a no table/view/sequence in public'
);
select is_empty(
  $$ select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass
                         and d.objid = p.oid and d.deptype = 'e') $$,
  '4.4b no function in public'
);
select is_empty(
  $$ select n.nspname || ' ' || d.defaclobjtype::text || ' ' || a.grantee::regrole::text
       from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace
            cross join lateral aclexplode(d.defaclacl) a
      where n.nspname in (select name from g1_schemas)
        and (a.grantee = 0 or a.grantee in (select oid from pg_roles
             where rolname in ('anon', 'authenticated', 'service_role'))) $$,
  '4.4c no default privilege in application schemas grants to PUBLIC/anon/authenticated/service_role'
);

-- §4.5 definer functions: fixed search_path, allow-listed owner, not PUBLIC-executable.
select is_empty(
  $$ select n.nspname || '.' || p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in (select name from g1_schemas) and p.prosecdef
        and (p.proconfig is null or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%')
             or pg_get_userbyid(p.proowner) not in ('lease_owner', 'credential_owner', 'api_owner')) $$,
  '4.5 every SECURITY DEFINER function has a search_path and an allow-listed owner'
);

-- §4.6 application roles: not superuser, not BYPASSRLS, not members of privileged/browser roles.
select is_empty(
  $$ select rolname from pg_roles
      where rolname in ('app_api', 'app_worker', 'lease_owner', 'credential_owner', 'api_owner')
        and (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb) $$,
  '4.6a application roles are not superuser, BYPASSRLS, CREATEROLE or CREATEDB'
);
select is_empty(
  $$ select m.rolname || ' member of ' || g.rolname from pg_auth_members a
       join pg_roles m on m.oid = a.member join pg_roles g on g.oid = a.roleid
      where m.rolname in ('app_api', 'app_worker', 'lease_owner', 'credential_owner', 'api_owner')
        and g.rolname in ('service_role', 'postgres', 'supabase_admin', 'authenticated', 'anon', 'authenticator') $$,
  '4.6b application roles are not members of privileged or browser roles'
);
select is(
  (select count(*)::int from pg_roles
    where rolname in ('app_api', 'app_worker', 'lease_owner', 'credential_owner', 'api_owner')),
  5, '4.6c all five application roles exist'
);

-- §4.7 Vault: no application role except credential_owner may read decrypted secrets.
select is_empty(
  $$ select rolname from pg_roles
      where rolname in ('app_api', 'app_worker', 'lease_owner', 'api_owner', 'anon', 'authenticated')
        and (has_schema_privilege(oid, 'vault', 'USAGE')
             or has_table_privilege(oid, 'vault.decrypted_secrets', 'SELECT')) $$,
  '4.7 only privileged roles (and later credential_owner) can read vault.decrypted_secrets'
);

-- Worker: no table privilege anywhere in our schemas (its access will be functions only, G3).
select is_empty(
  $$ select privilege_type || ' ' || table_schema || '.' || table_name from information_schema.role_table_grants
      where grantee = 'app_worker' and table_schema in (select name from g1_schemas) $$,
  'worker role has no table privilege in application schemas'
);

-- Tenancy invariant: every application table has a NOT NULL organization_id that
-- leads its primary key. Exempt by design: organizations (its own id IS the tenant)
-- and profiles (keyed by user; a user may belong to many organizations).
select is_empty(
  $$ select n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'app' and c.relkind = 'r' and c.relname not in ('organizations', 'profiles')
        and not exists (
          select 1 from pg_index i join pg_attribute a on a.attrelid = c.oid and a.attnum = i.indkey[0]
           where i.indrelid = c.oid and i.indisprimary and a.attname = 'organization_id' and a.attnotnull) $$,
  'every tenant table has a NOT NULL organization_id leading its primary key'
);

select * from finish();
rollback;
