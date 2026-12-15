import type { EmployeeId } from '@/domain/ids';
import type { Run, WorkspaceState } from '@/domain/types';
import { useProviders, usesGeminiKey } from '@/features/agents/useProviders';
import { useProviderStatus } from '@/features/agents/useProviderStatus';
import { todayIso } from '@/features/common/presentation';
import { employeeReadiness, type Readiness } from '@/features/employees/employeeState';
import type { Draft } from './newWorkModel';

export type OwnerReadiness = ReadonlyMap<EmployeeId, Readiness>;

/** Readiness of every owner, from the R5 rules and the provider service as seen now. */
export function useOwnerReadiness(
  draft: Draft,
  workspace: WorkspaceState,
  runs: readonly Run[],
): OwnerReadiness {
  const registry = useProviders();
  const { state: service } = useProviderStatus();
  // Not memoised, for the reasons given in EmployeeCard.
  const owners = [
    ...new Set(draft.rows.map((row) => row.employeeId).filter((id): id is EmployeeId => id !== '')),
  ].filter((id) => workspace.employees[id]);
  return new Map(
    owners.map((id) => [
      id,
      employeeReadiness(
        id,
        workspace,
        runs,
        todayIso(),
        (provider) => registry.get(provider) !== undefined,
        {
          reachable: service.kind === 'loading' ? null : service.kind === 'ready',
          message: service.kind === 'unreachable' ? service.message : null,
          keyMissing:
            usesGeminiKey(workspace.agentConfigs[id]?.provider) &&
            service.kind === 'ready' &&
            !service.status.configured,
        },
      ),
    ]),
  );
}
