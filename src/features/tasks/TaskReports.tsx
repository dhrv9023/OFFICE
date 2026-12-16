import { useMemo } from 'react';
import { Link } from 'react-router';
import { Badge } from '@/components/Badge';
import { RelativeTime } from '@/components/time';
import type { TaskId } from '@/domain/ids';
import { runsOfTask } from '@/domain/rules/runReport';
import { DELIVERABLE_STATUS, RUN_STATUS } from '@/features/agents/runPresentation';
import { REPORT_RETENTION, reportPath } from '@/features/runs/reportLink';
import { useRuns } from '@/stores/runs';
import { useWorkspace } from '@/stores/workspace';

/** The latest ones; a task rarely has more than a few. */
const SHOWN = 5;

/**
 * R7.6: the way from a task to what its AI runs reported and did. Only for a task a plan
 * assigned: a one-off instruction records no task, so nothing is shown rather than guessed.
 */
export function TaskReports({ taskId }: { taskId: TaskId }) {
  const plans = useWorkspace((state) => state.plans);
  const employees = useWorkspace((state) => state.employees);
  const all = useRuns((runs) => runs);
  const { planned, runs } = useMemo(() => runsOfTask(taskId, plans, all), [taskId, plans, all]);
  if (!planned) return null;
  return (
    <section className="mt-8" aria-labelledby="task-reports-heading">
      <h3 id="task-reports-heading" className="mb-2.5 text-sm font-semibold">
        Reports
      </h3>
      {runs.length === 0 ? (
        <p className="text-sm text-muted">
          No run is kept for this task: it has not started, or its run was removed.
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5 text-sm">
          {runs.slice(0, SHOWN).map((run) => {
            const status = run.deliverable
              ? DELIVERABLE_STATUS[run.deliverable.status]
              : RUN_STATUS[run.status];
            return (
              <li key={run.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <Link
                  to={reportPath(run.id)}
                  className="rounded-sm font-medium text-accent-strong hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
                >
                  {employees[run.employeeId]?.name ?? 'Unknown'}’s {run.endedAt ? 'report' : 'run'}
                </Link>
                <Badge tone={status.tone}>{status.label}</Badge>
                <span className="text-xs text-muted">
                  <RelativeTime iso={run.startedAt} />
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-2 text-xs text-muted">
        {runs.length > SHOWN
          ? `The latest ${String(SHOWN)} of ${String(runs.length)}; the plan lists them all. `
          : ''}
        {REPORT_RETENTION}
      </p>
    </section>
  );
}
