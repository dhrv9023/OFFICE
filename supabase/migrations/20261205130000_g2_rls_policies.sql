-- Phase 2.9 G2: row level security for the API role, membership helpers, owner invariant.
--
-- Trust boundary (worker design §8): the API verifies the user's JWT, then sets
-- `request.jwt.claims` transaction-locally and switches to app_api. The database
-- cannot tell a verified subject from an invented one: RLS here protects against API
-- BUGS (wrong organization, missing or insufficient membership), not API compromise.
--
-- Read floors are UNIFORM (viewer) for everything the command workspace contains:
-- the command path loads the whole aggregate as the requesting user, so a partially
-- hidden aggregate would make domain checks wrong. Admin-only display rules are API
-- response shaping (G4). Tables outside the aggregate keep stricter read floors.
-- Writes need an ACTIVE membership with the table's floor and an ACTIVE organization.
-- Browser roles, service_role and app_worker get no policy at all (and no grants).

-- ── Identity of the request ─────────────────────────────────────────────────
-- The verified subject, or NULL. Only a user token (role = authenticated) counts;
-- a service or anon token never maps to a user.
create function app.request_user_id() returns uuid
language sql stable security invoker set search_path = pg_catalog, pg_temp as $$
  select case
    when claims ->> 'role' = 'authenticated'
     and claims ->> 'sub' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then (claims ->> 'sub')::uuid
  end
  from (select nullif(current_setting('request.jwt.claims', true), '')::jsonb as claims) c
$$;

create function app.role_rank(p_role text) returns int
language sql immutable security invoker set search_path = pg_catalog, pg_temp as $$
  select case p_role
    when 'viewer' then 0 when 'member' then 1 when 'manager' then 2
    when 'admin' then 3 when 'owner' then 4 end
$$;

-- ── Membership checks (SECURITY DEFINER, owner api_owner, not BYPASSRLS) ────
-- api_owner sees only the requesting user's own membership rows (its policy below),
-- which is all these checks need.
grant usage on schema app to api_owner;
grant select on app.memberships, app.organizations to api_owner;

create function app.is_member(p_org text, p_min_role text) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select exists (
    select 1 from app.memberships m
     where m.organization_id = p_org
       and m.user_id = app.request_user_id()
       and m.status = 'active'
       and app.role_rank(m.role) >= app.role_rank(p_min_role))
$$;

create function app.can_write(p_org text, p_min_role text) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select app.is_member(p_org, p_min_role)
     and exists (select 1 from app.organizations o where o.id = p_org and o.status = 'active')
$$;

-- Taking ownership needs CREATE on the schema; granted only around the change.
grant create on schema app to api_owner;
alter function app.is_member(text, text) owner to api_owner;
alter function app.can_write(text, text) owner to api_owner;
revoke create on schema app from api_owner;

revoke execute on function app.request_user_id(), app.role_rank(text), app.is_member(text, text),
  app.can_write(text, text) from public;
grant execute on function app.request_user_id(), app.role_rank(text) to app_api, api_owner;
grant execute on function app.is_member(text, text), app.can_write(text, text) to app_api;

-- api_owner's own view: the requesting user's memberships, and the organizations they belong to.
create policy memberships_api_owner_self on app.memberships for select to api_owner
  using (user_id = app.request_user_id());
create policy organizations_api_owner_member on app.organizations for select to api_owner
  using (exists (select 1 from app.memberships m
                  where m.organization_id = organizations.id and m.user_id = app.request_user_id()));

-- ── app_api policies ────────────────────────────────────────────────────────
-- Aggregate tables: read viewer; write member (admin where the matrix says so).
do $$
declare
  spec record;
begin
  for spec in
    select * from (values
      ('departments', 'member'), ('employees', 'member'), ('projects', 'member'),
      ('tasks', 'member'), ('task_dependencies', 'member'), ('meetings', 'member'),
      ('meeting_participants', 'member'), ('activity', 'member'), ('notifications', 'member'),
      ('access_profiles', 'admin'), ('approvals', 'member'), ('executions', 'member'),
      ('agent_configs', 'admin'), ('messages', 'member'), ('plans', 'member'),
      ('plan_assignments', 'member'), ('organization_settings', 'admin')
    ) v(tbl, write_floor)
  loop
    execute format(
      'create policy %I on app.%I for select to app_api using (app.is_member(organization_id, %L))',
      spec.tbl || '_read', spec.tbl, 'viewer');
    execute format(
      'create policy %I on app.%I for insert to app_api with check (app.can_write(organization_id, %L))',
      spec.tbl || '_insert', spec.tbl, spec.write_floor);
    execute format(
      'create policy %I on app.%I for update to app_api using (app.can_write(organization_id, %L)) with check (app.can_write(organization_id, %L))',
      spec.tbl || '_update', spec.tbl, spec.write_floor, spec.write_floor);
    execute format(
      'create policy %I on app.%I for delete to app_api using (app.can_write(organization_id, %L))',
      spec.tbl || '_delete', spec.tbl, spec.write_floor);
  end loop;
