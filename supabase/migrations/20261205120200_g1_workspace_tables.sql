-- Phase 2.9 G1 (3/4): the 13 workspace collections + join tables.
--
-- Classification: docs/PHASE_2_9_PLAN.md §2 (from src/domain/rules/tenancy.ts REFERENCES).
--  - LIVE references: composite foreign keys (organization_id, ref) → (organization_id, id),
--    so a row can never point into another organization. All are
--    DEFERRABLE INITIALLY DEFERRED: the domain decides deletion semantics (a command's
--    change set removes or clears references itself); the database guarantees that the
--    COMMITTED state has no dangling live reference. Cycles (department.lead ↔
--    employee.department, employee.currentTask ↔ task.assignee, approval ↔ execution)
--    need deferral anyway.
--  - HISTORY references: plain columns, no foreign key (they may outlive their target).
-- Every reference column is CHECK-ed against the same field in `body`.
-- Ordered collections keep insertion order with `seq` (identity).

create table app.departments (
  organization_id text not null references app.organizations (id) on delete restrict,
  id text not null check (id = body ->> 'id'),
  lead_id text check (lead_id is not distinct from body ->> 'leadId'),
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (organization_id, id)
);

create table app.employees (
  organization_id text not null references app.organizations (id) on delete restrict,
  id text not null check (id = body ->> 'id'),
  department_id text not null check (department_id = body ->> 'departmentId'),
  current_task_id text check (current_task_id is not distinct from body ->> 'currentTaskId'),
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (organization_id, id)
);

create table app.projects (
  organization_id text not null references app.organizations (id) on delete restrict,
  id text not null check (id = body ->> 'id'),
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (organization_id, id)
);

create table app.tasks (
  organization_id text not null references app.organizations (id) on delete restrict,
  id text not null check (id = body ->> 'id'),
  project_id text not null check (project_id = body ->> 'projectId'),
  department_id text not null check (department_id = body ->> 'departmentId'),
  assignee_id text check (assignee_id is not distinct from body ->> 'assigneeId'),
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (organization_id, id)
);

-- tasks.dependencies[] (live) as rows.
create table app.task_dependencies (
  organization_id text not null references app.organizations (id) on delete restrict,
  task_id text not null,
  depends_on_task_id text not null,
  primary key (organization_id, task_id, depends_on_task_id)
);

create table app.meetings (
  organization_id text not null references app.organizations (id) on delete restrict,
  id text not null check (id = body ->> 'id'),
  project_id text check (project_id is not distinct from body ->> 'projectId'),
  -- followUpTaskIds[] is HISTORY: kept in the body only.
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (organization_id, id)
);

-- meetings.participantIds[] (live) as rows.
create table app.meeting_participants (
  organization_id text not null references app.organizations (id) on delete restrict,
  meeting_id text not null,
  employee_id text not null,
  primary key (organization_id, meeting_id, employee_id)
);

create table app.activity (
  organization_id text not null references app.organizations (id) on delete restrict,
  id text not null check (id = body ->> 'id'),
  seq bigint generated always as identity,
  -- HISTORY references (no foreign key).
  project_id text check (project_id is not distinct from body ->> 'projectId'),
  task_id text check (task_id is not distinct from body ->> 'taskId'),
  employee_id text check (employee_id is not distinct from body ->> 'employeeId'),
  meeting_id text check (meeting_id is not distinct from body ->> 'meetingId'),
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  primary key (organization_id, id)
);

create table app.notifications (
  organization_id text not null references app.organizations (id) on delete restrict,
  id text not null check (id = body ->> 'id'),
  seq bigint generated always as identity,
  -- HISTORY reference to any entity kind (no foreign key).
  related_entity_id text check (related_entity_id is not distinct from body ->> 'relatedEntityId'),
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (organization_id, id)
);

create table app.access_profiles (
  organization_id text not null references app.organizations (id) on delete restrict,
  employee_id text not null check (employee_id = body ->> 'employeeId'),
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (organization_id, employee_id)
);

create table app.approvals (
  organization_id text not null references app.organizations (id) on delete restrict,
  id text not null check (id = body ->> 'id'),
  seq bigint generated always as identity,
  requester_id text not null check (requester_id = body ->> 'requesterId'),
  execution_id text not null check (execution_id = body ->> 'executionId'),
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (organization_id, id)
);

create table app.executions (
  organization_id text not null references app.organizations (id) on delete restrict,
  id text not null check (id = body ->> 'id'),
  seq bigint generated always as identity,
  actor_id text not null check (actor_id = body ->> 'actorId'),
  approval_id text check (approval_id is not distinct from body ->> 'approvalId'),
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (organization_id, id)
);

create table app.agent_configs (
  organization_id text not null references app.organizations (id) on delete restrict,
  employee_id text not null check (employee_id = body ->> 'employeeId'),
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (organization_id, employee_id)
);

