import { UNCLAIMED_ORGANIZATION } from '../types/organization';
import { err, ok, type Result } from '../result';
import type { DepartmentId, EmployeeId } from '../ids';
import { DEFAULT_MAX_OPEN_ASSIGNMENTS, defaultAgentConfig } from '../rules/agentConfig';
import { defaultGrants } from '../rules/access';
import { SNAPSHOT_SCHEMA_VERSION } from './format';

/**
 * A migration upgrades the `workspace` payload of a snapshot by exactly one schema
 * version. It receives untrusted data (`unknown`) and must return the next shape;
 * it may throw if the data cannot be upgraded. Migrations are pure and are never
 * edited once released — a later change means a new version and a new migration.
 */
export type SnapshotMigration = (workspace: unknown) => unknown;

export interface MigrationConfig {
  /** The schema version this build of the app reads and writes. */
  readonly currentVersion: number;
  /** Keyed by the version migrated FROM: `migrations[1]` turns v1 data into v2. */
  readonly migrations: Readonly<Record<number, SnapshotMigration>>;
}

/** Permissions introduced in schema v5 (Phase 2.0). */
const V5_READS = new Set<string>([
  'employee.read',
  'task.read',
  'project.read',
  'meeting.read',
  'message.read',
  'message.send',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * v1 → v2 (Phase 1.6): tasks gain an optional `deadline` (none for existing
 * tasks) and the workspace gains a `meetings` list (empty). Nothing else changes;
 * anything already malformed is left for the decoder to report.
 */
export function migrateV1ToV2(workspace: unknown): unknown {
  if (!isRecord(workspace)) throw new Error('the workspace is not an object');
  const tasks = Array.isArray(workspace.tasks)
    ? (workspace.tasks as unknown[]).map((task) =>
        isRecord(task) && !('deadline' in task) ? { ...task, deadline: null } : task,
      )
    : workspace.tasks;
  return {
    ...workspace,
    tasks,
    meetings: 'meetings' in workspace ? workspace.meetings : [],
  };
}

const withDefaults = (list: unknown, defaults: Record<string, unknown>): unknown =>
  Array.isArray(list)
    ? (list as unknown[]).map((item) => {
        if (!isRecord(item)) return item;
        const missing = Object.fromEntries(
          Object.entries(defaults).filter(([key]) => !(key in item)),
        );
        return { ...item, ...missing };
      })
    : list;

/**
 * v2 → v3 (Phase 1.7): meetings gain a start time, duration and project (none
 * for existing meetings — times are never invented); activity events gain a
 * meeting reference (none for existing events); tasks gain a blocked reason
 * (none: older reasons live only in the activity text, which is unchanged).
 */
export function migrateV2ToV3(workspace: unknown): unknown {
  if (!isRecord(workspace)) throw new Error('the workspace is not an object');
  return {
    ...workspace,
    tasks: withDefaults(workspace.tasks, { blockedReason: null }),
    meetings: withDefaults(workspace.meetings, {
      startsAt: null,
      durationMinutes: null,
      projectId: null,
    }),
    activity: withDefaults(workspace.activity, { meetingId: null }),
  };
}

/**
 * v3 → v4 (Phase 1.8): every employee gets an access profile with the default
 * grants for their role, **disabled** (no AI acts until the founder enables it);
 * the workspace gains empty approval and execution histories. Deterministic: the
 * profile's timestamp is the employee's own creation time.
 */
export function migrateV3ToV4(workspace: unknown): unknown {
  if (!isRecord(workspace)) throw new Error('the workspace is not an object');
  if (!Array.isArray(workspace.employees)) throw new Error('the workspace has no employee list');
  const accessProfiles =
    'accessProfiles' in workspace
      ? workspace.accessProfiles
      : (workspace.employees as unknown[]).map((employee) => {
          if (!isRecord(employee)) throw new Error('an employee is not an object');
          return {
            employeeId: employee.id,
            status: 'disabled',
            // Exactly the Phase 1.8 defaults: read grants arrive in v4 → v5.
            grants: defaultGrants({ departmentId: employee.departmentId as DepartmentId }).filter(
              (grant) => !V5_READS.has(grant.permission),
            ),
            updatedAt: employee.createdAt,
          };
        });
  return {
    ...workspace,
    accessProfiles,
    approvals: 'approvals' in workspace ? workspace.approvals : [],
    executions: 'executions' in workspace ? workspace.executions : [],
  };
}

/**
 * v4 → v5 (Phase 2.0): read permissions exist now, and writing never implies
 * reading, so each profile gains its role's default READ grants (existing grants
 * are kept as they are; nothing is removed or widened). Every employee gets an
 * unconfigured agent configuration (no provider); messages start empty.
 * Deterministic: timestamps come from the employee's own createdAt.
 */
export function migrateV4ToV5(workspace: unknown): unknown {
  if (!isRecord(workspace)) throw new Error('the workspace is not an object');
  if (!Array.isArray(workspace.employees)) throw new Error('the workspace has no employee list');
  const employees = workspace.employees as unknown[];
  const departmentOf = new Map<unknown, DepartmentId>();
  for (const employee of employees) {
    if (!isRecord(employee)) throw new Error('an employee is not an object');
    departmentOf.set(employee.id, employee.departmentId as DepartmentId);
  }
  const accessProfiles = Array.isArray(workspace.accessProfiles)
    ? (workspace.accessProfiles as unknown[]).map((profile) => {
        if (!isRecord(profile) || !Array.isArray(profile.grants)) return profile;
        const departmentId = departmentOf.get(profile.employeeId);
        if (!departmentId) return profile;
        const held = new Set(
          (profile.grants as unknown[]).map((grant) => (isRecord(grant) ? grant.permission : null)),
        );
        const added = defaultGrants({ departmentId }).filter(
          (grant) => V5_READS.has(grant.permission) && !held.has(grant.permission),
        );
        // Reads first, as in the role defaults, so a migrated default profile equals a new one.
        return { ...profile, grants: [...added, ...(profile.grants as unknown[])] };
      })
    : workspace.accessProfiles;
  return {
    ...workspace,
    accessProfiles,
    agentConfigs:
      'agentConfigs' in workspace
        ? workspace.agentConfigs
        : employees.map((employee) => {
            const record = employee as Record<string, unknown>;
            return {
              ...defaultAgentConfig({ id: record.id as EmployeeId }, String(record.createdAt)),
            };
          }),
    messages: 'messages' in workspace ? workspace.messages : [],
  };
}

/**
 * v5 → v6 (Phase 2.1): approvals gain an expiry (their creation time plus the
 * default 24 hours: deterministic; a pending request already past it is expired
 * by the next sweep, never applied); the workspace gains an empty run history
 * and the default settings. Nothing else changes.
 */
export const V6_DEFAULT_EXPIRY_MINUTES = 24 * 60;
export function migrateV5ToV6(workspace: unknown): unknown {
  if (!isRecord(workspace)) throw new Error('the workspace is not an object');
  const approvals = Array.isArray(workspace.approvals)
    ? (workspace.approvals as unknown[]).map((approval) => {
        if (!isRecord(approval) || 'expiresAt' in approval) return approval;
        const created = Date.parse(String(approval.createdAt));
        if (Number.isNaN(created)) return approval; // left for the decoder to report
        return {
          ...approval,
          expiresAt: new Date(created + V6_DEFAULT_EXPIRY_MINUTES * 60_000).toISOString(),
        };
      })
    : workspace.approvals;
  return {
    ...workspace,
    approvals,
    runs: 'runs' in workspace ? workspace.runs : [],
    settings:
      'settings' in workspace
        ? workspace.settings
        : { approvalExpiryMinutes: V6_DEFAULT_EXPIRY_MINUTES },
  };
}

/**
 * v6 → v7 (Phase 2.3): agent runs move out of the workspace into their own store.
 * The payload itself is unchanged here: the embedded `runs` list is lifted out
 * (and validated) by the restore gate, which hands it to the caller beside the
 * workspace, so no run can be dropped by a migration. Nothing else changes.
 */
export function migrateV6ToV7(workspace: unknown): unknown {
  if (!isRecord(workspace)) throw new Error('the workspace is not an object');
  return workspace;
}

/**
 * v7 → v8 (Phase 2.4): runs gain an execution plan, a deliverable and a
 * tool-call count. The workspace payload itself is unchanged; runs (which travel
 * beside it) are upgraded by `upgradeRunRecord`, applied by the restore gate to
 * runs from files and by the database upgrade to the run store.
 */
export function migrateV7ToV8(workspace: unknown): unknown {
  if (!isRecord(workspace)) throw new Error('the workspace is not an object');
  return workspace;
}

/**
 * v8 → v9 (Phase 2.7): coordinated work. Departments gain an objective and a
 * lead (none); meetings gain an objective, founder-recorded decisions and
 * follow-up tasks (none); notifications gain a de-duplication key (none); agent
 * configurations gain the open-assignment warning threshold (the default); the
 * workspace gains an empty list of coordination plans. Nothing existing changes
 * meaning. Runs (in their own store) default their new `link` when decoded.
 */
export function migrateV8ToV9(workspace: unknown): unknown {
  if (!isRecord(workspace)) throw new Error('the workspace is not an object');
  const each = (key: string, extra: (item: Record<string, unknown>) => Record<string, unknown>) =>
    Array.isArray(workspace[key])
      ? (workspace[key] as unknown[]).map((item) =>
          isRecord(item) ? { ...extra(item), ...item } : item,
        )
      : workspace[key];
  return {
    ...workspace,
    departments: each('departments', () => ({ objective: '', leadId: null })),
    meetings: each('meetings', () => ({ objective: '', decisions: [], followUpTaskIds: [] })),
    notifications: each('notifications', () => ({ key: null, dismissed: false })),
    agentConfigs: each('agentConfigs', () => ({
      maxOpenAssignments: DEFAULT_MAX_OPEN_ASSIGNMENTS,
    })),
    plans: 'plans' in workspace ? workspace.plans : [],
  };
}

/**
 * v9 → v10 (Phase 2.8): the workspace becomes an explicit organization
 * aggregate. Older workspaces get the UNCLAIMED marker here (a migration is
 * pure and deterministic); the workspace lifecycle assigns the real identity
 * before the next save. Nothing else changes.
 */
export function migrateV9ToV10(workspace: unknown): unknown {
  if (!isRecord(workspace)) throw new Error('the workspace is not an object');
  return {
    ...workspace,
    organization: 'organization' in workspace ? workspace.organization : UNCLAIMED_ORGANIZATION,
  };
}

/**
 * A run record written before Phase 2.4 → the current shape: no plan, no
 * deliverable, and a tool-call count taken from its recorded steps (the calls it
 * actually made). Untrusted in, untrusted out (decoding follows); idempotent.
 */
export function upgradeRunRecord(run: unknown): unknown {
  if (!isRecord(run)) return run;
  const steps = Array.isArray(run.steps) ? (run.steps as unknown[]) : [];
  const calls = steps.filter(
    (step) =>
      isRecord(step) && (step.kind === 'read' || step.kind === 'action' || step.kind === 'reply'),
  ).length;
  return {
    ...run,
    plan: 'plan' in run ? run.plan : null,
    deliverable: 'deliverable' in run ? run.deliverable : null,
    toolCalls: 'toolCalls' in run ? run.toolCalls : calls,
  };
}

/** v1: first release; v2: 1.6; v3: 1.7 (meeting times); v4: 1.8 (access); v5: 2.0 (reads, agents); v6: 2.1 (runs, expiry); v7: 2.3 (runs in their own store); v8: 2.4 (plans and deliverables on runs); v9: 2.7 (coordination plans, department leads, meeting decisions, notification keys); v10: 2.8 (the organization aggregate root). */
export const SNAPSHOT_MIGRATIONS: MigrationConfig = {
  currentVersion: SNAPSHOT_SCHEMA_VERSION,
  migrations: {
    1: migrateV1ToV2,
    2: migrateV2ToV3,
    3: migrateV3ToV4,
    4: migrateV4ToV5,
    5: migrateV5ToV6,
    6: migrateV6ToV7,
    7: migrateV7ToV8,
    8: migrateV8ToV9,
    9: migrateV9ToV10,
  },
};

export type MigrationError =
  | { readonly kind: 'unsupported_version'; readonly message: string }
  | { readonly kind: 'migration_failed'; readonly message: string };

export interface MigrationOutcome {
  readonly workspace: unknown;
  /** Versions stepped through, e.g. [1, 2] when v1 data was brought to v3. Empty if none. */
  readonly appliedFrom: readonly number[];
}

/**
 * Brings a payload from `fromVersion` up to the current version, one step at a time.
 * Never guesses: an unknown or newer version, a missing step or a throwing step all
 * produce an error and leave the caller's data untouched.
 */
export function migrateWorkspace(
  workspace: unknown,
  fromVersion: number,
  config: MigrationConfig = SNAPSHOT_MIGRATIONS,
): Result<MigrationOutcome, MigrationError> {
  if (!Number.isInteger(fromVersion) || fromVersion < 1) {
    return err({
      kind: 'unsupported_version',
      message: `Schema version "${String(fromVersion)}" is not a valid version number.`,
    });
  }
  if (fromVersion > config.currentVersion) {
    return err({
      kind: 'unsupported_version',
      message: `This data uses schema version ${fromVersion}, but this version of Project HQ only understands versions up to ${config.currentVersion}. Update Project HQ and try again.`,
    });
  }

  let current = workspace;
  const appliedFrom: number[] = [];

  for (let version = fromVersion; version < config.currentVersion; version += 1) {
    const migrate = config.migrations[version];
    if (!migrate) {
      return err({
        kind: 'migration_failed',
        message: `No migration is available from schema version ${version} to ${version + 1}.`,
      });
    }
    try {
      current = migrate(current);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return err({
        kind: 'migration_failed',
        message: `Upgrading the data from schema version ${version} to ${version + 1} failed: ${reason}`,
      });
    }
    appliedFrom.push(version);
  }

  return ok({ workspace: current, appliedFrom });
}
