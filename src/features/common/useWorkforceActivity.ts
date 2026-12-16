import type { EmployeeId } from '@/domain/ids';
import type { EmployeeActivity } from '@/domain/rules/employeeActivity';
import { systemClock } from '@/services/clock';
import { usePreferences } from '@/stores/preferencesStore';
import { useRuns } from '@/stores/runs';
import { useWorkspace } from '@/stores/workspace';
import { useApprovalExpirySignal } from './expirySignal';
import { selectWorkforceActivity } from './workforceActivity';

/**
 * R7.3: everyone's activity (R7.1 rule), shared by every component that shows
 * it. Subscribes only to the collections the rule reads; all callers get the
 * same map until one of them changes.
 */
export function useWorkforceActivity(): ReadonlyMap<EmployeeId, EmployeeActivity> {
  const employees = useWorkspace((state) => state.employees);
  const tasks = useWorkspace((state) => state.tasks);
  const approvals = useWorkspace((state) => state.approvals);
  const executions = useWorkspace((state) => state.executions);
  const plans = useWorkspace((state) => state.plans);
  const meetings = useWorkspace((state) => state.meetings);
  const accessProfiles = useWorkspace((state) => state.accessProfiles);
  const runs = useRuns((list) => list);
  const seen = usePreferences((state) => state.seenFailedRuns);
  // R7.4: time passing changes no record; derive again when a waiting request expires.
  useApprovalExpirySignal();
  return selectWorkforceActivity(
    { employees, tasks, approvals, executions, plans, meetings, accessProfiles },
    runs,
    seen,
    systemClock.now(),
  );
}
