import type { EntityKind } from '../ids';
import type { WorkspaceState } from '../types/workspace';

/*
 * Tenancy (Phase 2.8): what each entity is owned by, every reference between
 * entities, the entity-level changes a command makes, and the boundary rule:
 * a write never introduces a reference that does not resolve INSIDE the same
 * organization's workspace.
 *
 * Locally the organization is the whole workspace aggregate, so "resolves
 * inside the organization" means "the referenced entity is in this workspace".
 * In the cloud the same rule is enforced again by the database: every tenant
 * table carries organization_id and references are composite foreign keys
 * (organization_id, id), so a row can only point at a row of its own tenant.
 * The client check is defence in depth and a specification, not the guarantee.
 */

/* ───────────────────────── Ownership classification ───────────────────────── */

export type OwnershipClass = 'global' | 'user' | 'organization' | 'derived';
export type Sensitivity = 'public' | 'internal' | 'confidential' | 'secret';

export interface OwnershipEntry {
  readonly class: OwnershipClass;
  /** Explicit: owned by the organization directly. Inherited: through `parent`. */
  readonly ownership: 'explicit' | 'inherited' | 'none';
  readonly parent: string | null;
  readonly sensitivity: Sensitivity;
  /** Who may read and write it in the cloud (role names, or the mechanism). */
  readonly read: string;
  readonly write: string;
  readonly notes?: string;
}

/**
 * Every persisted collection of the workspace, plus the records that live
 * elsewhere (runs, provider configuration) and derived data. A test checks
 * that every collection of WorkspaceState is classified here.
 */
export const ENTITY_OWNERSHIP = {
  organization: {
    class: 'organization',
    ownership: 'explicit',
    parent: null,
    sensitivity: 'internal',
    read: 'any active member',
    write: 'owner (name, slug); platform (status)',
    notes: 'The aggregate root and tenant boundary.',
  },
  departments: {
    class: 'organization',
    ownership: 'explicit',
    parent: 'organization',
    sensitivity: 'internal',
    read: 'any active member',
    write: 'admin',
  },
  employees: {
    class: 'organization',
    ownership: 'explicit',
    parent: 'organization',
    sensitivity: 'internal',
    read: 'any active member; employees through their own reader',
    write: 'admin',
    notes: 'AI employees: workforce resources, not users and not members.',
  },
  projects: {
    class: 'organization',
    ownership: 'explicit',
    parent: 'organization',
    sensitivity: 'confidential',
    read: 'any active member; employees per grant',
    write: 'manager; employees through the gateway',
  },
  tasks: {
    class: 'organization',
    ownership: 'inherited',
    parent: 'projects',
    sensitivity: 'confidential',
    read: 'any active member; employees per grant',
    write: 'manager; employees through the gateway',
  },
  meetings: {
    class: 'organization',
    ownership: 'explicit',
    parent: 'organization',
    sensitivity: 'confidential',
    read: 'any active member; employees per grant',
    write: 'manager',
  },
  activity: {
    class: 'organization',
    ownership: 'explicit',
    parent: 'organization',
    sensitivity: 'confidential',
    read: 'any active member',
    write: 'append-only, by commands',
    notes: 'History: may reference entities deleted since.',
  },
  notifications: {
    class: 'organization',
    ownership: 'explicit',
    parent: 'organization',
    sensitivity: 'internal',
    read: 'the founder today; per member in the cloud (recipient)',
    write: 'commands; the notifier',
    notes: 'Cloud: becomes per-recipient (user-owned delivery state of an org-owned event).',
  },
  accessProfiles: {
    class: 'organization',
    ownership: 'inherited',
    parent: 'employees',
    sensitivity: 'confidential',
    read: 'admin',
    write: 'admin',
  },
  approvals: {
    class: 'organization',
    ownership: 'inherited',
    parent: 'executions',
    sensitivity: 'confidential',
    read: 'manager',
    write: 'manager decides; the requester may withdraw',
  },
  executions: {
    class: 'organization',
    ownership: 'inherited',
    parent: 'employees',
    sensitivity: 'confidential',
    read: 'manager',
    write: 'the execution pipeline only',
  },
  agentConfigs: {
    class: 'organization',
    ownership: 'inherited',
    parent: 'employees',
    sensitivity: 'confidential',
    read: 'admin',
    write: 'admin',
    notes: 'Never holds credentials (refused by validation).',
  },
  messages: {
    class: 'organization',
    ownership: 'explicit',
    parent: 'organization',
    sensitivity: 'confidential',
    read: 'the founder today; the conversation participants in the cloud',
    write: 'commands; employees through the gateway',
  },
  plans: {
    class: 'organization',
    ownership: 'explicit',
    parent: 'organization',
    sensitivity: 'confidential',
    read: 'any active member',
    write: 'manager',
  },
  settings: {
    class: 'organization',
    ownership: 'inherited',
    parent: 'organization',
    sensitivity: 'internal',
    read: 'any active member',
    write: 'admin',
  },
  runs: {
    class: 'organization',
    ownership: 'inherited',
    parent: 'employees',
    sensitivity: 'confidential',
    read: 'manager',
    write: 'the runtime (executor holding the job lease)',
    notes:
      'Own store; a run inherits the boundary of its employee and, when linked, its plan or meeting.',
  },
  deliverables: {
    class: 'organization',
    ownership: 'inherited',
    parent: 'runs',
    sensitivity: 'confidential',
    read: 'manager',
    write: 'the runtime, once',
    notes: 'Embedded in its run. Employee text is untrusted content.',
  },
  providerConfigurations: {
    class: 'organization',
    ownership: 'explicit',
    parent: 'organization',
    sensitivity: 'secret',
    read: 'admin (metadata only; never the secret)',
    write: 'admin',
    notes: 'Today: the local provider service, outside the workspace. Secrets never in the client.',
  },
  memberships: {
    class: 'organization',
    ownership: 'explicit',
    parent: 'organization',
    sensitivity: 'confidential',
    read: 'any active member (names, roles); admin (status)',
    write: 'admin; owner for owner changes',
    notes: 'Designed; cloud only.',
  },
  users: {
    class: 'user',
    ownership: 'none',
    parent: null,
    sensitivity: 'confidential',
    read: 'the user; members of shared organizations (display name)',
    write: 'the user; the identity provider',
    notes:
      'Designed; cloud identity (Supabase Auth). Not organization-owned: a user may belong to many.',
  },
  officeLayout: {
    class: 'global',
    ownership: 'none',
    parent: null,
    sensitivity: 'public',
    read: 'everyone',
    write: 'releases of the application',
  },
  evaluationRecords: {
    class: 'global',
    ownership: 'none',
    parent: null,
    sensitivity: 'internal',
    read: 'developers',
    write: 'the benchmark',
    notes: 'docs/evaluation: synthetic sandbox data, never customer data.',
  },
  derivedViews: {
    class: 'derived',
    ownership: 'none',
    parent: null,
    sensitivity: 'confidential',
    read: 'as the records they derive from',
    write: 'never stored',
    notes: 'Workload, run insight, reports, events: computed from records, inherit their readers.',
  },
} as const satisfies Record<string, OwnershipEntry>;

