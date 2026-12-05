-- Phase 2.9 G1 (4/4): grants, revokes, RLS enabled and FORCED everywhere.
--
-- With RLS forced and no policies yet, every non-BYPASSRLS role (app_api included)
-- sees and writes NOTHING until G2 adds policies: the safe default.
-- Browser roles (anon, authenticated) and service_role get no privileges on any
-- application object (W2: no browser PostgREST access).
-- app_worker gets NOTHING here: its only access will be worker_api functions (G3).

-- 1. Belt and braces: remove anything an event trigger or default may have granted.
revoke all on all tables in schema app, app_private, api_private, worker_api
  from public, anon, authenticated, service_role, app_worker;
revoke all on all sequences in schema app, app_private, api_private, worker_api
  from public, anon, authenticated, service_role, app_worker;

-- 2. RLS on every table of the application schemas (catalog check 1).
do $$
declare
  t record;
begin
  for t in
    select n.nspname, c.relname
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname in ('app', 'app_private', 'api_private', 'worker_api') and c.relkind in ('r', 'p')
  loop
    execute format('alter table %I.%I enable row level security', t.nspname, t.relname);
    execute format('alter table %I.%I force row level security', t.nspname, t.relname);
  end loop;
end $$;

-- 3. The API role: usage on `app`, DML under RLS (policies in G2).
grant usage on schema app to app_api;

-- Workspace data and settings: read and write (fine-grained rules are the domain's).
grant select, insert, update, delete on
  app.departments, app.employees, app.projects, app.tasks, app.task_dependencies,
  app.meetings, app.meeting_participants, app.activity, app.notifications,
  app.access_profiles, app.approvals, app.executions, app.agent_configs, app.messages,
  app.plans, app.plan_assignments, app.organization_settings, app.runs,
  app.provider_configurations
  to app_api;

-- Read-only for the API role: changed only through narrow functions (G2+) or by other owners.
grant select on
  app.organizations, app.profiles, app.memberships, app.invitations,
  app.usage_records, app.credentials_meta
  to app_api;

-- Append/lookup only.
grant select, insert on app.command_log to app_api;
grant insert on app.event_outbox to app_api;

-- The organization revision is the aggregate compare-and-set (G4 command path).
grant update (revision) on app.organizations to app_api;
