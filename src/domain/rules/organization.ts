import type { OrganizationId } from '../ids';
import { UNCLAIMED_ORGANIZATION, type Organization } from '../types/organization';
import type { WorkspaceState } from '../types/workspace';

/*
 * The organization a workspace belongs to (Phase 2.8). Locally: one workspace,
 * one organization, identity assigned once by the workspace lifecycle and never
 * taken from a name, a file or the browser's input.
 */

export const isUnclaimed = (organization: Pick<Organization, 'id'>): boolean =>
  organization.id === UNCLAIMED_ORGANIZATION.id;

/** Gives an unclaimed workspace its own organization identity; a claimed one is returned as is. */
export function claimOrganization(
  state: WorkspaceState,
  newId: () => OrganizationId,
  now: string,
): WorkspaceState {
  if (!isUnclaimed(state.organization)) return state;
  return {
    ...state,
    organization: { ...state.organization, id: newId(), status: 'active', createdAt: now },
  };
}

/**
 * Replacing a workspace's data (reset, import) keeps the organization it
 * belongs to: like a cloud import into the active organization, the file's own
 * organization identity is never adopted. An unclaimed target is claimed.
 */
export function keepOrganization(
  next: WorkspaceState,
  current: Organization,
  newId: () => OrganizationId,
  now: string,
): WorkspaceState {
  if (!isUnclaimed(current)) return { ...next, organization: current };
  return claimOrganization({ ...next, organization: UNCLAIMED_ORGANIZATION }, newId, now);
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Integrity of the organization record. */
export function organizationProblems(organization: Organization): string[] {
  const problems: string[] = [];
  if (organization.name.trim() === '' || organization.name.length > 120) {
    problems.push('The organization needs a name of 1–120 characters.');
  }
  if (!SLUG.test(organization.slug) || organization.slug.length > 60) {
    problems.push('The organization slug must be lowercase letters, digits and dashes.');
  }
  return problems;
}