-- messages.from / .to are an employee id or the literal 'user' (the founder).
-- Mirrors REFERENCES.messages exactly: only 'user' is exempt, any other value is an
-- employee reference (ActorId also admits 'system', which the TS boundary would
-- reject as unresolved too, so both layers agree).
create table app.messages (
  organization_id text not null references app.organizations (id) on delete restrict,
  id text not null check (id = body ->> 'id'),
  seq bigint generated always as identity,
  from_employee_id text,
  to_employee_id text,
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (organization_id, id),
  check (
    (body ->> 'from' = 'user' and from_employee_id is null)
    or (body ->> 'from' <> 'user' and from_employee_id = body ->> 'from')
  ),
  check (
    (body ->> 'to' = 'user' and to_employee_id is null)
    or (body ->> 'to' <> 'user' and to_employee_id = body ->> 'to')
  )
);

create table app.plans (
  organization_id text not null references app.organizations (id) on delete restrict,
  id text not null check (id = body ->> 'id'),
  seq bigint generated always as identity,
  -- HISTORY reference.
  project_id text check (project_id is not distinct from body ->> 'projectId'),
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (organization_id, id)
);

-- plans.assignments[] as rows: employee and department are LIVE, the task is HISTORY.
create table app.plan_assignments (
  organization_id text not null references app.organizations (id) on delete restrict,
  plan_id text not null,
  assignment_id text not null check (char_length(assignment_id) between 1 and 40),
  employee_id text not null,
  department_id text not null,
  task_id text,
  primary key (organization_id, plan_id, assignment_id)
);

-- ── Live references: composite, deferrable foreign keys ──────────────────────
alter table app.departments add constraint departments_lead_fk
  foreign key (organization_id, lead_id) references app.employees (organization_id, id)
  deferrable initially deferred;
alter table app.employees add constraint employees_department_fk
  foreign key (organization_id, department_id) references app.departments (organization_id, id)
  deferrable initially deferred;
alter table app.employees add constraint employees_current_task_fk
  foreign key (organization_id, current_task_id) references app.tasks (organization_id, id)
  deferrable initially deferred;
alter table app.tasks add constraint tasks_project_fk
  foreign key (organization_id, project_id) references app.projects (organization_id, id)
  deferrable initially deferred;
alter table app.tasks add constraint tasks_department_fk
  foreign key (organization_id, department_id) references app.departments (organization_id, id)
  deferrable initially deferred;
alter table app.tasks add constraint tasks_assignee_fk
  foreign key (organization_id, assignee_id) references app.employees (organization_id, id)
  deferrable initially deferred;
alter table app.task_dependencies add constraint task_dependencies_task_fk
  foreign key (organization_id, task_id) references app.tasks (organization_id, id)
  deferrable initially deferred;
alter table app.task_dependencies add constraint task_dependencies_depends_on_fk
  foreign key (organization_id, depends_on_task_id) references app.tasks (organization_id, id)
  deferrable initially deferred;
alter table app.meetings add constraint meetings_project_fk
  foreign key (organization_id, project_id) references app.projects (organization_id, id)
  deferrable initially deferred;
alter table app.meeting_participants add constraint meeting_participants_meeting_fk
  foreign key (organization_id, meeting_id) references app.meetings (organization_id, id)
  deferrable initially deferred;
alter table app.meeting_participants add constraint meeting_participants_employee_fk
  foreign key (organization_id, employee_id) references app.employees (organization_id, id)
  deferrable initially deferred;
alter table app.access_profiles add constraint access_profiles_employee_fk
  foreign key (organization_id, employee_id) references app.employees (organization_id, id)
  deferrable initially deferred;
alter table app.approvals add constraint approvals_requester_fk
  foreign key (organization_id, requester_id) references app.employees (organization_id, id)
  deferrable initially deferred;
alter table app.approvals add constraint approvals_execution_fk
  foreign key (organization_id, execution_id) references app.executions (organization_id, id)
  deferrable initially deferred;
alter table app.executions add constraint executions_actor_fk
  foreign key (organization_id, actor_id) references app.employees (organization_id, id)
  deferrable initially deferred;
alter table app.executions add constraint executions_approval_fk
  foreign key (organization_id, approval_id) references app.approvals (organization_id, id)
  deferrable initially deferred;
alter table app.agent_configs add constraint agent_configs_employee_fk
  foreign key (organization_id, employee_id) references app.employees (organization_id, id)
  deferrable initially deferred;
alter table app.messages add constraint messages_from_employee_fk
  foreign key (organization_id, from_employee_id) references app.employees (organization_id, id)
  deferrable initially deferred;
alter table app.messages add constraint messages_to_employee_fk
  foreign key (organization_id, to_employee_id) references app.employees (organization_id, id)
  deferrable initially deferred;
alter table app.plan_assignments add constraint plan_assignments_plan_fk
  foreign key (organization_id, plan_id) references app.plans (organization_id, id)
  deferrable initially deferred;
alter table app.plan_assignments add constraint plan_assignments_employee_fk
  foreign key (organization_id, employee_id) references app.employees (organization_id, id)
  deferrable initially deferred;
alter table app.plan_assignments add constraint plan_assignments_department_fk
  foreign key (organization_id, department_id) references app.departments (organization_id, id)
  deferrable initially deferred;
-- Platform table defined in migration 2: a run belongs to an employee (live).
alter table app.runs add constraint runs_employee_fk
  foreign key (organization_id, employee_id) references app.employees (organization_id, id)
  deferrable initially deferred;
