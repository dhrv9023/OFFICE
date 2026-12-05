import type pg from 'pg';
import {
  WORKSPACE_COLLECTIONS,
  type ChangeSet,
  type WorkspaceCollection,
} from '@/domain/rules/tenancy';
import type { WorkspaceState } from '@/domain/types';

/*
 * Phase 2.9 G1 TEST SCAFFOLDING: maps a WorkspaceState to the D1 row shape (reference
 * columns + body) and applies a Phase 2.8 ChangeSet as row upserts and deletes.
 * It exists so G1 can prove the schema accepts what the real command handlers
 * produce. It is NOT the production repository: that is G4 work, reviewed then.
 */

type Entity = Record<string, unknown>;
type Row = Record<string, unknown>;

interface JoinSpec {
  readonly table: string;
  readonly parentColumn: string;
  readonly rows: (entity: Entity) => Row[];
}
interface CollectionSpec {
  readonly table: string;
  readonly key: 'id' | 'employeeId';
  readonly keyColumn: 'id' | 'employee_id';
  readonly columns: Readonly<Record<string, (entity: Entity) => unknown>>;
  readonly joins?: readonly JoinSpec[];
}

const field = (name: string) => (entity: Entity) => entity[name] ?? null;
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const employeeOrUser = (name: string) => (entity: Entity) =>
  entity[name] === 'user' ? null : (entity[name] ?? null);

export const COLLECTION_TABLES: Readonly<Record<WorkspaceCollection, CollectionSpec>> = {
  departments: {
    table: 'departments',
    key: 'id',
    keyColumn: 'id',
    columns: { lead_id: field('leadId') },
  },
  employees: {
    table: 'employees',
    key: 'id',
    keyColumn: 'id',
    columns: { department_id: field('departmentId'), current_task_id: field('currentTaskId') },
  },
  projects: { table: 'projects', key: 'id', keyColumn: 'id', columns: {} },
  tasks: {
    table: 'tasks',
    key: 'id',
    keyColumn: 'id',
    columns: {
      project_id: field('projectId'),
      department_id: field('departmentId'),
      assignee_id: field('assigneeId'),
    },
    joins: [
      {
        table: 'task_dependencies',
        parentColumn: 'task_id',
        rows: (task) => strings(task.dependencies).map((id) => ({ depends_on_task_id: id })),
      },
    ],
  },
  meetings: {
    table: 'meetings',
    key: 'id',
    keyColumn: 'id',
    columns: { project_id: field('projectId') },
    joins: [
      {
        table: 'meeting_participants',
        parentColumn: 'meeting_id',
        rows: (meeting) => strings(meeting.participantIds).map((id) => ({ employee_id: id })),
      },
    ],
  },
  activity: {
    table: 'activity',
    key: 'id',
    keyColumn: 'id',
    columns: {
      project_id: field('projectId'),
      task_id: field('taskId'),
      employee_id: field('employeeId'),
      meeting_id: field('meetingId'),
    },
  },
  notifications: {
    table: 'notifications',
    key: 'id',
    keyColumn: 'id',
    columns: { related_entity_id: field('relatedEntityId') },
  },
  accessProfiles: {
    table: 'access_profiles',
    key: 'employeeId',
    keyColumn: 'employee_id',
    columns: {},
  },
  approvals: {
    table: 'approvals',
    key: 'id',
    keyColumn: 'id',
    columns: { requester_id: field('requesterId'), execution_id: field('executionId') },
  },
  executions: {
    table: 'executions',
    key: 'id',
    keyColumn: 'id',
    columns: { actor_id: field('actorId'), approval_id: field('approvalId') },
  },
  agentConfigs: {
    table: 'agent_configs',
    key: 'employeeId',
    keyColumn: 'employee_id',
    columns: {},
  },
  messages: {
    table: 'messages',
    key: 'id',
    keyColumn: 'id',
    columns: { from_employee_id: employeeOrUser('from'), to_employee_id: employeeOrUser('to') },
  },
  plans: {
    table: 'plans',
    key: 'id',
    keyColumn: 'id',
    columns: { project_id: field('projectId') },
    joins: [
      {
        table: 'plan_assignments',
        parentColumn: 'plan_id',
        rows: (plan) =>
          (Array.isArray(plan.assignments) ? (plan.assignments as Entity[]) : []).map((a) => ({
            assignment_id: a.id,
            employee_id: a.employeeId,
            department_id: a.departmentId,
            task_id: a.taskId ?? null,
          })),
      },
    ],
  },
};

/** The entities of a collection, in state order. */
export function entitiesOf(state: WorkspaceState, collection: WorkspaceCollection): Entity[] {
  const value = state[collection] as unknown;
  return Array.isArray(value)
    ? (value as Entity[])
    : Object.values(value as Record<string, Entity>);
}