/** The collections of WorkspaceState (what one organization's workspace holds). */
export const WORKSPACE_COLLECTIONS = [
  'departments',
  'employees',
  'projects',
  'tasks',
  'meetings',
  'activity',
  'notifications',
  'accessProfiles',
  'approvals',
  'executions',
  'agentConfigs',
  'messages',
  'plans',
] as const satisfies readonly (keyof WorkspaceState)[];
export type WorkspaceCollection = (typeof WORKSPACE_COLLECTIONS)[number];

/* ───────────────────────── References ───────────────────────── */

export interface Reference {
  readonly field: string;
  readonly kind: EntityKind | 'any';
  readonly id: string;
  /**
   * History: may legitimately point at something deleted since (activity, a
   * notification, a plan's task). Such a reference is still checked when a
   * write INTRODUCES it, but a stale one already there is not an error.
   */
  readonly history: boolean;
}

type Entity = Record<string, unknown>;
const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const ref = (field: string, kind: Reference['kind'], value: unknown, history = false) => {
  const id = str(value);
  return id ? [{ field, kind, id, history }] : [];
};
const refs = (field: string, kind: Reference['kind'], value: unknown, history = false) =>
  Array.isArray(value) ? value.flatMap((item) => ref(field, kind, item, history)) : [];

/** Every reference an entity of a collection makes. One place, used by every check. */
export const REFERENCES: Readonly<Record<WorkspaceCollection, (entity: Entity) => Reference[]>> = {
  departments: (d) => ref('leadId', 'employee', d.leadId),
  employees: (e) => [
    ...ref('departmentId', 'department', e.departmentId),
    ...ref('currentTaskId', 'task', e.currentTaskId),
  ],
  projects: () => [],
  tasks: (t) => [
    ...ref('projectId', 'project', t.projectId),
    ...ref('departmentId', 'department', t.departmentId),
    ...ref('assigneeId', 'employee', t.assigneeId),
    ...refs('dependencies', 'task', t.dependencies),
  ],
  meetings: (m) => [
    ...refs('participantIds', 'employee', m.participantIds),
    ...ref('projectId', 'project', m.projectId),
    ...refs('followUpTaskIds', 'task', m.followUpTaskIds, true),
  ],
  activity: (a) => [
    ...ref('projectId', 'project', a.projectId, true),
    ...ref('taskId', 'task', a.taskId, true),
    ...ref('employeeId', 'employee', a.employeeId, true),
    ...ref('meetingId', 'meeting', a.meetingId, true),
  ],
  notifications: (n) => ref('relatedEntityId', 'any', n.relatedEntityId, true),
  accessProfiles: (p) => ref('employeeId', 'employee', p.employeeId),
  approvals: (a) => [
    ...ref('requesterId', 'employee', a.requesterId),
    ...ref('executionId', 'execution', a.executionId),
  ],
  executions: (x) => [
    ...ref('actorId', 'employee', x.actorId),
    ...ref('approvalId', 'approval', x.approvalId),
  ],
  agentConfigs: (c) => ref('employeeId', 'employee', c.employeeId),
  messages: (m) => [
    ...(m.from === 'user' ? [] : ref('from', 'employee', m.from)),
    ...(m.to === 'user' ? [] : ref('to', 'employee', m.to)),
  ],
  plans: (p) => [
    ...ref('projectId', 'project', p.projectId, true),
    ...(Array.isArray(p.assignments)
      ? (p.assignments as Entity[]).flatMap((a) => [
          ...ref('assignments.employeeId', 'employee', a.employeeId),
          ...ref('assignments.departmentId', 'department', a.departmentId),
          ...ref('assignments.taskId', 'task', a.taskId, true),
        ])
      : []),
  ],
};

