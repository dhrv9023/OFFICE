import { Link } from 'react-router';
import { ROUTES } from '@/app/navigation';
import type { EmployeeId, ProjectId, RunId, TaskId } from '@/domain/ids';
import { useTaskLink } from '@/features/tasks/taskLink';
import { useRuns } from '@/stores/runs';
import { useWorkspace } from '@/stores/workspace';

const linkClass = 'rounded-sm font-medium text-accent-strong hover:underline';

/**
 * A persisted entity, by ID (Phase 2.6): its current name as a link when it
 * still exists, always with the ID itself, so the founder can match what a run
 * says it changed against what is actually in the workspace.
 */
export function EntityRef({ id }: { id: string }) {
  const { open } = useTaskLink();
  const task = useWorkspace((state) => state.tasks[id as TaskId]);
  const project = useWorkspace((state) => state.projects[id as ProjectId]);
  const employee = useWorkspace((state) => state.employees[id as EmployeeId]);
  const run = useRuns((runs) => runs.find((item) => item.id === (id as RunId)));
  const code = <code className="font-mono text-[11px] text-muted">{id}</code>;
  let name: React.ReactNode = null;
  if (id.startsWith('task_')) {
    name = task ? (
      <button
        type="button"
        className={linkClass}
        onClick={() => {
          open(task.id);
        }}
      >
        {task.title}
      </button>
    ) : (
      <span className="text-muted">task no longer exists</span>
    );
  } else if (id.startsWith('prj_')) {
    name = project ? (
      <Link to={`${ROUTES.projects}/${id}`} className={linkClass}>
        {project.name}
      </Link>
    ) : (
      <span className="text-muted">project no longer exists</span>
    );
  } else if (id.startsWith('emp_')) {
    name = employee ? <span className="font-medium">{employee.name}</span> : null;
  } else if (id.startsWith('run_')) {
    name = run ? (
      <Link to={`${ROUTES.runs}/${id}`} className={linkClass}>
        {run.instruction.slice(0, 60)}
      </Link>
    ) : null;
  }
  return (
    <span className="inline-flex min-w-0 flex-wrap items-baseline gap-1 text-xs break-words">
      {name}
      {code}
    </span>
  );
}