end $$;

-- Runs (own store; matrix: manager) and provider configurations (admin): read = write floor.
do $$
declare
  spec record;
begin
  for spec in select * from (values ('runs', 'manager'), ('provider_configurations', 'admin')) v(tbl, floor)
  loop
    execute format('create policy %I on app.%I for select to app_api using (app.is_member(organization_id, %L))',
      spec.tbl || '_read', spec.tbl, spec.floor);
    execute format('create policy %I on app.%I for insert to app_api with check (app.can_write(organization_id, %L))',
      spec.tbl || '_insert', spec.tbl, spec.floor);
    execute format('create policy %I on app.%I for update to app_api using (app.can_write(organization_id, %L)) with check (app.can_write(organization_id, %L))',
      spec.tbl || '_update', spec.tbl, spec.floor, spec.floor);
    execute format('create policy %I on app.%I for delete to app_api using (app.can_write(organization_id, %L))',
      spec.tbl || '_delete', spec.tbl, spec.floor);
  end loop;
end $$;

-- Organizations: members see their own; the revision (aggregate CAS) is bumped by writers.
create policy organizations_read on app.organizations for select to app_api
  using (app.is_member(id, 'viewer'));
create policy organizations_revision on app.organizations for update to app_api
  using (app.can_write(id, 'member')) with check (app.can_write(id, 'member'));

-- Identity tables (read-only for app_api; writes via api_private functions in G4).
create policy memberships_read on app.memberships for select to app_api
  using (app.is_member(organization_id, 'viewer'));
create policy profiles_read on app.profiles for select to app_api
  using (
    user_id = app.request_user_id()
    or exists (
      select 1 from app.memberships theirs
       where theirs.user_id = profiles.user_id
         and app.is_member(theirs.organization_id, 'viewer'))
  );
create policy invitations_read on app.invitations for select to app_api
  using (app.is_member(organization_id, 'admin'));
create policy usage_records_read on app.usage_records for select to app_api
  using (app.is_member(organization_id, 'admin'));
create policy credentials_meta_read on app.credentials_meta for select to app_api
  using (app.is_member(organization_id, 'admin'));

-- Command idempotency log: a user reads and appends only their own entries.
create policy command_log_read on app.command_log for select to app_api
  using (actor_kind = 'user' and actor_id = app.request_user_id()::text
         and app.is_member(organization_id, 'viewer'));
create policy command_log_insert on app.command_log for insert to app_api
  with check (actor_kind = 'user' and actor_id = app.request_user_id()::text
              and app.can_write(organization_id, 'member'));

-- Outbox: appended with commands (no read for app_api: no SELECT grant).
create policy event_outbox_insert on app.event_outbox for insert to app_api
  with check (app.can_write(organization_id, 'member'));

-- ── Owner invariant: every live organization keeps at least one active owner ─
-- Checked at COMMIT (deferred), so a transfer can add the new owner before demoting
-- the old one. SECURITY INVOKER: the writer must see the organization's memberships;
-- a writer with partial visibility sees fewer owners and therefore fails CLOSED.
create function app_private.assert_organization_has_owner() returns trigger
language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
declare
  v_org text;
begin
  if tg_table_name = 'organizations' then
    v_org := new.id;
  else
    v_org := coalesce(new.organization_id, old.organization_id);
  end if;
  if exists (select 1 from app.organizations o where o.id = v_org and o.status <> 'deleted')
     and not exists (select 1 from app.memberships m
                      where m.organization_id = v_org and m.role = 'owner' and m.status = 'active') then
    raise exception using errcode = 'P0402',
      message = 'organization_needs_owner',
      detail = format('Organization %s would have no active owner.', v_org);
  end if;
  return null;
end $$;
revoke execute on function app_private.assert_organization_has_owner() from public;

create constraint trigger memberships_keep_an_owner
  after insert or update or delete on app.memberships
  deferrable initially deferred
  for each row execute function app_private.assert_organization_has_owner();
create constraint trigger organizations_need_an_owner
  after insert or update of status on app.organizations
  deferrable initially deferred
  for each row execute function app_private.assert_organization_has_owner();