/** The id an entity is stored under in its collection. */
const keyOf = (collection: WorkspaceCollection, entity: Entity): string =>
  String(
    collection === 'accessProfiles' || collection === 'agentConfigs'
      ? entity.employeeId
      : entity.id,
  );

/** The entities of a collection, keyed by id. */
function entitiesOf(state: WorkspaceState, collection: WorkspaceCollection): Map<string, Entity> {
  const value = state[collection] as unknown;
  const items: Entity[] = Array.isArray(value)
    ? (value as Entity[])
    : Object.values(value as Record<string, Entity>);
  return new Map(items.map((item) => [keyOf(collection, item), item]));
}

const KIND_COLLECTION: Partial<Record<EntityKind, WorkspaceCollection>> = {
  department: 'departments',
  employee: 'employees',
  project: 'projects',
  task: 'tasks',
  meeting: 'meetings',
  approval: 'approvals',
  execution: 'executions',
  plan: 'plans',
};

/** Whether `id` (of `kind`) exists in this organization's workspace. Runs live elsewhere. */
export function resolves(state: WorkspaceState, kind: Reference['kind'], id: string): boolean {
  if (kind === 'any') {
    if (id.startsWith('run_')) return true; // the run store; checked by run validation
    return Object.values(KIND_COLLECTION).some((collection) =>
      entitiesOf(state, collection).has(id),
    );
  }
  const collection = KIND_COLLECTION[kind];
  return collection ? entitiesOf(state, collection).has(id) : false;
}

export interface ForeignReference {
  readonly collection: WorkspaceCollection;
  readonly id: string;
  readonly field: string;
  readonly target: string;
}

/** Strict references in the whole workspace that do not resolve inside it. */
export function findForeignReferences(state: WorkspaceState): ForeignReference[] {
  const found: ForeignReference[] = [];
  for (const collection of WORKSPACE_COLLECTIONS) {
    for (const [id, entity] of entitiesOf(state, collection)) {
      for (const reference of REFERENCES[collection](entity)) {
        if (!reference.history && !resolves(state, reference.kind, reference.id)) {
          found.push({ collection, id, field: reference.field, target: reference.id });
        }
      }
    }
  }
  return found;
}

/* ───────────────────────── Change sets ───────────────────────── */

/**
 * What a command changed, entity by entity: the shape a row-level backend
 * (PostgreSQL) writes, where the local store writes whole snapshots. States are
 * immutable, so an unchanged entity is the same object (a reference check).
 */
export interface ChangeSet {
  readonly upserts: Readonly<Partial<Record<WorkspaceCollection, readonly Entity[]>>>;
  readonly deletes: Readonly<Partial<Record<WorkspaceCollection, readonly string[]>>>;
  readonly settings: WorkspaceState['settings'] | null;
  readonly organization: WorkspaceState['organization'] | null;
}

