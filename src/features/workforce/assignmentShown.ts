import { assignmentStatus, runsOfAssignment } from '@/domain/rules/coordination';
import { waitsOnExpired } from '@/domain/rules/runs';
import type { CoordinationPlan, PlanAssignment } from '@/domain/types';
import { REQUEST_EXPIRED } from '@/features/agents/runPresentation';
import { useApprovalNow } from '@/features/common/approvalNow';
import { useRuns } from '@/stores/runs';
import { useWorkspace } from '@/stores/workspace';
import { ASSIGNMENT_STATUS } from './presentation';

/**
 * R7.7: how an assignment's status is shown, everywhere. The status is the domain's
 * (`assignmentStatus`); one that only waits for a request nobody can decide any more
 * does not ask the founder for it.
 */
export function useAssignmentShown(): (
  plan: CoordinationPlan,
  assignment: PlanAssignment,
) => (typeof ASSIGNMENT_STATUS)[keyof typeof ASSIGNMENT_STATUS] {
  const tasks = useWorkspace((state) => state.tasks);
  const approvals = useWorkspace((state) => state.approvals);
  const runs = useRuns((all) => all);
  const now = useApprovalNow();
  return (plan, assignment) => {
    const status = assignmentStatus(plan, assignment, { tasks }, runs);
    if (status !== 'waiting_for_approval') return ASSIGNMENT_STATUS[status];
    const run = runsOfAssignment(plan.id, assignment.id, runs).at(-1);
    return run && waitsOnExpired(run, approvals, now) ? REQUEST_EXPIRED : ASSIGNMENT_STATUS[status];
  };
}
