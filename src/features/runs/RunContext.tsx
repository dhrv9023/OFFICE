import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { employeeProfilePath, ROUTES } from '@/app/navigation';
import { Badge, type Tone } from '@/components/Badge';
import { Card } from '@/components/Card';
import type { Relation, RunContext as Context } from '@/domain/rules/runContext';
import type { CoordinationPlan, PlanAssignment, Run } from '@/domain/types';
import { PROJECT_STATUS, TASK_STATUS } from '@/features/common/presentation';
import { useTaskLink } from '@/features/tasks/taskLink';
import { useAssignmentShown } from '@/features/workforce/assignmentShown';
import { PLAN_STATUS } from '@/features/workforce/presentation';
import { useWorkspace } from '@/stores/workspace';
import { EntityRef } from './EntityRef';

const linkClass =
  'rounded-sm text-left font-medium break-words text-accent-strong hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center';

/**
 * R7.5: the work a run belongs to, with a way to each record. Statuses here are
 * what the records say NOW; the run's own outcome does not change with them. Each
 * entry says how the relationship is known, and an unknown one is said, not filled in.
 */
export function RunContext({ run, context }: { run: Run; context: Context }) {
  const { open: openTask } = useTaskLink();
  const { employee, department, plan, assignment, task, project, meeting, retriedRunId } = context;
  const viaRetry = retriedRunId !== null;
  return (
    <Card className="p-4" aria-labelledby="run-context-heading">
      <h2 id="run-context-heading" className="text-sm font-semibold">
        What it was for
      </h2>
      <p className="mt-0.5 text-xs text-muted">
        Linked records as they are now. What happened to them later does not change this run.
      </p>
      <dl className="mt-3 grid gap-x-6 gap-y-4 text-sm sm:grid-cols-2">
        <Entry
          label="Employee"
          relation={employee}
          absent="No employee is recorded."
          source="Named by the run."
        >
          {(record) => (
            <>
              <Link to={employeeProfilePath(record.id)} className={linkClass}>
                {record.name}
              </Link>
              <p className="text-xs text-muted">
                {[record.role, department?.name].filter(Boolean).join(' · ')}
              </p>
            </>
          )}
        </Entry>

        <Entry
          label="Project"
          relation={project}
          absent="No project is linked to this run."
          source={
            'record' in meeting
              ? 'The project of the meeting it prepared for.'
              : 'record' in task
                ? 'The project of its task.'
                : 'The project of its plan.'
          }
        >
          {(record) => (
            <Named status={PROJECT_STATUS[record.status]}>
              <Link to={`${ROUTES.projects}/${record.id}`} className={linkClass}>
                {record.name}
              </Link>
            </Named>
          )}
        </Entry>

        <Entry
          label="Plan"
          relation={plan}
          absent="No plan is linked to this run."
          source={viaRetry ? 'Through the run it retries.' : 'Named by the run.'}
        >
          {(record) => (
            <>
              <Named status={PLAN_STATUS[record.status]}>
                <Link to={`${ROUTES.workforce}/plans/${record.id}`} className={linkClass}>
                  {record.objective}
                </Link>
              </Named>
              <Assignment plan={record} relation={assignment} />
            </>
          )}
        </Entry>

        <Entry
          label="Task"
          relation={task}
          absent="No task is linked to this run."
          source="The task of its assignment."
        >
          {(record) => (
            <>
              <Named status={TASK_STATUS[record.status]}>
                <button
                  type="button"
                  className={linkClass}
                  onClick={() => {
                    openTask(record.id);
                  }}
                >
                  {record.title}
                </button>
              </Named>
              {record.status === 'blocked' && record.blockedReason ? (
                <p className="text-xs break-words text-muted">Blocked: {record.blockedReason}</p>
              ) : null}
            </>
          )}
        </Entry>

        {run.link?.kind === 'meeting_preparation' || 'record' in meeting ? (
          <Entry
            label="Meeting it prepared for"
            relation={meeting}
            absent="No meeting is linked."
            source={viaRetry ? 'Through the run it retries.' : 'Named by the run.'}
          >
            {(record) => (
              <Link to={ROUTES.meetings} className={linkClass}>
                {record.title}
              </Link>
            )}
          </Entry>
        ) : null}

        {retriedRunId ? (
          <div className="min-w-0">
            <dt className="text-xs text-muted">Retries an action of</dt>
            <dd className="mt-0.5">
              <EntityRef id={retriedRunId} />
            </dd>
          </div>
        ) : null}
      </dl>
    </Card>
  );
}

