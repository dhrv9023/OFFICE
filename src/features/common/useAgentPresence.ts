import { useMemo } from 'react';
import type { EmployeeId } from '@/domain/ids';
import { deriveAgentPresence, type AgentPresence } from '@/domain/rules/runInsight';
import { useRuns } from '@/stores/runs';
import { useWorkspace } from '@/stores/workspace';

/** Every employee's AI activity (Phase 2.6), from the run store and access profiles. */
export function useAgentPresence(): (employeeId: EmployeeId) => AgentPresence {
  const runs = useRuns((list) => list);
  const employees = useWorkspace((state) => state.employees);
  const access = useWorkspace((state) => state.accessProfiles);
  return useMemo(() => {
    const presence = new Map<string, AgentPresence>(
      Object.keys(employees).map((id) => [
        id,
        deriveAgentPresence(id, runs, access[id as EmployeeId]),
      ]),
    );
    return (employeeId: EmployeeId) => presence.get(employeeId) ?? null;
  }, [runs, employees, access]);
}