export function diffWorkspace(previous: WorkspaceState, next: WorkspaceState): ChangeSet {
  const upserts: Partial<Record<WorkspaceCollection, Entity[]>> = {};
  const deletes: Partial<Record<WorkspaceCollection, string[]>> = {};
  for (const collection of WORKSPACE_COLLECTIONS) {
    if (previous[collection] === next[collection]) continue;
    const before = entitiesOf(previous, collection);
    const after = entitiesOf(next, collection);
    const changed = [...after]
      .filter(([id, entity]) => before.get(id) !== entity)
      .map(([, e]) => e);
    const removed = [...before.keys()].filter((id) => !after.has(id));
    if (changed.length > 0) upserts[collection] = changed;
    if (removed.length > 0) deletes[collection] = removed;
  }
  return {
    upserts,
    deletes,
    settings: previous.settings === next.settings ? null : next.settings,
    organization: previous.organization === next.organization ? null : next.organization,
  };
}

export const isEmptyChangeSet = (changes: ChangeSet): boolean =>
  Object.keys(changes.upserts).length === 0 &&
  Object.keys(changes.deletes).length === 0 &&
  changes.settings === null &&
  changes.organization === null;

/**
 * Applies a change set to the state it was computed from. Ordered collections
 * (activity, notifications, approvals, executions, messages, plans) keep their
 * order: existing items in place, new ones appended in the order given.
 */
export function applyChangeSet(previous: WorkspaceState, changes: ChangeSet): WorkspaceState {
  const next: Record<string, unknown> = { ...previous };
  for (const collection of WORKSPACE_COLLECTIONS) {
    const upserted = changes.upserts[collection] ?? [];
    const removed = new Set(changes.deletes[collection] ?? []);
    if (upserted.length === 0 && removed.size === 0) continue;
    const current = previous[collection] as unknown;
    const byId = new Map(upserted.map((entity) => [keyOf(collection, entity), entity]));
    if (Array.isArray(current)) {
      const kept = (current as Entity[])
        .filter((entity) => !removed.has(keyOf(collection, entity)))
        .map((entity) => {
          const id = keyOf(collection, entity);
          const replacement = byId.get(id);
          byId.delete(id);
          return replacement ?? entity;
        });
      next[collection] = [...kept, ...byId.values()];
    } else {
      const map = Object.fromEntries(
        Object.entries(current as Record<string, Entity>).filter(([id]) => !removed.has(id)),
      );
      for (const [id, entity] of byId) map[id] = entity;
      next[collection] = map;
    }
  }
  if (changes.settings) next.settings = changes.settings;
  if (changes.organization) next.organization = changes.organization;
  return next as unknown as WorkspaceState;
}

/* ───────────────────────── The boundary rule ───────────────────────── */

export interface BoundaryViolation {
  readonly collection: WorkspaceCollection | 'organization';
  readonly id: string;
  readonly field: string;
  readonly target: string;
  readonly message: string;
}

/**
 * The tenant boundary for one write (Phase 2.8). A command may not:
 *  - replace the organization (the aggregate root; its identity is fixed);
 *  - introduce a reference that does not resolve inside this organization's
 *    workspace (a foreign or forged ID), whether in a new entity or a changed one.
 *    A new history reference (activity, notification) may name what the same
 *    write deleted: it must have existed in this organization before or after.
 * A stale history reference that was already there is not re-checked.
 */
export function checkChangeBoundary(
  previous: WorkspaceState,
  next: WorkspaceState,
  changes: ChangeSet = diffWorkspace(previous, next),
): BoundaryViolation[] {
  const violations: BoundaryViolation[] = [];
  if (changes.organization && changes.organization.id !== previous.organization.id) {
    violations.push({
      collection: 'organization',
      id: previous.organization.id,
      field: 'id',
      target: changes.organization.id,
      message: 'A command cannot move the workspace to another organization.',
    });
  }
  for (const collection of WORKSPACE_COLLECTIONS) {
    const before = entitiesOf(previous, collection);
    for (const entity of changes.upserts[collection] ?? []) {
      const id = keyOf(collection, entity);
      const old = before.get(id);
      const had = new Set(old ? REFERENCES[collection](old).map((r) => `${r.field}=${r.id}`) : []);
      for (const reference of REFERENCES[collection](entity)) {
        if (had.has(`${reference.field}=${reference.id}`)) continue;
        // A history reference may record something this very write removed ("task X
        // deleted"): it must have existed in this organization before or after the write.
        const inside =
          resolves(next, reference.kind, reference.id) ||
          (reference.history && resolves(previous, reference.kind, reference.id));
        if (!inside) {
          violations.push({
            collection,
            id,
            field: reference.field,
            target: reference.id,
            message: `${collection} ${id}: ${reference.field} points at "${reference.id}", which is not in this organization.`,
          });
        }
      }
    }
  }
  return violations;
}
