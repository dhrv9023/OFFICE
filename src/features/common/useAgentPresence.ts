import { useMemo } from 'react';
import type { EmployeeId } from '@/domain/ids';
import { hasBlockedAssignment } from '@/domain/rules/coordination';
import { deriveAgentPresence, type AgentPresence } from '@/domain/rules/runInsight';
import { useRuns } from '@/stores/runs';
import { useWorkspace } from '@/stores/workspace';

/**
 * Every employee's AI activity (Phase 2.6), from the run store and access
 * profiles; Phase 2.7 adds coordinated assignments that are blocked or need
 * the founder.
 */
export function useAgentPresence(): (employeeId: EmployeeId) => AgentPresence {
  const runs = useRuns((list) => list);
  const employees = useWorkspace((state) => state.employees);
  const access = useWorkspace((state) => state.accessProfiles);
  const plans = useWorkspace((state) => state.plans);
  const tasks = useWorkspace((state) => state.tasks);
  return useMemo(() => {
    const presence = new Map<string, AgentPresence>(
      Object.keys(employees).map((id) => [
        id,
        deriveAgentPresence(
          id,
          runs,
          access[id as EmployeeId],
          hasBlockedAssignment(id as EmployeeId, { plans, tasks }, runs),
        ),
      ]),
    );
    return (employeeId: EmployeeId) => presence.get(employeeId) ?? null;
  }, [runs, employees, access, plans, tasks]);
}
