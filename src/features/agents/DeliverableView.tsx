import { Link } from 'react-router';
import { ROUTES } from '@/app/navigation';
import { Badge } from '@/components/Badge';
import type { TaskId } from '@/domain/ids';
import type { Deliverable } from '@/domain/types';
import { useTaskLink } from '@/features/tasks/taskLink';
import { useWorkspace } from '@/stores/workspace';
import { DELIVERABLE_STATUS, STEP_STATUS, toolLabel } from './runPresentation';

/**
 * An assignment's deliverable (Phase 2.4). The summary, findings and
 * recommendations are the employee's own words. Everything under "Evidence" —
 * the status, each action and how it ended, the steps — comes from the execution
 * history and the plan, never from what the employee claimed.
 */
export function DeliverableView({ deliverable }: { deliverable: Deliverable }) {
  const status = DELIVERABLE_STATUS[deliverable.status];
  return (
    <section aria-label="Deliverable" className="mt-3 rounded-md border border-line p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-xs font-semibold tracking-wide text-muted uppercase">Deliverable</h4>
        <Badge tone={status.tone}>{status.label}</Badge>
        {deliverable.author === 'runtime' ? (
          <span className="text-xs text-muted">Written by Project HQ: the run ended early</span>
        ) : null}
      </div>

      <div className="mt-2 rounded-md bg-surface-raised p-2.5">
        <p className="text-xs font-medium text-muted">
          {deliverable.author === 'employee'
            ? 'Their report (their words — check the evidence below)'
            : 'Why it ended'}
        </p>
        <p className="mt-1 text-sm whitespace-pre-wrap break-words">{deliverable.summary}</p>
        <Items title="Findings" items={deliverable.findings} />
        <Items title="Recommendations" items={deliverable.recommendations} />
        <Items title="Outstanding" items={deliverable.outstanding} />
      </div>

      <h5 className="mt-3 text-xs font-semibold text-muted">Evidence</h5>
      {deliverable.actions.length === 0 ? (
        <p className="mt-1 text-xs text-muted">No changes were made.</p>
      ) : (
        <ul className="mt-1 flex flex-col gap-1.5" aria-label="Actions">
          {deliverable.actions.map((action) => (
            <li key={action.executionId} className="flex min-w-0 flex-wrap items-center gap-1.5">
              <Badge tone={STEP_STATUS[action.status].tone}>
                {STEP_STATUS[action.status].label}
              </Badge>
              <span className="text-xs break-words">
                {toolLabel(action.action)}: {action.summary}
              </span>
              <EntityLinks ids={action.entityIds} />
            </li>
          ))}
        </ul>
      )}
      {deliverable.completedSteps.length > 0 || deliverable.failedSteps.length > 0 ? (
        <ul className="mt-2 flex flex-col gap-1 text-xs" aria-label="Steps">
          {deliverable.completedSteps.map((step) => (
            <li key={step.stepId} className="break-words">
              <span className="font-medium text-success">Done</span> · {step.title}
              {step.outcome ? ` — ${step.outcome}` : ''}
            </li>
          ))}
          {deliverable.failedSteps.map((step) => (
            <li key={step.stepId} className="break-words">
              <span className="font-medium text-danger">Failed</span> · {step.title} — {step.reason}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function Items({ title, items }: { title: string; items: readonly string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="mt-2">
      <p className="text-xs font-medium text-muted">{title}</p>
      <ul className="mt-0.5 list-disc pl-4 text-sm">
        {items.map((item, index) => (
          <li key={`${title}-${String(index)}`} className="break-words">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Links to the tasks and projects an action touched, when they still exist. */
function EntityLinks({ ids }: { ids: readonly string[] }) {
  const { open } = useTaskLink();
  const tasks = useWorkspace((state) => state.tasks);
  const projects = useWorkspace((state) => state.projects);
  return (
    <>
      {ids.map((id) => {
        if (id.startsWith('task_')) {
          const task = tasks[id as TaskId];
          return task ? (
            <button
              key={id}
              type="button"
              className="rounded-sm text-xs font-medium text-accent-strong hover:underline"
              onClick={() => {
                open(task.id);
              }}
            >
              {task.title}
            </button>
          ) : (
            <span key={id} className="text-xs text-muted">
              (task no longer exists)
            </span>
          );
        }
        if (id.startsWith('prj_')) {
          const project = projects[id as keyof typeof projects];
          return project ? (
            <Link
              key={id}
              to={`${ROUTES.projects}/${id}`}
              className="rounded-sm text-xs font-medium text-accent-strong hover:underline"
            >
              {project.name}
            </Link>
          ) : null;
        }
        return null;
      })}
    </>
  );
}
