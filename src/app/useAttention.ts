import { useMemo } from 'react';
import { useApprovalExpirySignal } from '@/features/common/expirySignal';
import { systemClock } from '@/services/clock';
import { usePreferences } from '@/stores/preferencesStore';
import { useRuns } from '@/stores/runs';
import { useWorkspace } from '@/stores/workspace';
import { deriveAttention, type Attention } from './attention';

/** What needs the founder, from records (approvals, runs, tasks). */
export function useAttention(): Attention {
  const approvals = useWorkspace((state) => state.approvals);
  const tasks = useWorkspace((state) => state.tasks);
  const employees = useWorkspace((state) => state.employees);
  const executions = useWorkspace((state) => state.executions);
  // R7.1: a failure stops needing you once its task, assignment, plan or meeting says so.
  const plans = useWorkspace((state) => state.plans);
  const meetings = useWorkspace((state) => state.meetings);
  const runs = useRuns((list) => list);
  const seen = usePreferences((state) => state.seenFailedRuns);
  // R7.3: read at every render, so a request past its expiry leaves the list as
  // soon as anything re-renders, without a timer; deriving is cheap.
  // R7.4: and when one expires while the office is visible, this re-renders.
  useApprovalExpirySignal();
  const now = systemClock.now();
  return useMemo(
    () =>
      deriveAttention(
        { approvals, tasks, employees, executions, plans, meetings },
        runs,
        new Set(seen),
        now,
      ),
    [approvals, tasks, employees, executions, plans, meetings, runs, seen, now],
  );
}
