/**
 * Workspace-wide policy the founder sets (Phase 2.1). Changed only by the
 * founder-only `updateWorkspaceSettings` command.
 */
export interface WorkspaceSettings {
  /** How long an approval request stays open before it expires, in minutes. */
  readonly approvalExpiryMinutes: number;
}

export const DEFAULT_WORKSPACE_SETTINGS: WorkspaceSettings = {
  approvalExpiryMinutes: 24 * 60,
};

export const WORKSPACE_SETTINGS_LIMITS = {
  approvalExpiryMinutes: { min: 15, max: 7 * 24 * 60 },
} as const;
