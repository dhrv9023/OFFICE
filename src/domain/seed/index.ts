import { DEFAULT_WORKSPACE_SETTINGS } from '../types/settings';
import { UNCLAIMED_ORGANIZATION, type Organization } from '../types/organization';
import { defaultAccessProfile } from '../rules/access';
import { defaultAgentConfig } from '../rules/agentConfig';
import { buildWorkspace } from '../rules/workspaceIntegrity';
import type { WorkspaceState } from '../types/workspace';
import { SEED_DEPARTMENTS } from './departments';
import { SEED_EMPLOYEES, SEED_TIMESTAMP } from './employees';
import { OFFICE_LAYOUT } from './officeLayout';

export { SEED_DEPARTMENTS } from './departments';
export { SEED_EMPLOYEES, SEED_TIMESTAMP } from './employees';
export { OFFICE_LAYOUT } from './officeLayout';

/**
 * A brand-new company: five departments, five employees, no projects or tasks.
 * Deterministic — every call returns an equal value. Goes through the same
 * integrity gate as any other data entering the workspace.
 */
/**
 * The deterministic starting company. Its organization is UNCLAIMED unless one
 * is given: the workspace lifecycle claims a real identity before saving.
 */
export function createSeedWorkspace(
  organization: Organization = UNCLAIMED_ORGANIZATION,
): WorkspaceState {
  const result = buildWorkspace(
    {
      organization,
      departments: SEED_DEPARTMENTS,
      employees: SEED_EMPLOYEES,
      projects: [],
      tasks: [],
      meetings: [],
      activity: [],
      notifications: [],
      // Every AI employee starts disabled, with role-based default grants.
      accessProfiles: SEED_EMPLOYEES.map((employee) =>
        defaultAccessProfile(employee, SEED_TIMESTAMP),
      ),
      approvals: [],
      executions: [],
      agentConfigs: SEED_EMPLOYEES.map((employee) => defaultAgentConfig(employee, SEED_TIMESTAMP)),
      messages: [],
      plans: [],
      settings: DEFAULT_WORKSPACE_SETTINGS,
    },
    OFFICE_LAYOUT,
  );
  if (!result.ok) {
    const details = result.error.map((error) => error.message).join(' ');
    throw new Error(`Seed data is inconsistent: ${details}`);
  }
  return result.value;
}
