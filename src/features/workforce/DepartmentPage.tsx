import { Pencil } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { ROUTES } from '@/app/navigation';
import { commands } from '@/commands';
import { Avatar } from '@/components/Avatar';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Dialog } from '@/components/Dialog';
import { EmptyState } from '@/components/EmptyState';
import { Input, Select, Textarea } from '@/components/Field';
import { Page } from '@/components/Page';
import { RelativeTime } from '@/components/time';
import { toast } from '@/components/toast/toastStore';
import type { DepartmentId, EmployeeId } from '@/domain/ids';
import {
  assignmentStatus,
  deriveWorkload,
  type AssignmentStatus,
  type WorkloadState,
} from '@/domain/rules/coordination';
import { awaitsDecision } from '@/domain/rules/runs';
import { isTerminalStatus, USER_ACTOR, type Department } from '@/domain/types';
import { useApprovalNow } from '@/features/common/approvalNow';
import { todayIso } from '@/features/common/presentation';
import { EntityRef } from '@/features/runs/EntityRef';
import { useRuns } from '@/stores/runs';
import { useWorkspace } from '@/stores/workspace';
import { useAssignmentShown } from './assignmentShown';
import { WORKLOAD } from './presentation';

const GROUPS: { title: string; statuses: AssignmentStatus[] }[] = [
  { title: 'Active', statuses: ['running', 'waiting_for_approval'] },
  { title: 'Pending', statuses: ['ready', 'waiting_on_dependencies'] },
  { title: 'Needs you', statuses: ['failed', 'blocked'] },
  { title: 'Completed', statuses: ['completed'] },
];

/**
 * A department as a place where work happens (Phase 2.7): its objective and
 * lead, its people and their workload, its coordinated assignments by state,
 * its tasks that are blocked or overdue, what waits for the founder, and its
 * recent activity. Useful with or without any AI employee active.
 */
