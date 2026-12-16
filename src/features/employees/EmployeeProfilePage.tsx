import {
  CalendarPlus,
  ListChecks,
  ListPlus,
  PencilLine,
  Plus,
  Settings2,
  ShieldCheck,
  UserX,
  Users,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { PROFILE_TABS, ROUTES, type ProfileTab } from '@/app/navigation';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { EmptyState } from '@/components/EmptyState';
import { Tabs } from '@/components/Tabs';
import { RelativeTime } from '@/components/time';
import { deriveWorkload, openAssignmentsOf } from '@/domain/rules/coordination';
import { OFFICE_LAYOUT } from '@/domain/seed';
import { isOpenMeeting, isTerminalStatus, type Task, type WorkspaceState } from '@/domain/types';
import { AgentConfigDialog } from '@/features/agents/AgentConfigDialog';
import { AgentRunPanel } from '@/features/agents/AgentRunPanel';
import { TalkPanel } from '@/features/agents/TalkPanel';
import { useProviders, usesGeminiKey } from '@/features/agents/useProviders';
import { useProviderStatus } from '@/features/agents/useProviderStatus';
import { formatDeadline, TASK_STATUS, todayIso } from '@/features/common/presentation';
import { useWorkforceActivity } from '@/features/common/useWorkforceActivity';
import { MeetingSummary } from '@/features/meetings/MeetingSummary';
import { ScheduleMeetingDialog } from '@/features/meetings/ScheduleMeetingDialog';
import { AssignExistingTaskDialog } from '@/features/tasks/AssignExistingTaskDialog';
import { AssignTaskDialog } from '@/features/tasks/AssignTaskDialog';
import { useTaskLink } from '@/features/tasks/taskLink';
import { TaskFormDialog } from '@/features/tasks/TaskFormDialog';
import { useApprovalNow } from '@/features/common/approvalNow';
import { useAssignmentShown } from '@/features/workforce/assignmentShown';
import { WORKLOAD } from '@/features/workforce/presentation';
import { useRuns } from '@/stores/runs';
import { selectEmployeeSummaries, type EmployeeSummary } from '@/stores/selectors';
import { useWorkspace } from '@/stores/workspace';
import { AccessDialog } from './AccessDialog';
import { EmployeeHeader } from './EmployeeHeader';
import {
  employeeNow,
  employeeReadiness,
  type Readiness,
  type ReadinessAction,
} from './employeeState';
import { ReadinessBlock } from './ReadinessBlock';
import { RenameEmployeeDialog } from './RenameEmployeeDialog';
import { workloadOf } from './workforce';
import { MIN_WORKLOAD_SCALE, WorkloadBar } from './WorkloadBar';

const MEETING_ROOM = OFFICE_LAYOUT.rooms.find((room) => room.kind === 'meeting');
const RECENT_ACTIVITY = 5;
const PAST_MEETINGS = 3;
const ACCESS_LABEL = { disabled: 'Disabled', active: 'Active', suspended: 'Suspended' } as const;
const ORDER: readonly Task['status'][] = ['in_progress', 'in_review', 'blocked', 'todo'];
const READINESS_ID = 'employee-readiness';

const TAB_LABEL: Record<ProfileTab, string> = {
  overview: 'Overview',
  work: 'Work',
  talk: 'Talk',
  settings: 'Settings',
};

type Dialog =
  | { kind: 'new-task' }
  | { kind: 'assign-existing' }
  | { kind: 'reassign'; task: Task }
  | { kind: 'rename' }
  | { kind: 'access' }
  | { kind: 'meeting' }
  | { kind: 'agent-config' }
  | null;

/**
 * An employee's profile (R5), a side sheet at `/employees/:employeeId`: one
 * identity header, four tabs (`?tab=`), one readiness block. Every action is the
 * same command and dialog the office inspector used before R5; only where they sit
 * changed (docs/PHASE_R5_REPORT.md has the mapping).
 */
export function EmployeeProfilePage() {
  const { employeeId } = useParams();
  const workspace = useWorkspace((state) => state);
  const team = useMemo(() => selectEmployeeSummaries(workspace), [workspace]);
  const member = team.find((item) => item.employee.id === employeeId);
  if (!member) {
    return (
      <div className="px-5 py-10">
        <h1 className="sr-only">Employee not found</h1>
        <EmptyState
          icon={UserX}
          title="This person is not in the workspace"
          description="They may have been removed, or the link is out of date."
          action={
            <Link
              to={ROUTES.employees}
              className="text-sm font-medium text-accent-strong hover:underline"
            >
              All employees
            </Link>
          }
        />
      </div>
    );
  }
  return <Profile key={member.employee.id} member={member} team={team} workspace={workspace} />;
}

function Profile({
  member,
  team,
  workspace,
}: {
  member: EmployeeSummary;
  team: readonly EmployeeSummary[];
  workspace: WorkspaceState;
}) {
  const { employee } = member;
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab: ProfileTab = PROFILE_TABS.find((id) => id === requested) ?? 'overview';
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = () => {
    setDialog(null);
  };
  const runs = useRuns((all) => all);
  const registry = useProviders();
  const { state: service } = useProviderStatus();
  // R7.3: the same activity as the office marker and every list.
  const activity = useWorkforceActivity().get(employee.id);
  const now = useMemo(() => employeeNow(activity, workspace, runs), [activity, workspace, runs]);
  // Not memoised, for the reasons given in EmployeeCard.
  const readiness = employeeReadiness(
    employee.id,
    workspace,
    runs,
    todayIso(),
    (id) => registry.get(id) !== undefined,
    {
      reachable: service.kind === 'loading' ? null : service.kind === 'ready',
      message: service.kind === 'unreachable' ? service.message : null,
      keyMissing:
        usesGeminiKey(workspace.agentConfigs[employee.id]?.provider) &&
        service.kind === 'ready' &&
        !service.status.configured,
    },
  );

  const setTab = (next: ProfileTab) => {
    setParams(
      (current) => {
        const updated = new URLSearchParams(current);
        if (next === 'overview') updated.delete('tab');
        else updated.set('tab', next);
        return updated;
      },
      { replace: true },
    );
  };
  /** From a tab that cannot proceed: to the one readiness block. */
  const showReadiness = () => {
    setTab('overview');
    requestAnimationFrame(() => {
      document.getElementById(READINESS_ID)?.focus();
    });
  };
  const onReadinessAction = (action: ReadinessAction) => {
    switch (action.kind) {
      case 'access':
        setDialog({ kind: 'access' });
        break;
      case 'config':
        setDialog({ kind: 'agent-config' });
        break;
      case 'provider-settings':
        void navigate(`${ROUTES.settings}?tab=ai`);
        break;
      case 'approval':
        void navigate(`${ROUTES.approvals}?request=${action.approvalId}`);
        break;
      case 'run':
        void navigate(`${ROUTES.runs}/${action.runId}`);
        break;
      case 'work':
        setTab('work');
        break;
    }
  };

  return (
    <div
      className="flex min-h-full flex-col px-5 pt-5 pb-10 sm:px-6"
      data-employee-profile={employee.id}
    >
      <EmployeeHeader member={member} now={now} variant="profile" />
      <div className="mt-5">
        <Tabs
          label={`${employee.name}'s profile`}
          value={tab}
          onChange={setTab}
          tabs={PROFILE_TABS.map((id) => ({
            id,
            label: TAB_LABEL[id],
            content:
              tab !== id ? null : id === 'overview' ? (
                <OverviewTab
                  member={member}
                  workspace={workspace}
                  readiness={readiness}
                  onReadinessAction={onReadinessAction}
                  onMeet={() => {
                    setDialog({ kind: 'meeting' });
                  }}
                />
              ) : id === 'work' ? (
                <WorkTab
                  member={member}
                  team={team}
                  workspace={workspace}
                  onDialog={setDialog}
                  onShowReadiness={showReadiness}
                />
              ) : id === 'talk' ? (
                <div className="-mx-5 -mt-4 sm:-mx-6">
                  <TalkPanel member={member} onShowReadiness={showReadiness} />
                </div>
              ) : (
                <SettingsTab member={member} workspace={workspace} onDialog={setDialog} />
              ),
          }))}
        />
      </div>

      <TaskFormDialog open={dialog?.kind === 'new-task'} onClose={close} assigneeId={employee.id} />
      <AssignExistingTaskDialog
        employeeId={dialog?.kind === 'assign-existing' ? employee.id : null}
        onClose={close}
      />
      {dialog?.kind === 'reassign' ? (
        <AssignTaskDialog task={dialog.task} open onClose={close} />
      ) : null}
      <AccessDialog employeeId={dialog?.kind === 'access' ? employee.id : null} onClose={close} />
      <AgentConfigDialog
        employeeId={dialog?.kind === 'agent-config' ? employee.id : null}
        onClose={close}
      />
      <RenameEmployeeDialog
        employeeId={dialog?.kind === 'rename' ? employee.id : null}
        onClose={close}
      />
      {MEETING_ROOM ? (
        <ScheduleMeetingDialog
          open={dialog?.kind === 'meeting'}
          roomId={MEETING_ROOM.id}
          roomName={MEETING_ROOM.name}
          initialParticipants={[employee.id]}
          onClose={close}
        />
      ) : null}
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="mb-2.5 text-xs font-medium text-muted">{title}</h2>
      {children}
    </section>
  );
}

/* ───────────────────────── Overview ───────────────────────── */

function OverviewTab({
  member,
  workspace,
  readiness,
  onReadinessAction,
  onMeet,
}: {
  member: EmployeeSummary;
  workspace: WorkspaceState;
  readiness: Readiness;
  onReadinessAction: (action: ReadinessAction) => void;
  onMeet: () => void;
}) {
  const { employee } = member;
  const view = useMemo(() => {
    const meetings = Object.values(workspace.meetings).filter((meeting) =>
      meeting.participantIds.includes(employee.id),
    );
    return {
      upcoming: meetings
        .filter((meeting) => isOpenMeeting(meeting.status))
        .sort((a, b) => (a.startsAt ?? '9999').localeCompare(b.startsAt ?? '9999')),
      past: meetings
        .filter((meeting) => meeting.status === 'completed')
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, PAST_MEETINGS),
      // Their own events, plus meetings they were part of.
      activity: workspace.activity
        .filter(
          (event) =>
            event.employeeId === employee.id ||
            (event.meetingId !== null &&
              (workspace.meetings[event.meetingId]?.participantIds.includes(employee.id) ?? false)),
        )
        .slice(-RECENT_ACTIVITY)
        .reverse(),
    };
  }, [workspace, employee.id]);

  return (
    <div className="flex flex-col gap-8">
      <ReadinessBlock id={READINESS_ID} readiness={readiness} onAction={onReadinessAction} />

      <Block title="Meetings">
        {view.upcoming.length === 0 ? (
          <p className="text-sm text-muted">No meeting planned with {employee.name}.</p>
        ) : (
          <ul className="flex flex-col gap-4">
            {view.upcoming.map((meeting) => (
              <li key={meeting.id}>
                <MeetingSummary meeting={meeting} workspace={workspace} />
              </li>
            ))}
          </ul>
        )}
        <Button
          icon={CalendarPlus}
          className="mt-3 pointer-coarse:min-h-11"
          disabled={!MEETING_ROOM}
          onClick={onMeet}
        >
          Meet
        </Button>
        {view.past.length > 0 ? (
          <div className="mt-5">
            <h3 className="mb-2.5 text-xs font-medium text-muted">Past meetings</h3>
            <ul className="flex flex-col gap-4">
              {view.past.map((meeting) => (
                <li key={meeting.id}>
                  <MeetingSummary meeting={meeting} workspace={workspace} showNotes />
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Block>

      {employee.skills.length > 0 ? (
        <Block title="Skills">
          <ul className="flex flex-wrap gap-1.5">
            {employee.skills.map((skill) => (
              <li
                key={skill}
                className="rounded-md bg-surface-raised px-2 py-0.5 text-xs text-muted"
              >
                {skill}
              </li>
            ))}
          </ul>
        </Block>
      ) : null}

      <Block title="Recent activity">
        {view.activity.length === 0 ? (
          <p className="text-sm text-muted">Nothing recorded yet.</p>
        ) : (
          <ol className="flex flex-col gap-3">
            {view.activity.map((event) => (
              <li key={event.id} className="text-sm">
                <p>{event.description}</p>
                <p className="mt-0.5 text-xs text-muted">
                  <RelativeTime iso={event.timestamp} />
                </p>
              </li>
            ))}
          </ol>
        )}
        <Link
          to={`${ROUTES.activity}?employee=${employee.id}`}
          className="mt-3 inline-flex min-h-8 items-center text-sm font-medium text-accent-strong hover:underline pointer-coarse:min-h-11"
        >
          All their activity
        </Link>
      </Block>
    </div>
  );
}

/* ───────────────────────── Work ───────────────────────── */

function WorkTab({
  member,
  team,
  workspace,
  onDialog,
  onShowReadiness,
}: {
  member: EmployeeSummary;
  team: readonly EmployeeSummary[];
  workspace: WorkspaceState;
  onDialog: (dialog: Dialog) => void;
  onShowReadiness: () => void;
}) {
  const { employee } = member;
  const navigate = useNavigate();
  const { open } = useTaskLink();
  const runs = useRuns((all) => all);
  const now = useApprovalNow();
  const assignmentShown = useAssignmentShown();
  const view = useMemo(() => {
    const tasks = Object.values(workspace.tasks);
    return {
      bar: workloadOf(tasks, employee.id),
      scale: Math.max(
        MIN_WORKLOAD_SCALE,
        ...team.map((other) => workloadOf(tasks, other.employee.id).segments.length),
      ),
      openTasks: tasks
        .filter((task) => task.assigneeId === employee.id && !isTerminalStatus(task.status))
        .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status)),
      unassigned: tasks.filter((task) => task.assigneeId === null && !isTerminalStatus(task.status))
        .length,
      workload: deriveWorkload(employee.id, workspace, runs, todayIso(), now),
      assignments: openAssignmentsOf(employee.id, workspace, runs),
    };
  }, [workspace, runs, employee.id, team, now]);

  return (
    <div className="flex flex-col gap-8">
      <Block title="Capacity">
        <div className="flex flex-wrap items-center gap-1.5 text-xs" aria-label="Workload">
          <Badge tone={WORKLOAD[view.workload.state].tone}>
            {WORKLOAD[view.workload.state].label}
          </Badge>
          <span className="text-muted">
            {view.workload.openAssignments} of {view.workload.capacity} assignments
          </span>
        </div>
        <p className="mt-1.5 text-xs text-muted">{view.workload.reasons.join(' ')}</p>
        <WorkloadBar workload={view.bar} scale={view.scale} className="mt-4" />
      </Block>

      <Block title={`Open tasks · ${String(view.openTasks.length)}`}>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            variant="primary"
            icon={Plus}
            className="justify-start pointer-coarse:min-h-11"
            onClick={() => {
              onDialog({ kind: 'new-task' });
            }}
          >
            Assign a new task
          </Button>
          <Button
            icon={ListPlus}
            className="justify-start pointer-coarse:min-h-11"
            onClick={() => {
              onDialog({ kind: 'assign-existing' });
            }}
          >
            Assign an existing task
            <span className="ml-2 text-xs text-muted tabular-nums">
              {view.unassigned} unassigned
            </span>
          </Button>
        </div>
        {view.openTasks.length === 0 ? (
          <p className="mt-3 text-sm text-muted">Nothing assigned right now.</p>
        ) : (
          <ul className="-mx-2 mt-2 flex flex-col">
            {view.openTasks.map((task) => (
              <li
                key={task.id}
                className="group flex items-start gap-2 rounded-md px-2 py-2 hover:bg-surface-hover"
              >
                <button
                  type="button"
                  onClick={() => {
                    open(task.id);
                  }}
                  className="min-w-0 flex-1 rounded-sm text-left"
                >
                  <span className="block text-sm font-medium">{task.title}</span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                    <Badge tone={TASK_STATUS[task.status].tone}>
                      {TASK_STATUS[task.status].label}
                    </Badge>
                    <span>{workspace.projects[task.projectId]?.name}</span>
                    {task.deadline ? <span>{formatDeadline(task.deadline)}</span> : null}
                  </span>
                </button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="shrink-0 pointer-coarse:min-h-11"
                  onClick={() => {
                    onDialog({ kind: 'reassign', task });
                  }}
                >
                  Reassign
                </Button>
              </li>
            ))}
          </ul>
        )}
        <Link
          to={`${ROUTES.newWork}?people=${employee.id}`}
          className="mt-3 inline-flex min-h-9 items-center text-sm font-medium text-accent-strong hover:underline pointer-coarse:min-h-11"
        >
          Plan new work with {employee.name}
        </Link>
        <Button
          icon={ListChecks}
          className="mt-3 flex justify-start pointer-coarse:min-h-11"
          onClick={() => {
            void navigate(`${ROUTES.tasks}?assignee=${employee.id}`);
          }}
        >
          All their tasks on the board
        </Button>
      </Block>

      {view.assignments.length > 0 ? (
        <Block title="Coordinated assignments">
          <ul className="flex flex-col gap-1.5 text-sm" aria-label="Assignments">
            {view.assignments.map(({ plan, assignment }) => {
              const status = assignmentShown(plan, assignment);
              return (
                <li
                  key={`${plan.id}:${assignment.id}`}
                  className="flex flex-wrap items-center gap-1.5"
                >
                  <Badge tone={status.tone}>{status.label}</Badge>
                  <Link
                    to={`${ROUTES.workforce}/plans/${plan.id}`}
                    className="min-w-0 truncate rounded-sm font-medium text-accent-strong hover:underline"
                  >
                    {assignment.title}
                  </Link>
                </li>
              );
            })}
          </ul>
        </Block>
      ) : null}

      {/* The existing "Instruct" panel: instruction, the live run, run history. */}
      <div className="-mx-5 border-t border-line sm:-mx-6" aria-label="AI work">
        <AgentRunPanel member={member} onShowReadiness={onShowReadiness} />
      </div>
    </div>
  );
}

/* ───────────────────────── Settings ───────────────────────── */

function SettingsTab({
  member,
  workspace,
  onDialog,
}: {
  member: EmployeeSummary;
  workspace: WorkspaceState;
  onDialog: (dialog: Dialog) => void;
}) {
  const { employee, department } = member;
  const navigate = useNavigate();
  const config = workspace.agentConfigs[employee.id];
  const access = workspace.accessProfiles[employee.id]?.status ?? 'disabled';
  const row = 'flex flex-wrap items-center justify-between gap-x-4 gap-y-2';
  return (
    <div className="flex flex-col gap-8">
      <Block title="Name">
        <div className={row}>
          <p className="min-w-0 text-sm break-words">{employee.name}</p>
          <Button
            icon={PencilLine}
            aria-label={`Rename ${employee.name}`}
            className="pointer-coarse:min-h-11"
            onClick={() => {
              onDialog({ kind: 'rename' });
            }}
          >
            Rename
          </Button>
        </div>
      </Block>

      <Block title="AI access">
        <div className={row}>
          <p className="text-sm">
            {ACCESS_LABEL[access]}
            <span className="block text-xs text-muted">
              What they may read and do, and what needs your approval.
            </span>
          </p>
          <Button
            icon={ShieldCheck}
            className="pointer-coarse:min-h-11"
            onClick={() => {
              onDialog({ kind: 'access' });
            }}
          >
            Manage AI access
          </Button>
        </div>
      </Block>

      <Block title="AI configuration">
        <div className={row}>
          <p className="min-w-0 text-sm break-words">
            {config?.provider
              ? `${config.provider} · ${config.model}`
              : 'No AI provider configured.'}
            <span className="block text-xs text-muted">
              Provider, model, instructions and limits for their runs.
            </span>
          </p>
          <Button
            icon={Settings2}
            className="pointer-coarse:min-h-11"
            onClick={() => {
              onDialog({ kind: 'agent-config' });
            }}
          >
            Configure AI
          </Button>
        </div>
      </Block>

      <Block title="Department">
        <div className={row}>
          <p className="text-sm">{department?.name ?? 'No department'}</p>
          <div className="flex flex-wrap gap-2">
            {department ? (
              <Link
                to={`${ROUTES.workforce}/departments/${department.id}`}
                className="inline-flex min-h-9 items-center text-sm font-medium text-accent-strong hover:underline pointer-coarse:min-h-11"
              >
                Department workspace
              </Link>
            ) : null}
            <Button
              icon={Users}
              className="pointer-coarse:min-h-11"
              onClick={() => {
                void navigate({ pathname: ROUTES.employees, hash: employee.departmentId });
              }}
            >
              See the {department?.name ?? 'department'} team
            </Button>
          </div>
        </div>
      </Block>

      <p className="text-xs text-subtle">
        Role, department and skills cannot be edited in this version.
      </p>
    </div>
  );
}
