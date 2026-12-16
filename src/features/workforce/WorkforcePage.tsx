import { Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { ROUTES } from '@/app/navigation';
import { Avatar } from '@/components/Avatar';
import { Badge } from '@/components/Badge';
import { buttonClasses } from '@/components/buttonStyles';
import { Card } from '@/components/Card';
import { Input, Select } from '@/components/Field';
import { Page } from '@/components/Page';
import type { EmployeeId } from '@/domain/ids';
import {
  assignmentStatus,
  deriveWorkload,
  openAssignmentsOf,
  type WorkloadState,
} from '@/domain/rules/coordination';
import { classifyRunFailure } from '@/domain/rules/runInsight';
import { awaitsDecision } from '@/domain/rules/runs';
import { isTerminalStatus } from '@/domain/types';
import { useApprovalNow } from '@/features/common/approvalNow';
import { todayIso } from '@/features/common/presentation';
import { useRuns } from '@/stores/runs';
import { useWorkspace } from '@/stores/workspace';
import { useAssignmentShown } from './assignmentShown';
import { PLAN_STATUS, WORKLOAD } from './presentation';

/**
 * The founder's view of the whole workforce (Phase 2.7): who is available,
 * working, waiting for a decision, blocked or unavailable, and why; every
 * objective in flight; every department. Counts are of records, never scores.
 */
export function WorkforcePage() {
  const workspace = useWorkspace((state) => state);
  const runs = useRuns((list) => list);
  const today = todayIso();
  const now = useApprovalNow();
  const assignmentShown = useAssignmentShown();
  const [department, setDepartment] = useState('all');
  const [employeeFilter, setEmployeeFilter] = useState('all');
  const [status, setStatus] = useState<'all' | WorkloadState>('all');
  const [project, setProject] = useState('all');
  const [search, setSearch] = useState('');

  const people = useMemo(
    () =>
      Object.values(workspace.employees).map((employee) => ({
        employee,
        department: workspace.departments[employee.departmentId],
        workload: deriveWorkload(employee.id, workspace, runs, today, now),
        assignments: openAssignmentsOf(employee.id, workspace, runs),
      })),
    [workspace, runs, today, now],
  );
  const lastFailure = (employeeId: EmployeeId) => {
    const latest = [...runs].reverse().find((run) => run.employeeId === employeeId);
    return latest ? classifyRunFailure(latest, workspace.executions) : null;
  };

  const allAssignments = workspace.plans
    .filter((plan) => plan.status === 'launched')
    .flatMap((plan) =>
      plan.assignments.map((assignment) => ({
        plan,
        assignment,
        status: assignmentStatus(plan, assignment, workspace, runs),
      })),
    );
  const countState = (state: WorkloadState) =>
    people.filter((person) => person.workload.state === state).length;
  const overdue = Object.values(workspace.tasks).filter(
    (task) => !isTerminalStatus(task.status) && task.deadline !== null && task.deadline < today,
  ).length;
  const pendingApprovals = workspace.approvals.filter((item) => awaitsDecision(item, now)).length;
  const drafts = workspace.plans.filter((plan) => plan.status === 'draft').length;

  const needle = search.trim().toLowerCase();
  const shown = people.filter(({ employee, workload, assignments }) => {
    if (department !== 'all' && employee.departmentId !== department) return false;
    if (employeeFilter !== 'all' && employee.id !== employeeFilter) return false;
    if (status !== 'all' && workload.state !== status) return false;
    if (
      project !== 'all' &&
      !assignments.some(({ plan }) => plan.projectId === project) &&
      !Object.values(workspace.tasks).some(
        (task) =>
          task.assigneeId === employee.id &&
          task.projectId === project &&
          !isTerminalStatus(task.status),
      )
    ) {
      return false;
    }
    if (
      needle !== '' &&
      !assignments.some(({ assignment }) => assignment.title.toLowerCase().includes(needle))
    ) {
      return false;
    }
    return true;
  });

  const facts: [string, number, string?][] = [
    ['Employees', people.length],
    [
      'AI access active',
      people.filter(({ employee }) => workspace.accessProfiles[employee.id]?.status === 'active')
        .length,
    ],
    ['Available', countState('available')],
    ['Working', countState('busy') + countState('at_capacity')],
    ['Waiting for you', countState('waiting')],
    ['Blocked', countState('blocked')],
    ['Unavailable', countState('unavailable')],
  ];
  const work: [string, number, string?][] = [
    [
      'Active assignments',
      allAssignments.filter(
        (item) => item.status === 'running' || item.status === 'waiting_for_approval',
      ).length,
    ],
    [
      'Pending assignments',
      allAssignments.filter(
        (item) => item.status === 'ready' || item.status === 'waiting_on_dependencies',
      ).length,
    ],
    ['Completed assignments', allAssignments.filter((item) => item.status === 'completed').length],
    ['Overdue tasks', overdue, ROUTES.tasks],
    ['Decisions waiting', pendingApprovals + drafts, ROUTES.approvals],
  ];

  return (
    <Page
      title="Workforce"
      description="Who is doing what, who is free, what is blocked, and what needs your decision."
      actions={
        // R6: the five-step "New work" (the old one-page editor stays at its address).
        <Link to={ROUTES.newWork} className={buttonClasses('primary')}>
          <Plus className="size-4" aria-hidden="true" /> New objective
        </Link>
      }
    >
      <div className="flex flex-col gap-10">
        <section aria-label="Workforce at a glance" className="grid gap-4 lg:grid-cols-2">
          <FactRow title="People" facts={facts} />
          <FactRow title="Work" facts={work} />
        </section>

        <section aria-labelledby="people-heading">
          <h2 id="people-heading" className="mb-3 text-base font-semibold">
            Employees <span className="font-normal text-muted">· {shown.length}</span>
          </h2>
          <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Select
              label="Department"
              value={department}
              onChange={(event) => {
                setDepartment(event.target.value);
              }}
              options={[
                { value: 'all', label: 'All departments' },
                ...Object.values(workspace.departments).map((item) => ({
                  value: item.id,
                  label: item.name,
                })),
              ]}
            />
            <Select
              label="Employee"
              value={employeeFilter}
              onChange={(event) => {
                setEmployeeFilter(event.target.value);
              }}
              options={[
                { value: 'all', label: 'Everyone' },
                ...Object.values(workspace.employees).map((item) => ({
                  value: item.id,
                  label: item.name,
                })),
              ]}
            />
            <Select
              label="Status"
              value={status}
              onChange={(event) => {
                setStatus(event.target.value as typeof status);
              }}
              options={[
                { value: 'all', label: 'Any status' },
                ...(Object.keys(WORKLOAD) as WorkloadState[]).map((key) => ({
                  value: key,
                  label: WORKLOAD[key].label,
                })),
              ]}
            />
            <Select
              label="Project"
              value={project}
              onChange={(event) => {
                setProject(event.target.value);
              }}
              options={[
                { value: 'all', label: 'Any project' },
                ...Object.values(workspace.projects).map((item) => ({
                  value: item.id,
                  label: item.name,
                })),
              ]}
            />
            <Input
              label="Assignment"
              type="search"
              placeholder="Search assignments"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
              }}
            />
          </div>
          {shown.length === 0 ? (
            <p className="text-sm text-muted">Nobody matches these filters.</p>
          ) : (
            <ul className="flex flex-col gap-2" aria-label="Employees">
              {shown.map(({ employee, department: dept, workload, assignments }) => {
                const shownState = WORKLOAD[workload.state];
                const failure = lastFailure(employee.id);
                return (
                  <li key={employee.id}>
                    <Card className="p-3 sm:p-4">
                      <div className="flex flex-wrap items-start gap-3">
                        <Avatar avatarId={employee.avatarId} color={dept?.color} size="md" />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="font-medium">{employee.name}</p>
                            <Badge tone={shownState.tone}>{shownState.label}</Badge>
                          </div>
                          <p className="text-xs text-muted">
                            {employee.role} ·{' '}
                            {dept ? (
                              <Link
                                to={`${ROUTES.workforce}/departments/${dept.id}`}
                                className="rounded-sm text-accent-strong hover:underline"
                              >
                                {dept.name}
                              </Link>
                            ) : null}
                          </p>
                          <ul
                            className="mt-1.5 text-sm"
                            aria-label={`Why ${employee.name} is ${shownState.label.toLowerCase()}`}
                          >
                            {workload.reasons.map((reason) => (
                              <li key={reason} className="break-words">
                                {reason}
                              </li>
                            ))}
                            {failure ? (
                              <li className="text-danger">Last run stopped: {failure.label}.</li>
                            ) : null}
                          </ul>
                          {assignments.length > 0 ? (
                            <ul className="mt-1.5 flex flex-col gap-0.5 text-xs">
                              {assignments.map(({ plan, assignment }) => {
                                const s = assignmentShown(plan, assignment);
                                return (
                                  <li
                                    key={`${plan.id}:${assignment.id}`}
                                    className="flex flex-wrap items-center gap-1.5"
                                  >
                                    <Badge tone={s.tone}>{s.label}</Badge>
                                    <Link
                                      to={`${ROUTES.workforce}/plans/${plan.id}`}
                                      className="rounded-sm font-medium text-accent-strong hover:underline"
                                    >
                                      {assignment.title}
                                    </Link>
                                  </li>
                                );
                              })}
                            </ul>
                          ) : null}
                        </div>
                        <dl className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs sm:text-right">
                          <dt className="text-muted">Assignments</dt>
                          <dd>
                            {workload.openAssignments} of {workload.capacity}
                          </dd>
                          <dt className="text-muted">Open tasks</dt>
                          <dd>{workload.openTasks}</dd>
                          <dt className="text-muted">Overdue</dt>
                          <dd className={workload.overdueTasks > 0 ? 'text-danger' : undefined}>
                            {workload.overdueTasks}
                          </dd>
                          <dt className="text-muted">Approvals</dt>
                          <dd>
                            {workload.pendingApprovals > 0 ? (
                              <Link
                                to={ROUTES.approvals}
                                className="rounded-sm font-medium text-accent-strong hover:underline"
                              >
                                {workload.pendingApprovals}
                              </Link>
                            ) : (
                              0
                            )}
                          </dd>
                          {workload.activeRun ? (
                            <>
                              <dt className="text-muted">Run</dt>
                              <dd>
                                <Link
                                  to={`${ROUTES.runs}/${workload.activeRun.id}`}
                                  className="rounded-sm font-medium text-accent-strong hover:underline"
                                >
                                  Open
                                </Link>
                              </dd>
                            </>
                          ) : null}
                        </dl>
                      </div>
                    </Card>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section aria-labelledby="objectives-heading">
          <h2 id="objectives-heading" className="mb-3 text-base font-semibold">
            Objectives <span className="font-normal text-muted">· {workspace.plans.length}</span>
          </h2>
          {workspace.plans.length === 0 ? (
            <p className="text-sm text-muted">
              No objectives yet. Define one and delegate it to one employee or several.
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {[...workspace.plans].reverse().map((plan) => {
                const statuses = plan.assignments.map((assignment) =>
                  assignmentStatus(plan, assignment, workspace, runs),
                );
                const done = statuses.filter((item) => item === 'completed').length;
                const attention = statuses.filter(
                  (item) => item === 'failed' || item === 'blocked',
                ).length;
                return (
                  <li key={plan.id}>
                    <Card className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3 text-sm">
                      <Link
                        to={`${ROUTES.workforce}/plans/${plan.id}`}
                        className="min-w-0 flex-1 rounded-sm font-medium break-words text-accent-strong hover:underline"
                      >
                        {plan.objective}
                      </Link>
                      <Badge tone={PLAN_STATUS[plan.status].tone}>
                        {PLAN_STATUS[plan.status].label}
                      </Badge>
                      <span className="text-xs text-muted">
                        {done} of {plan.assignments.length} completed
                        {attention > 0 ? ` · ${String(attention)} need you` : ''}
                      </span>
                    </Card>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section aria-labelledby="departments-heading">
          <h2 id="departments-heading" className="mb-3 text-base font-semibold">
            Departments
          </h2>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {Object.values(workspace.departments).map((dept) => {
              const members = people.filter(({ employee }) => employee.departmentId === dept.id);
              const lead = dept.leadId ? workspace.employees[dept.leadId] : undefined;
              return (
                <li key={dept.id}>
                  <Link
                    to={`${ROUTES.workforce}/departments/${dept.id}`}
                    className="block h-full rounded-lg border border-line bg-card p-3 text-sm transition-colors hover:bg-surface-hover"
                  >
                    <span className="flex items-center gap-2 font-medium">
                      <span
                        aria-hidden="true"
                        className="size-2.5 rounded-full"
                        style={{ backgroundColor: dept.color }}
                      />
                      {dept.name}
                    </span>
                    <span className="mt-1 block text-xs text-muted">
                      {members.length} member{members.length === 1 ? '' : 's'}
                      {lead ? ` · led by ${lead.name}` : ''} ·{' '}
                      {
                        members.filter(
                          ({ workload }) =>
                            workload.state === 'busy' || workload.state === 'at_capacity',
                        ).length
                      }{' '}
                      working
                    </span>
                    {dept.objective ? (
                      <span className="mt-1 block text-xs break-words">{dept.objective}</span>
                    ) : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </Page>
  );
}

function FactRow({ title, facts }: { title: string; facts: [string, number, string?][] }) {
  return (
    <Card className="p-4">
      <h2 className="text-sm font-semibold">{title}</h2>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
        {facts.map(([label, value, to]) => (
          <div key={label}>
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="text-lg font-semibold tabular-nums">
              {to && value > 0 ? (
                <Link to={to} className="rounded-sm text-accent-strong hover:underline">
                  {value}
                </Link>
              ) : (
                value
              )}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