export function DepartmentPage() {
  const { departmentId } = useParams();
  const workspace = useWorkspace((state) => state);
  const runs = useRuns((list) => list);
  const [editing, setEditing] = useState(false);
  const department = workspace.departments[departmentId as DepartmentId];
  const today = todayIso();
  const now = useApprovalNow();
  const assignmentShown = useAssignmentShown();
  if (!department) {
    return (
      <Page title="Department">
        <EmptyState
          icon={Pencil}
          title="Department not found"
          description="The link may be wrong."
        />
      </Page>
    );
  }
  const members = Object.values(workspace.employees)
    .filter((employee) => employee.departmentId === department.id)
    .map((employee) => ({
      employee,
      workload: deriveWorkload(employee.id, workspace, runs, today, now),
    }));
  const memberIds = new Set<EmployeeId>(members.map(({ employee }) => employee.id));
  const lead = department.leadId ? workspace.employees[department.leadId] : undefined;
  const assignments = workspace.plans
    .filter((plan) => plan.status === 'launched' || plan.status === 'closed')
    .flatMap((plan) =>
      plan.assignments
        .filter((assignment) => assignment.departmentId === department.id)
        .map((assignment) => ({
          plan,
          assignment,
          status: assignmentStatus(plan, assignment, workspace, runs),
        })),
    );
  const tasks = Object.values(workspace.tasks).filter(
    (task) => task.departmentId === department.id,
  );
  const open = tasks.filter((task) => !isTerminalStatus(task.status));
  const blocked = open.filter((task) => task.status === 'blocked');
  const overdue = open.filter((task) => task.deadline !== null && task.deadline < today);
  const approvals = workspace.approvals.filter(
    (approval) => awaitsDecision(approval, now) && memberIds.has(approval.requesterId),
  );
  const activity = workspace.activity
    .filter((event) => event.employeeId !== null && memberIds.has(event.employeeId))
    .slice(-10)
    .reverse();
  const states = Object.keys(WORKLOAD) as WorkloadState[];

  return (
    <Page
      title={department.name}
      description={department.description}
      eyebrow={
        <Link
          to={ROUTES.workforce}
          className="rounded-sm text-sm font-medium text-accent-strong hover:underline"
        >
          ← Workforce
        </Link>
      }
      actions={
        <Button
          icon={Pencil}
          onClick={() => {
            setEditing(true);
          }}
        >
          Edit department
        </Button>
      }
    >
      <div className="flex max-w-5xl flex-col gap-6">
        <Card className="grid gap-4 p-4 text-sm sm:grid-cols-3">
          <div>
            <p className="text-xs text-muted">Objective</p>
            <p className="mt-0.5 break-words">
              {department.objective || <span className="text-muted">None set</span>}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted">Lead</p>
            <p className="mt-0.5">{lead?.name ?? <span className="text-muted">None</span>}</p>
          </div>
          <div>
            <p className="text-xs text-muted">Workload</p>
            <p className="mt-0.5 flex flex-wrap gap-1.5">
              {states
                .map(
                  (state) =>
                    [
                      state,
                      members.filter(({ workload }) => workload.state === state).length,
                    ] as const,
                )
                .filter(([, count]) => count > 0)
                .map(([state, count]) => (
                  <Badge key={state} tone={WORKLOAD[state].tone}>
                    {count} {WORKLOAD[state].label.toLowerCase()}
                  </Badge>
                ))}
            </p>
          </div>
        </Card>

        <section aria-labelledby="members-heading">
          <h2 id="members-heading" className="mb-3 text-base font-semibold">
            People <span className="font-normal text-muted">· {members.length}</span>
          </h2>
          <ul className="grid gap-2 sm:grid-cols-2">
            {members.map(({ employee, workload }) => (
              <li key={employee.id}>
                <Card className="flex items-start gap-3 p-3 text-sm">
                  <Avatar avatarId={employee.avatarId} color={department.color} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{employee.name}</span>
                      <Badge tone={WORKLOAD[workload.state].tone}>
                        {WORKLOAD[workload.state].label}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted">{employee.role}</p>
                    <p className="mt-1 text-xs break-words">{workload.reasons[0]}</p>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="assignments-heading">
          <h2 id="assignments-heading" className="mb-3 text-base font-semibold">
            Coordinated assignments{' '}
            <span className="font-normal text-muted">· {assignments.length}</span>
          </h2>
          {assignments.length === 0 ? (
            <p className="text-sm text-muted">
              None yet. Delegate an objective from the Workforce page.
            </p>
          ) : (
            <div className="grid gap-3 lg:grid-cols-2">
              {GROUPS.map((group) => {
                const items = assignments.filter((item) => group.statuses.includes(item.status));
                return (
                  <Card key={group.title} className="p-3 text-sm">
                    <h3 className="text-xs font-semibold text-muted uppercase">
                      {group.title} · {items.length}
                    </h3>
                    <ul className="mt-2 flex flex-col gap-1.5">
                      {items.map(({ plan, assignment }) => (
                        <li
                          key={`${plan.id}:${assignment.id}`}
                          className="flex flex-wrap items-center gap-1.5"
                        >
                          <Badge tone={assignmentShown(plan, assignment).tone}>
                            {assignmentShown(plan, assignment).label}
                          </Badge>
                          <Link
                            to={`${ROUTES.workforce}/plans/${plan.id}`}
                            className="rounded-sm font-medium text-accent-strong hover:underline"
                          >
                            {assignment.title}
                          </Link>
                          <span className="text-xs text-muted">
                            {workspace.employees[assignment.employeeId]?.name}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </Card>
                );
              })}
            </div>
          )}
        </section>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="p-4 text-sm">
            <h2 className="text-sm font-semibold">
              Tasks <span className="font-normal text-muted">· {open.length} open</span>
            </h2>
            <p className="mt-2 text-xs text-muted">Blocked · {blocked.length}</p>
            <ul className="mt-1 flex flex-col gap-1">
              {blocked.map((task) => (
                <li key={task.id}>
                  <EntityRef id={task.id} />{' '}
                  <span className="text-xs text-muted">{task.blockedReason}</span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-muted">Overdue · {overdue.length}</p>
            <ul className="mt-1 flex flex-col gap-1">
              {overdue.map((task) => (
                <li key={task.id}>
                  <EntityRef id={task.id} />{' '}
                  <span className="text-xs text-danger">due {task.deadline}</span>
                </li>
              ))}
            </ul>
          </Card>
          <Card className="p-4 text-sm">
            <h2 className="text-sm font-semibold">
              Waiting for you <span className="font-normal text-muted">· {approvals.length}</span>
            </h2>
            {approvals.length === 0 ? (
              <p className="mt-2 text-muted">Nothing from this department needs a decision.</p>
            ) : (
              <ul className="mt-2 flex flex-col gap-1">
                {approvals.map((approval) => (
                  <li key={approval.id}>
                    <Link
                      to={ROUTES.approvals}
                      className="rounded-sm font-medium text-accent-strong hover:underline"
                    >
                      {approval.summary}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <Card className="p-4 text-sm">
          <h2 className="text-sm font-semibold">Recent activity</h2>
          {activity.length === 0 ? (
            <p className="mt-2 text-muted">Nothing recorded yet.</p>
          ) : (
            <ul className="mt-2 flex flex-col gap-1">
              {activity.map((event) => (
                <li key={event.id} className="break-words">
                  {event.description}{' '}
                  <span className="text-xs text-muted">
                    <RelativeTime iso={event.timestamp} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {editing ? (
        <EditDepartment
          department={department}
          members={members.map(({ employee }) => employee)}
          onClose={() => {
            setEditing(false);
          }}
        />
      ) : null}
    </Page>
  );
}

function EditDepartment({
  department,
  members,
  onClose,
}: {
  department: Department;
  members: readonly { id: EmployeeId; name: string }[];
  onClose: () => void;
}) {
  const [name, setName] = useState(department.name);
  const [description, setDescription] = useState(department.description);
  const [objective, setObjective] = useState(department.objective);
  const [leadId, setLeadId] = useState<string>(department.leadId ?? '');
  const save = () => {
    const result = commands.updateDepartment(USER_ACTOR, {
      departmentId: department.id,
      patch: { name, description, objective, leadId: (leadId || null) as EmployeeId | null },
    });
    if (!result.ok) {
      toast.error('Not saved', result.error.message);
      return;
    }
    toast.success('Department saved');
    onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Edit ${department.name}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Input
          label="Name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
        <Textarea
          label="Description"
          value={description}
          onChange={(event) => {
            setDescription(event.target.value);
          }}
        />
        <Textarea
          label="Objective"
          value={objective}
          onChange={(event) => {
            setObjective(event.target.value);
          }}
        />
        <Select
          label="Lead"
          value={leadId}
          onChange={(event) => {
            setLeadId(event.target.value);
          }}
          options={[
            { value: '', label: 'No lead' },
            ...members.map((item) => ({ value: item.id, label: item.name })),
          ]}
        />
      </div>
    </Dialog>
  );
}