async function upsert(client: pg.Client, table: string, row: Row, conflict: readonly string[]) {
  const columns = Object.keys(row);
  const values = columns.map((column) =>
    column === 'body' ? JSON.stringify(row[column]) : row[column],
  );
  const placeholders = columns.map((column, i) =>
    column === 'body' ? `$${String(i + 1)}::jsonb` : `$${String(i + 1)}`,
  );
  const updates = columns.filter((column) => !conflict.includes(column));
  await client.query(
    `insert into app.${table} (${columns.join(', ')}) values (${placeholders.join(', ')})
     on conflict (${conflict.join(', ')}) do ${
       updates.length > 0
         ? `update set ${updates.map((column) => `${column} = excluded.${column}`).join(', ')}`
         : 'nothing'
     }`,
    values,
  );
}

async function writeEntity(
  client: pg.Client,
  organizationId: string,
  spec: CollectionSpec,
  entity: Entity,
) {
  const key = String(entity[spec.key]);
  const row: Row = { organization_id: organizationId, [spec.keyColumn]: key };
  for (const [column, read] of Object.entries(spec.columns)) row[column] = read(entity);
  row.body = entity;
  await upsert(client, spec.table, row, ['organization_id', spec.keyColumn]);
  for (const join of spec.joins ?? []) {
    await client.query(
      `delete from app.${join.table} where organization_id = $1 and ${join.parentColumn} = $2`,
      [organizationId, key],
    );
    for (const child of join.rows(entity)) {
      await upsert(
        client,
        join.table,
        { organization_id: organizationId, [join.parentColumn]: key, ...child },
        ['organization_id', join.parentColumn, ...Object.keys(child).slice(0, 1)],
      );
    }
  }
}

async function deleteEntity(
  client: pg.Client,
  organizationId: string,
  spec: CollectionSpec,
  key: string,
) {
  for (const join of spec.joins ?? []) {
    await client.query(
      `delete from app.${join.table} where organization_id = $1 and ${join.parentColumn} = $2`,
      [organizationId, key],
    );
  }
  await client.query(
    `delete from app.${spec.table} where organization_id = $1 and ${spec.keyColumn} = $2`,
    [organizationId, key],
  );
}

/**
 * Inserts a whole workspace (organization, settings, every collection). Since G2 an
 * organization must keep an active owner (checked at commit), so an owner membership
 * is added: for `ownerId` if given, otherwise for a throwaway auth user created in the
 * caller's (rolled-back) transaction.
 */
export async function insertWorkspace(
  client: pg.Client,
  state: WorkspaceState,
  options: { readonly ownerId?: string } = {},
) {
  const org = state.organization;
  await client.query(
    `insert into app.organizations (id, name, slug, status, created_at) values ($1, $2, $3, $4, $5)`,
    [org.id, org.name, org.slug, org.status, org.createdAt],
  );
  const ownerId =
    options.ownerId ??
    (
      await client.query<{ id: string }>(
        `insert into auth.users (id, email, aud, role)
         values (gen_random_uuid(), 'owner-' || gen_random_uuid() || '@fixture.test', 'authenticated', 'authenticated')
         returning id`,
      )
    ).rows[0]?.id;
  await client.query(
    `insert into app.memberships (organization_id, user_id, role, status, joined_at)
     values ($1, $2, 'owner', 'active', now())`,
    [org.id, ownerId],
  );
  await upsert(client, 'organization_settings', { organization_id: org.id, body: state.settings }, [
    'organization_id',
  ]);
  for (const collection of WORKSPACE_COLLECTIONS) {
    for (const entity of entitiesOf(state, collection)) {
      await writeEntity(client, org.id, COLLECTION_TABLES[collection], entity);
    }
  }
}

/** Applies one command's change set as row upserts and deletes (order-free: FKs are deferred). */
export async function applyChangeSetRows(
  client: pg.Client,
  organizationId: string,
  changes: ChangeSet,
) {
  for (const collection of WORKSPACE_COLLECTIONS) {
    const spec = COLLECTION_TABLES[collection];
    for (const key of changes.deletes[collection] ?? [])
      await deleteEntity(client, organizationId, spec, key);
    for (const entity of changes.upserts[collection] ?? [])
      await writeEntity(client, organizationId, spec, entity);
  }
  if (changes.settings) {
    await upsert(
      client,
      'organization_settings',
      { organization_id: organizationId, body: changes.settings },
      ['organization_id'],
    );
  }
  if (changes.organization) {
    await client.query(
      `update app.organizations set name = $2, slug = $3, status = $4 where id = $1`,
      [
        organizationId,
        changes.organization.name,
        changes.organization.slug,
        changes.organization.status,
      ],
    );
  }
}

/** Collections stored as ordered arrays in WorkspaceState keep insertion order via `seq`. */
export const ORDERED_TABLES: ReadonlySet<string> = new Set([
  'activity',
  'notifications',
  'approvals',
  'executions',
  'messages',
  'plans',
]);

/** Reads a collection back as bodies, in stored order (seq for ordered collections). */
export async function readCollection(
  client: pg.Client,
  organizationId: string,
  collection: WorkspaceCollection,
) {
  const spec = COLLECTION_TABLES[collection];
  const order = ORDERED_TABLES.has(spec.table) ? 'seq' : spec.keyColumn;
  const result = await client.query<{ body: Entity }>(
    `select body from app.${spec.table} where organization_id = $1 order by ${order}`,
    [organizationId],
  );
  return result.rows.map((row) => row.body);
}
