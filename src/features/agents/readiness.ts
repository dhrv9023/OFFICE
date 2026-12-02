import type { EmployeeId } from '@/domain/ids';
import type { WorkspaceState } from '@/domain/types';

/**
 * What stands between an employee and a run, as the founder can fix it. The
 * runtime checks all of this again (and the provider service's key) when a run
 * starts; this only explains it up front.
 */
export function agentReadiness(
  workspace: WorkspaceState,
  employeeId: EmployeeId,
  registered: (providerId: string) => boolean,
) {
  const profile = workspace.accessProfiles[employeeId];
  const config = workspace.agentConfigs[employeeId];
  const issues: { kind: 'access' | 'config'; text: string }[] = [];
  if (profile?.status !== 'active') {
    issues.push({ kind: 'access', text: `AI access is ${profile?.status ?? 'not set up'}.` });
  }
  const grants = new Set(profile?.grants.map((grant) => grant.permission) ?? []);
  if (profile?.status === 'active' && !grants.has('employee.read')) {
    issues.push({
      kind: 'access',
      text: 'They need “See employee profiles” to know who they are.',
    });
  }
  if (!config?.provider || config.model === '') {
    issues.push({ kind: 'config', text: 'No AI provider and model are configured.' });
  } else if (!registered(config.provider)) {
    issues.push({
      kind: 'config',
      text: `The provider “${config.provider}” is not available in this app.`,
    });
  }
  return {
    ready: issues.length === 0,
    issues,
    canReply: grants.has('message.send'),
    canReadMessages: grants.has('message.read'),
  };
}
