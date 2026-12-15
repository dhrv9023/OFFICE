import { Rocket, X } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router';
import { IconButton } from '@/components/Button';
import type { PlanId } from '@/domain/ids';
import { useUiStore } from '@/stores/uiStore';
import { useWorkspace } from '@/stores/workspace';
import { ROUTES } from '../navigation';

/**
 * R6: after "New work" launches, back in the office: who received work, read from
 * the saved plan and its tasks (never from what the form held). Each person can be
 * shown in the office; the objective and each task are linked. Shown until
 * dismissed or until the founder navigates elsewhere.
 */
export function LaunchNotice() {
  const location = useLocation();
  const navigate = useNavigate();
  const planId = (location.state as { launchedPlanId?: PlanId } | null)?.launchedPlanId;
  const plan = useWorkspace((state) =>
    planId ? state.plans.find((item) => item.id === planId) : undefined,
  );
  const employees = useWorkspace((state) => state.employees);
  const tasks = useWorkspace((state) => state.tasks);
  if (plan?.status !== 'launched') return null;
  const created = plan.assignments.filter(
    (assignment) => assignment.taskId !== null && tasks[assignment.taskId],
  );
  const owners = [...new Set(created.map((assignment) => assignment.employeeId))];
  return (
    <section
      role="status"
      aria-label="Work launched"
      data-launch-notice={plan.id}
      className="flex items-start gap-3 border-b border-line bg-accent-soft px-4 py-2.5 text-sm"
    >
      <Rocket className="mt-0.5 size-4 shrink-0 text-accent-strong" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p>
          <span className="font-semibold">Launched.</span> {created.length}{' '}
          {created.length === 1 ? 'task was' : 'tasks were'} created for{' '}
          {owners.map((id, index) => (
            <span key={id}>
              {index > 0 ? (index === owners.length - 1 ? ' and ' : ', ') : ''}
              <button
                type="button"
                className="rounded-sm font-medium text-accent-strong underline-offset-2 hover:underline"
                aria-label={`Show ${employees[id]?.name ?? id} in the office`}
                onClick={() => {
                  useUiStore.getState().requestEmployeeFocus(id);
                }}
              >
                {employees[id]?.name ?? id}
              </button>
            </span>
          ))}
          .
        </p>
        <p className="mt-0.5 flex flex-wrap gap-x-3 gap-y-1 text-xs">
          <Link
            to={`${ROUTES.workforce}/plans/${plan.id}`}
            className="font-medium text-accent-strong hover:underline"
          >
            Open the objective
          </Link>
          {created.map((assignment) => (
            <Link
              key={assignment.id}
              to={`${location.pathname}?task=${assignment.taskId ?? ''}`}
              state={location.state as unknown}
              className="max-w-[16rem] truncate text-accent-strong hover:underline"
            >
              {assignment.title}
            </Link>
          ))}
        </p>
      </div>
      <IconButton
        icon={X}
        label="Dismiss"
        className="pointer-coarse:size-11"
        onClick={() => {
          void navigate(
            { pathname: location.pathname, search: location.search },
            { replace: true, state: null },
          );
        }}
      />
    </section>
  );
}