function Named({
  status,
  children,
}: {
  status: { label: string; tone: Tone };
  children: ReactNode;
}) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {children}
      <Badge tone={status.tone}>{status.label}</Badge>
    </p>
  );
}

function Entry<T>({
  label,
  relation,
  absent,
  source,
  children,
}: {
  label: string;
  relation: Relation<T>;
  /** Said when the records say there is none. */
  absent: string;
  /** How the relationship is known. */
  source: string;
  children: (record: T) => ReactNode;
}) {
  return (
    <div className="min-w-0" data-relation={label} data-quality={relation.quality}>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5">
        {'record' in relation ? (
          <>
            {children(relation.record)}
            <p className="mt-0.5 text-xs text-subtle">{source}</p>
          </>
        ) : relation.quality === 'inconsistent' ? (
          <>
            <p>The records disagree, so none is shown as the answer:</p>
            <ul className="mt-0.5 flex flex-col gap-0.5">
              {relation.ids.map((id, index) => (
                <li key={`${id}-${String(index)}`}>
                  <EntityRef id={id} />
                </li>
              ))}
            </ul>
          </>
        ) : relation.reason === 'not_linked' ? (
          <p className="text-muted">{absent}</p>
        ) : relation.reason === 'missing' ? (
          <p className="text-muted">
            This record no longer exists.{' '}
            <code className="font-mono text-[11px] break-all">{relation.id}</code>
          </p>
        ) : (
          <p className="text-muted">Unknown: the record that would say is no longer kept.</p>
        )}
      </dd>
    </div>
  );
}

/** Its part of the plan, apart from the plan's own status. */
function Assignment({
  plan,
  relation,
}: {
  plan: CoordinationPlan;
  relation: Relation<PlanAssignment>;
}) {
  const assignmentShown = useAssignmentShown();
  const employees = useWorkspace((state) => state.employees);
  if (relation.quality === 'inconsistent') {
    return <p className="mt-1 text-xs text-muted">Its assignment appears more than once.</p>;
  }
  if (!('record' in relation)) {
    return (
      <p className="mt-1 text-xs text-muted">
        Assignment {relation.id ?? ''} is no longer in this plan.
      </p>
    );
  }
  const statusOf = (assignment: PlanAssignment) => assignmentShown(plan, assignment);
  const assignment = relation.record;
  const status = statusOf(assignment);
  const owner = employees[assignment.employeeId];
  return (
    <div className="mt-1.5 border-l-2 border-line pl-2.5 text-xs">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-muted">Assignment {assignment.id}</span>
        <span className="font-medium break-words">{assignment.title}</span>
        <Badge tone={status.tone}>{status.label}</Badge>
      </p>
      <p className="mt-0.5 text-muted">
        Owner now: {owner ? owner.name : `${assignment.employeeId} (no longer exists)`}
      </p>
      {assignment.dependsOn.length > 0 ? (
        <p className="mt-0.5 text-muted">
          After:{' '}
          {assignment.dependsOn
            .map((id) => {
              const before = plan.assignments.find((item) => item.id === id);
              return before
                ? `${before.title} (${statusOf(before).label.toLowerCase()})`
                : `${id} (not in the plan)`;
            })
            .join(', ')}
        </p>
      ) : null}
    </div>
  );
}
