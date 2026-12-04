import type { OrganizationId } from '../ids';
import type { ActionType } from './access';

/*
 * Organizations (Phase 2.8): the tenant boundary.
 *
 * LOCAL ARCHITECTURAL FOUNDATION, NOT PRODUCTION MULTI-TENANCY. Today one
 * browser workspace is exactly one organization, and the only principal is the
 * person at this browser (the local operator), who is not authenticated. The
 * types below are the domain model the cloud control plane will use; locally
 * they let the command layer check the same boundaries the server will enforce.
 *
 * Ownership is structural: every tenant-owned entity lives inside one
 * organization's workspace aggregate and may reference only entities of that
 * same aggregate (see domain/rules/tenancy.ts). There is deliberately no
 * organizationId copied onto each entity in the client model; in the cloud
 * database every tenant table carries organization_id for RLS, with composite
 * foreign keys so a reference can never cross tenants (docs/ENTITY_OWNERSHIP_MATRIX.md).
 */

export type { OrganizationId };

export const ORGANIZATION_STATUSES = [
  'active',
  'suspended',
  'pending_deletion',
  'deleted',
] as const;
export type OrganizationStatus = (typeof ORGANIZATION_STATUSES)[number];

export interface Organization {
  readonly id: OrganizationId;
  readonly name: string;
  /** URL-safe, unique per deployment in the cloud. */
  readonly slug: string;
  readonly status: OrganizationStatus;
  readonly createdAt: string;
}

/**
 * Roles, least to most powerful. Custom roles are a later phase. A role decides
 * what a HUMAN member may ask the application to do; it never widens what an AI
 * employee may do (that is the employee's access profile) and never skips an
 * approval.
 */
export const ORGANIZATION_ROLES = ['viewer', 'member', 'manager', 'admin', 'owner'] as const;
export type OrganizationRole = (typeof ORGANIZATION_ROLES)[number];

export const MEMBERSHIP_STATUSES = ['invited', 'active', 'suspended', 'removed'] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

/** DESIGNED, not persisted locally: memberships live in the cloud identity layer. */
export interface OrganizationMembership {
  readonly organizationId: OrganizationId;
  /** The authenticated user (cloud: auth.users id). */
  readonly userId: string;
  readonly role: OrganizationRole;
  readonly status: MembershipStatus;
  readonly joinedAt: string | null;
}

/**
 * The least role that may perform each command (Phase 2.8). Operations are
 * grouped by what they touch; reads are separate (every active member reads).
 *  - viewer:  nothing that writes;
 *  - member:  their own notifications, messages to employees;
 *  - manager: day-to-day work (projects, tasks, meetings) and deciding approvals;
 *  - admin:   the workforce (access, AI configuration, coordination, departments, policy);
 *  - owner:   everything an admin can, plus (in the cloud) billing, deletion, ownership.
 */
export const LEAST_ROLE_FOR: Readonly<Record<ActionType, OrganizationRole>> = {
  createProject: 'manager',
  updateProject: 'manager',
  deleteProject: 'admin',
  createTask: 'manager',
  updateTask: 'manager',
  assignTask: 'manager',
  changeTaskStatus: 'manager',
  deleteTask: 'manager',
  renameEmployee: 'admin',
  scheduleMeeting: 'manager',
  updateMeeting: 'manager',
  startMeeting: 'manager',
  completeMeeting: 'manager',
  cancelMeeting: 'manager',
  markNotificationRead: 'member',
  markAllNotificationsRead: 'member',
  updateAccessProfile: 'admin',
  sendMessage: 'member',
  updateAgentConfig: 'admin',
  approveRequest: 'manager',
  rejectRequest: 'manager',
  cancelRequest: 'manager',
  updateWorkspaceSettings: 'admin',
  expireApprovals: 'member',
  createPlan: 'manager',
  updatePlan: 'manager',
  launchPlan: 'manager',
  cancelPlan: 'manager',
  closePlan: 'manager',
  reassignAssignment: 'manager',
  updateDepartment: 'admin',
  recordMeetingDecision: 'manager',
  setMeetingObjective: 'manager',
  addMeetingFollowUp: 'manager',
  notify: 'member',
  dismissNotification: 'member',
};

export const roleAtLeast = (role: OrganizationRole, least: OrganizationRole): boolean =>
  ORGANIZATION_ROLES.indexOf(role) >= ORGANIZATION_ROLES.indexOf(least);

/**
 * The organization of a workspace that has not been assigned an identity yet
 * (deterministic seeds, in-memory tests, data migrated from before Phase 2.8).
 * The workspace lifecycle claims a real identity on every path into the live
 * store (first run, load, import, reset), so the application only works with
 * claimed organizations. It is a "not yet assigned" marker, never a tenant.
 */
export const UNCLAIMED_ORGANIZATION: Organization = {
  id: 'org_unclaimed',
  name: 'My company',
  slug: 'my-company',
  status: 'active',
  createdAt: '2026-01-01T00:00:00.000Z',
};
