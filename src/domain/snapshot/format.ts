import type { WorkspaceRecords } from '../rules/workspaceIntegrity';
import type { Run } from '../types/run';
import type { WorkspaceState } from '../types/workspace';

/**
 * The serialised form of a workspace — used both for the saved copy in the browser
 * database and for export files, so the two share one schema version and one
 * migration path.
 *
 * Entities are stored as flat lists (not ID-keyed maps): easier to read by hand,
 * and duplicate IDs stay detectable when the data is read back.
 */
export const SNAPSHOT_FORMAT = 'project-hq-workspace';

/**
 * Version of the data SHAPE inside a snapshot. Bump it whenever a domain type
 * changes in a way old data does not satisfy, and add a migration (migrations.ts).
 */
export const SNAPSHOT_SCHEMA_VERSION = 10;

/**
 * The saved workspace RECORD (schema v7+): business data only. Agent runs are in
 * their own store (Phase 2.3) and travel beside the workspace in exports.
 */
export interface WorkspaceSnapshot {
  readonly format: typeof SNAPSHOT_FORMAT;
  readonly schemaVersion: number;
  readonly savedAt: string;
  readonly workspace: WorkspaceRecords;
}

export interface WorkspaceSummary {
  readonly departments: number;
  readonly employees: number;
  readonly projects: number;
  readonly tasks: number;
  readonly meetings: number;
  readonly activityEvents: number;
  readonly notifications: number;
  /** Agent runs (Phase 2.3: stored separately, always exported with the workspace). */
  readonly runs: number;
}

/**
 * An export file: the workspace plus human-oriented metadata and, since schema v7,
 * the agent run history (from its own store). `runs` is required in a v7 file: a
 * file without it would silently lose history on import, so it is refused.
 */
export interface WorkspaceExport {
  readonly format: typeof SNAPSHOT_FORMAT;
  readonly schemaVersion: number;
  readonly exportedAt: string;
  readonly generator: string;
  readonly summary: WorkspaceSummary;
  readonly workspace: WorkspaceRecords;
  readonly runs: readonly Run[];
}

export function toRecords(state: WorkspaceState): WorkspaceRecords {
  return {
    organization: state.organization,
    departments: Object.values(state.departments),
    employees: Object.values(state.employees),
    projects: Object.values(state.projects),
    tasks: Object.values(state.tasks),
    meetings: Object.values(state.meetings),
    activity: state.activity,
    notifications: state.notifications,
    accessProfiles: Object.values(state.accessProfiles),
    approvals: state.approvals,
    executions: state.executions,
    // Configurations hold no credentials (there is no field for them); exported as is.
    agentConfigs: Object.values(state.agentConfigs),
    messages: state.messages,
    plans: state.plans,
    settings: state.settings,
  };
}

export function summarize(state: WorkspaceState, runs: readonly Run[]): WorkspaceSummary {
  return {
    departments: Object.keys(state.departments).length,
    employees: Object.keys(state.employees).length,
    projects: Object.keys(state.projects).length,
    tasks: Object.keys(state.tasks).length,
    meetings: Object.keys(state.meetings).length,
    activityEvents: state.activity.length,
    notifications: state.notifications.length,
    runs: runs.length,
  };
}

export function createSnapshot(state: WorkspaceState, savedAt: string): WorkspaceSnapshot {
  return {
    format: SNAPSHOT_FORMAT,
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    savedAt,
    workspace: toRecords(state),
  };
}

export function createExport(
  state: WorkspaceState,
  runs: readonly Run[],
  exportedAt: string,
): WorkspaceExport {
  return {
    format: SNAPSHOT_FORMAT,
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    exportedAt,
    generator: 'Project HQ',
    summary: summarize(state, runs),
    workspace: toRecords(state),
    runs,
  };
}

/** Human-readable JSON (two-space indent, trailing newline). */
export function serializeExport(document: WorkspaceExport): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}

/** `project-hq-workspace-YYYY-MM-DD.json`, dated from the ISO timestamp (UTC). */
export function exportFilename(exportedAt: string): string {
  return `project-hq-workspace-${exportedAt.slice(0, 10)}.json`;
}
