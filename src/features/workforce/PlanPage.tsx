import { Ban, CheckCircle2, Plus, Rocket, RotateCcw, Sparkles, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { agentRuntime } from '@/app/agentRuntime';
import { ROUTES } from '@/app/navigation';
import { draftWithCoordinator } from '@/app/workforce';
import { commands, type PlanAssignmentInput } from '@/commands';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Dialog } from '@/components/Dialog';
import { EmptyState } from '@/components/EmptyState';
import { Input, Select, Textarea } from '@/components/Field';
import { Page } from '@/components/Page';
import { RelativeTime } from '@/components/time';
import { toast } from '@/components/toast/toastStore';
import type { EmployeeId, PlanId, ProjectId } from '@/domain/ids';
import {
  assignmentStatus,
  deriveWorkload,
  planWarnings,
  runsOfAssignment,
  validatePlan,
} from '@/domain/rules/coordination';
import { buildPlanReport } from '@/domain/rules/reports';
import {
  PLAN_LIMITS,
  PRIORITIES,
  USER_ACTOR,
  type CoordinationPlan,
  type Priority,
  type Run,
  type WorkspaceState,
} from '@/domain/types';
import { useApprovalNow } from '@/features/common/approvalNow';
import { todayIso } from '@/features/common/presentation';
import { EntityRef } from '@/features/runs/EntityRef';
import { useContinue, useRunRecovery } from '@/features/runs/recoveryActions';
import { REPORT_RETENTION, reportPath } from '@/features/runs/reportLink';
import { taskLockReason } from '@/features/tasks/taskMoves';
import { useRuns } from '@/stores/runs';
import { useWorkspace } from '@/stores/workspace';
import { useAssignmentShown } from './assignmentShown';
import { PLAN_STATUS, WORKLOAD } from './presentation';

/**
 * One business objective (Phase 2.7). As a draft: the founder writes the
 * objective, picks the project and the people, drafts the assignments by hand
 * or with the coordinator, edits them, reviews problems, warnings and each
 * owner's readiness, and launches. Once launched: every assignment's real
 * status, its task and runs, and the consolidated report.
 */
export function PlanPage() {
  const { planId } = useParams();
  const plan = useWorkspace((state) => state.plans.find((item) => item.id === planId));
  if (planId === 'new') return <DraftEditor plan={null} />;
  if (!plan) {
    return (
      <Page title="Objective">
        <EmptyState
          icon={Ban}
          title="Objective not found"
          description="It may have been removed with older history, or the link is wrong."
        />
      </Page>
    );
  }
  return plan.status === 'draft' ? (
    <DraftEditor key={plan.id} plan={plan} />
  ) : (
    <PlanTracker plan={plan} />
  );
}

/* ───────────────────────── Draft ───────────────────────── */

interface Row extends PlanAssignmentInput {
  readonly instructions: string;
  readonly priority: Priority;
  readonly deadline: string | null;
  readonly dependsOn: readonly string[];
}

const toRows = (plan: CoordinationPlan | null): Row[] =>
  plan?.assignments.map((item) => ({
    id: item.id,
    title: item.title,
    instructions: item.instructions,
    employeeId: item.employeeId,
    priority: item.priority,
    deadline: item.deadline,
    dependsOn: item.dependsOn,
  })) ?? [];

function nextId(rows: readonly Row[]): string {
  for (let index = 1; ; index++) {
    const id = `a${String(index)}`;
    if (!rows.some((row) => row.id === id)) return id;
  }
}

function DraftEditor({ plan }: { plan: CoordinationPlan | null }) {
  const workspace = useWorkspace((state) => state);
  const runs = useRuns((list) => list);
  const navigate = useNavigate();
  const [objective, setObjective] = useState(plan?.objective ?? '');
  const [instructions, setInstructions] = useState(plan?.instructions ?? '');
  const [projectId, setProjectId] = useState<string>(plan?.projectId ?? '');
  const [rows, setRows] = useState<Row[]>(toRows(plan));
  const [scope, setScope] = useState('all');
  const configured = Object.values(workspace.employees).filter(
    (employee) => workspace.agentConfigs[employee.id]?.provider,
  );
  const [coordinator, setCoordinator] = useState<string>(
    (plan?.author.kind === 'coordinator' ? plan.author.employeeId : configured[0]?.id) ?? '',
  );
  const [drafting, setDrafting] = useState(false);
  // The coordinator's reasoning travels with the navigation to the saved draft.
  const rationale = (useLocation().state as { rationale?: string } | null)?.rationale ?? '';
  const [launching, setLaunching] = useState(false);
  const today = todayIso();
  const now = useApprovalNow();

  const candidates = Object.values(workspace.employees).filter(
    (employee) => scope === 'all' || employee.departmentId === scope,
  );
  const draft = {
    id: plan?.id ?? 'cpl_new',
    objective,
    instructions,
    projectId: (projectId || null) as ProjectId | null,
    assignments: rows.map((row) => ({
      ...row,
      departmentId: workspace.employees[row.employeeId]?.departmentId ?? ('dept_unknown' as const),
      taskId: null,
    })),
  };
  const problems = validatePlan(draft, workspace, { forLaunch: true });
  const warnings = planWarnings(draft, workspace);

  const update = (index: number, patch: Partial<Row>) => {
    setRows((current) => current.map((row, at) => (at === index ? { ...row, ...patch } : row)));
  };
  const save = (): CoordinationPlan | null => {
    const input = {
      objective,
      instructions,
      projectId: (projectId || null) as ProjectId | null,
      assignments: rows,
    };
    const result = plan
      ? commands.updatePlan(USER_ACTOR, { planId: plan.id, patch: input })
      : commands.createPlan(USER_ACTOR, input);
    if (!result.ok) {
      toast.error('Not saved', result.error.message);
      return null;
    }
    if (!plan) void navigate(`${ROUTES.workforce}/plans/${result.value.id}`, { replace: true });
    return result.value;
  };
  const draftWithAi = async () => {
    if (objective.trim() === '') {
      toast.error('Write the objective first');
      return;
    }
    setDrafting(true);
    const result = await draftWithCoordinator({
      objective,
      instructions,
      projectId: (projectId || null) as ProjectId | null,
      coordinatorId: coordinator as EmployeeId,
      candidateIds: candidates.map((employee) => employee.id),
    });
    setDrafting(false);
    if (!result.ok) {
      toast.error('The coordinator could not draft a plan', result.reason);
      return;
    }
    if (plan) unwrapCancel(plan.id);
    toast.success('Draft ready for your review', 'Nothing is assigned until you launch it.');
    void navigate(`${ROUTES.workforce}/plans/${result.plan.id}`, {
      replace: true,
      state: { rationale: result.rationale },
    });
  };

  return (
    <Page
      title={plan ? 'Review the objective' : 'New business objective'}
      description="Define the objective, choose the project and the people, review the proposed assignments, then launch. Nothing is assigned or started before you launch."
      eyebrow={
        <Link
          to={ROUTES.workforce}
          className="rounded-sm text-sm font-medium text-accent-strong hover:underline"
        >
          ← Workforce
        </Link>
      }
    >
      <div className="flex max-w-5xl flex-col gap-6">
        {plan?.author.kind === 'coordinator' ? (
          <p className="rounded-lg border border-line bg-surface-raised p-3 text-sm">
            Drafted by the coordinator ({plan.author.model}, using{' '}
            {workspace.employees[plan.author.employeeId]?.name ?? 'an employee'}&rsquo;s
            configuration). It is a proposal: edit anything before launching.
            {rationale ? (
              <span className="mt-1 block text-muted">Its reasoning: {rationale}</span>
            ) : null}
          </p>
        ) : null}

        <Card className="flex flex-col gap-4 p-4">
          <Textarea
            label="Objective"
            placeholder="e.g. Prepare the launch strategy for our new product"
            value={objective}
            maxLength={PLAN_LIMITS.objective}
            onChange={(event) => {
              setObjective(event.target.value);
            }}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Select
              label="Project"
              hint="Assignments become tasks in this project."
              value={projectId}
              onChange={(event) => {
                setProjectId(event.target.value);
              }}
              options={[
                { value: '', label: 'Choose a project' },
                ...Object.values(workspace.projects)
                  .filter((item) => item.status !== 'archived' && item.status !== 'completed')
                  .map((item) => ({ value: item.id, label: item.name })),
              ]}
            />
            <Select
              label="People to consider"
              value={scope}
              onChange={(event) => {
                setScope(event.target.value);
              }}
              options={[
                { value: 'all', label: 'Everyone' },
                ...Object.values(workspace.departments).map((item) => ({
                  value: item.id,
                  label: item.name,
                })),
              ]}
            />
          </div>
          <Textarea
            label="Instructions for everyone"
            hint="Optional context, constraints or deadlines."
            value={instructions}
            maxLength={PLAN_LIMITS.instructions}
            onChange={(event) => {
              setInstructions(event.target.value);
            }}
          />
        </Card>

        <section aria-labelledby="assignments-heading" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 id="assignments-heading" className="text-base font-semibold">
              Proposed assignments{' '}
              <span className="font-normal text-muted">
                · {rows.length} of at most {PLAN_LIMITS.maxAssignments}
              </span>
            </h2>
            <div className="flex flex-wrap items-end gap-2">
              {configured.length > 0 ? (
                <>
                  <div className="w-56">
                    <Select
                      label="Coordinator"
                      hint="Drafts only; no tools, no access."
                      value={coordinator}
                      onChange={(event) => {
                        setCoordinator(event.target.value);
                      }}
                      options={configured.map((employee) => ({
                        value: employee.id,
                        label: `${employee.name} (${workspace.agentConfigs[employee.id]?.model ?? ''})`,
                      }))}
                    />
                  </div>
                  <Button icon={Sparkles} loading={drafting} onClick={() => void draftWithAi()}>
                    Draft with coordinator
                  </Button>
                </>
              ) : null}
              <Button
                icon={Plus}
                disabled={rows.length >= PLAN_LIMITS.maxAssignments}
                onClick={() => {
                  setRows((current) => [
                    ...current,
                    {
                      id: nextId(current),
                      title: '',
                      instructions: '',
                      employeeId: (candidates[0]?.id ?? '') as EmployeeId,
                      priority: 'medium',
                      deadline: null,
                      dependsOn: [],
                    },
                  ]);
                }}
              >
                Add assignment
              </Button>
            </div>
          </div>
          {rows.length === 0 ? (
            <p className="text-sm text-muted">
              No assignments yet. Add them yourself, or let the coordinator draft them for you to
              edit.
            </p>
          ) : (
            <ol className="flex flex-col gap-3">
              {rows.map((row, index) => {
                const workload = workspace.employees[row.employeeId]
                  ? deriveWorkload(row.employeeId, workspace, runs, today, now)
                  : null;
                return (
                  <li key={row.id}>
                    <Card className="flex flex-col gap-3 p-4" aria-label={`Assignment ${row.id}`}>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge>{row.id}</Badge>
                        {workload ? (
                          <Badge tone={WORKLOAD[workload.state].tone}>
                            {WORKLOAD[workload.state].label}
                          </Badge>
                        ) : null}
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={Trash2}
                          className="ml-auto"
                          onClick={() => {
                            setRows((current) =>
                              current
                                .filter((_, at) => at !== index)
                                .map((item) => ({
                                  ...item,
                                  dependsOn: item.dependsOn.filter((id) => id !== row.id),
                                })),
                            );
                          }}
                        >
                          Remove
                        </Button>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Input
                          label="Assignment"
                          value={row.title}
                          maxLength={PLAN_LIMITS.assignmentTitle}
                          onChange={(event) => {
                            update(index, { title: event.target.value });
                          }}
                        />
                        <Select
                          label="Owner"
                          value={row.employeeId}
                          onChange={(event) => {
                            update(index, { employeeId: event.target.value as EmployeeId });
                          }}
                          options={Object.values(workspace.employees).map((employee) => ({
                            value: employee.id,
                            label: `${employee.name} · ${employee.role}`,
                          }))}
                        />
                        <Select
                          label="Priority"
                          value={row.priority}
                          onChange={(event) => {
                            update(index, { priority: event.target.value as Priority });
                          }}
                          options={PRIORITIES.map((value) => ({ value, label: value }))}
                        />
                        <Input
                          label="Due"
                          type="date"
                          value={row.deadline ?? ''}
                          onChange={(event) => {
                            update(index, { deadline: event.target.value || null });
                          }}
                        />
                      </div>
                      <Textarea
                        label="Instructions"
                        value={row.instructions}
                        maxLength={PLAN_LIMITS.assignmentInstructions}
                        onChange={(event) => {
                          update(index, { instructions: event.target.value });
                        }}
                      />
                      {rows.length > 1 ? (
                        <fieldset className="text-sm">
                          <legend className="text-xs text-muted">Starts after</legend>
                          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                            {rows
                              .filter((other) => other.id !== row.id)
                              .map((other) => (
                                <label key={other.id} className="flex items-center gap-1.5">
                                  <input
                                    type="checkbox"
                                    checked={row.dependsOn.includes(other.id)}
                                    onChange={(event) => {
                                      update(index, {
                                        dependsOn: event.target.checked
                                          ? [...row.dependsOn, other.id]
                                          : row.dependsOn.filter((id) => id !== other.id),
                                      });
                                    }}
                                  />
                                  {other.id} {other.title ? `· ${other.title}` : ''}
                                </label>
                              ))}
                          </div>
                        </fieldset>
                      ) : null}
                    </Card>
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        <ReviewPanel problems={problems} warnings={warnings} rows={rows} workspace={workspace} />

        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            icon={Rocket}
            disabled={problems.length > 0}
            onClick={() => {
              const saved = save();
              if (saved) setLaunching(true);
            }}
          >
            Review and launch…
          </Button>
          <Button
            onClick={() => {
              if (save()) toast.success('Draft saved', 'Nothing was assigned or started.');
            }}
          >
            Save draft
          </Button>
          {plan ? (
            <Button
              variant="ghost"
              icon={Ban}
              onClick={() => {
                const result = commands.cancelPlan(USER_ACTOR, { planId: plan.id });
                if (result.ok) {
                  toast.success('Draft discarded');
                  void navigate(ROUTES.workforce);
                } else toast.error('Not discarded', result.error.message);
              }}
            >
              Discard draft
            </Button>
          ) : null}
        </div>
      </div>
      {launching && plan ? (
        <LaunchDialog
          plan={plan}
          workspace={workspace}
          warnings={warnings.length}
          onClose={() => {
            setLaunching(false);
          }}
        />
      ) : null}
    </Page>
  );
}

/** A draft replaced by the coordinator's new one is cancelled, not deleted. */
function unwrapCancel(planId: PlanId) {
  commands.cancelPlan(USER_ACTOR, { planId });
}

function ReviewPanel({
  problems,
  warnings,
  rows,
  workspace,
}: {
  problems: ReturnType<typeof validatePlan>;
  warnings: ReturnType<typeof planWarnings>;
  rows: readonly Row[];
  workspace: WorkspaceState;
}) {
  const owners = [...new Set(rows.map((row) => row.employeeId))].filter(
    (id) => workspace.employees[id],
  );
  return (
    <Card className="p-4 text-sm" aria-label="Review before launch">
      <h2 className="text-sm font-semibold">Before you launch</h2>
      {problems.length > 0 ? (
        <ul className="mt-2 list-disc pl-5 text-danger" aria-label="Problems">
          {problems.map((problem) => (
            <li key={`${problem.field}:${problem.message}`}>{problem.message}</li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-success">
          The plan is valid: owners exist, dependencies have no cycles and stay within{' '}
          {PLAN_LIMITS.maxDependencyLevels} levels.
        </p>
      )}
      {warnings.length > 0 ? (
        <ul className="mt-2 list-disc pl-5 text-warning" aria-label="Warnings">
          {warnings.map((warning) => (
            <li key={`${warning.kind}:${warning.assignmentId ?? ''}:${warning.message}`}>
              {warning.message}
            </li>
          ))}
        </ul>
      ) : null}
      {owners.length > 0 ? (
        <div className="mt-3">
          <p className="text-xs font-medium text-muted">
            Permissions are checked separately for each owner, on every action they take. Launching
            grants nothing.
          </p>
          <ul className="mt-1 flex flex-col gap-1 text-xs">
            {owners.map((id) => {
              const profile = workspace.accessProfiles[id];
              const config = workspace.agentConfigs[id];
              const holds = (profile?.grants ?? []).map((grant) => grant.permission);
              return (
                <li key={id}>
                  <span className="font-medium">{workspace.employees[id]?.name}</span>: AI access{' '}
                  {profile?.status ?? 'not set up'}; model{' '}
                  {config?.provider ? config.model : 'not configured'};{' '}
                  {holds.includes('task.create')
                    ? 'can propose tasks (you approve each)'
                    : 'cannot create tasks'}
                  ; {holds.includes('project.read') ? 'can read projects' : 'cannot read projects'}.
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </Card>
  );
}

function LaunchDialog({
  plan,
  workspace,
  warnings,
  onClose,
}: {
  plan: CoordinationPlan;
  workspace: WorkspaceState;
  warnings: number;
  onClose: () => void;
}) {
  const launch = () => {
    const result = commands.launchPlan(USER_ACTOR, { planId: plan.id });
    if (!result.ok) {
      toast.error('Not launched', result.error.message);
      return;
    }
    toast.success(
      'Launched',
      `${String(plan.assignments.length)} task(s) created. Assignments start as their prerequisites complete.`,
    );
    onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      role="alertdialog"
      title="Launch this objective?"
      description={`Each assignment becomes a task for its owner in ${workspace.projects[plan.projectId ?? ('' as ProjectId)]?.name ?? 'the project'}, and starts when the work it depends on is completed. Every change an employee proposes still needs its own checks and your approval where required.`}
      footer={
        <>
          <Button onClick={onClose}>Not yet</Button>
          <Button variant="primary" icon={Rocket} onClick={launch}>
            Launch {plan.assignments.length} assignment{plan.assignments.length === 1 ? '' : 's'}
          </Button>
        </>
      }
    >
      <ul className="flex flex-col gap-1 text-sm">
        {plan.assignments.map((assignment) => (
          <li key={assignment.id}>
            <span className="font-medium">{workspace.employees[assignment.employeeId]?.name}</span>:{' '}
            {assignment.title}
            {assignment.dependsOn.length > 0 ? (
              <span className="text-muted"> · after {assignment.dependsOn.join(', ')}</span>
            ) : null}
          </li>
        ))}
      </ul>
      {warnings > 0 ? (
        <p className="mt-3 text-sm text-warning">{warnings} warning(s) above: review them first.</p>
      ) : null}
    </Dialog>
  );
}

/* ───────────────────────── Launched ───────────────────────── */

function PlanTracker({ plan }: { plan: CoordinationPlan }) {
  const workspace = useWorkspace((state) => state);
  const runs = useRuns((list) => list);
  const assignmentShown = useAssignmentShown();
  const [cancelling, setCancelling] = useState(false);
  const report = buildPlanReport(plan, workspace, runs);
  const project = plan.projectId ? workspace.projects[plan.projectId] : undefined;

  const cancel = () => {
    const notStarted = plan.assignments
      .filter((assignment) => runsOfAssignment(plan.id, assignment.id, runs).length === 0)
      .map((assignment) => assignment.id);
    const result = commands.cancelPlan(USER_ACTOR, { planId: plan.id, notStarted });
    if (!result.ok) {
      toast.error('Not cancelled', result.error.message);
      return;
    }
    // Stop work in progress for this objective (each through the runtime's own cancel).
    for (const run of runs) {
      if (run.link?.kind === 'assignment' && run.link.planId === plan.id && run.endedAt === null) {
        void agentRuntime.cancel(run.id);
      }
    }
    toast.success(
      'Objective cancelled',
      'Unstarted tasks were cancelled; completed work keeps its records.',
    );
    setCancelling(false);
  };

  return (
    <Page
      title={plan.objective}
      description={`${PLAN_STATUS[plan.status].label}${project ? ` · ${project.name}` : ''}`}
      eyebrow={
        <Link
          to={ROUTES.workforce}
          className="rounded-sm text-sm font-medium text-accent-strong hover:underline"
        >
          ← Workforce
        </Link>
      }
      actions={
        plan.status === 'launched' ? (
          <div className="flex flex-wrap gap-2">
            <Button
              icon={CheckCircle2}
              onClick={() => {
                const result = commands.closePlan(USER_ACTOR, { planId: plan.id });
                if (result.ok) toast.success('Objective closed');
                else toast.error('Not closed', result.error.message);
              }}
            >
              Close objective
            </Button>
            <Button
              variant="danger"
              icon={Ban}
              onClick={() => {
                setCancelling(true);
              }}
            >
              Cancel objective…
            </Button>
          </div>
        ) : undefined
      }
    >
      <div className="flex max-w-5xl flex-col gap-6">
        <section aria-labelledby="progress-heading">
          <h2 id="progress-heading" className="mb-3 text-base font-semibold">
            Assignments{' '}
            <span className="font-normal text-muted">
              · {report.counts.completed} of {report.counts.total} completed
            </span>
          </h2>
          <ol className="flex flex-col gap-2">
            {plan.assignments.map((assignment) => {
              const status = assignmentStatus(plan, assignment, workspace, runs);
              const own = runsOfAssignment(plan.id, assignment.id, runs);
              const latest = own.at(-1);
              const shown = assignmentShown(plan, assignment);
              const task = assignment.taskId ? workspace.tasks[assignment.taskId] : undefined;
              // The conditions `reassignAssignment` checks: not started, and a task that can change.
              const canReassign =
                plan.status === 'launched' &&
                own.length === 0 &&
                task !== undefined &&
                taskLockReason(task, workspace.projects[task.projectId]) === null;
              return (
                <li key={assignment.id}>
                  <Card className="p-3 text-sm" aria-label={`Assignment ${assignment.id}`}>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge>{assignment.id}</Badge>
                      <Badge tone={shown.tone}>{shown.label}</Badge>
                      <span className="font-medium break-words">{assignment.title}</span>
                      <span className="ml-auto text-xs text-muted">
                        {workspace.employees[assignment.employeeId]?.name ?? assignment.employeeId}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                      {assignment.taskId ? (
                        <span>
                          Task <EntityRef id={assignment.taskId} />
                        </span>
                      ) : null}
                      {assignment.dependsOn.length > 0 ? (
                        <span>
                          After{' '}
                          {assignment.dependsOn
                            .map((id) => {
                              const before = plan.assignments.find((item) => item.id === id);
                              return before
                                ? `${id} (${assignmentShown(plan, before).label.toLowerCase()})`
                                : id;
                            })
                            .join(', ')}
                        </span>
                      ) : null}
                      {own.map((run) => (
                        <Link
                          key={run.id}
                          to={`${ROUTES.runs}/${run.id}`}
                          className="rounded-sm font-medium text-accent-strong hover:underline"
                        >
                          Run <RelativeTime iso={run.startedAt} />
                        </Link>
                      ))}
                      {latest?.deliverable ? (
                        <Link
                          to={reportPath(latest.id)}
                          aria-label={`Read the report: ${assignment.title}`}
                          className="rounded-sm font-medium text-accent-strong hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
                        >
                          Read report
                        </Link>
                      ) : null}
                    </div>
                    {canReassign ? (
                      <div className="mt-2 max-w-xs">
                        <Select
                          label="Owner (not started yet)"
                          value={assignment.employeeId}
                          onChange={(event) => {
                            const result = commands.reassignAssignment(USER_ACTOR, {
                              planId: plan.id,
                              assignmentId: assignment.id,
                              employeeId: event.target.value as EmployeeId,
                              notStarted:
                                runsOfAssignment(plan.id, assignment.id, runs).length === 0,
                            });
                            if (result.ok)
                              toast.success('Reassigned', 'The task moved to its new owner.');
                            else toast.error('Not reassigned', result.error.message);
                          }}
                          options={Object.values(workspace.employees).map((employee) => ({
                            value: employee.id,
                            label: employee.name,
                          }))}
                        />
                      </div>
                    ) : null}
                    {status === 'failed' && latest ? <ContinueAssignment run={latest} /> : null}
                  </Card>
                </li>
              );
            })}
          </ol>
        </section>

        <PlanReportView plan={plan} report={report} />
      </div>
      {cancelling ? (
        <Dialog
          open
          role="alertdialog"
          onClose={() => {
            setCancelling(false);
          }}
          title="Cancel this objective?"
          description="Work in progress is stopped, tasks not started yet are cancelled, and nothing else starts. Completed work and every record are kept."
          footer={
            <>
              <Button
                onClick={() => {
                  setCancelling(false);
                }}
              >
                Keep it
              </Button>
              <Button variant="danger" icon={Ban} onClick={cancel}>
                Cancel objective
              </Button>
            </>
          }
        >
          {null}
        </Dialog>
      ) : null}
    </Page>
  );
}

/**
 * R7.7: Continue, offered exactly when the run's own page offers it, or why it is not.
 * Work that is settled (its task done, the plan ended, given to someone else) says nothing.
 */
function ContinueAssignment({ run }: { run: Run }) {
  const found = useRunRecovery(run);
  const { busy, continueRun } = useContinue(run, { follow: false });
  if (!found || found.recovery.settled) return null;
  if (!found.recovery.canContinue) {
    return (
      <p className="mt-2 text-xs text-muted">
        Continuing is not available. {found.recovery.continueUnavailable}
      </p>
    );
  }
  return (
    <Button size="sm" icon={RotateCcw} className="mt-2" onClick={continueRun} disabled={busy}>
      Continue assignment
    </Button>
  );
}

function PlanReportView({
  plan,
  report,
}: {
  plan: CoordinationPlan;
  report: ReturnType<typeof buildPlanReport>;
}) {
  const workspace = useWorkspace((state) => state);
  const name = (id: EmployeeId) => workspace.employees[id]?.name ?? id;
  return (
    <section aria-labelledby="report-heading" className="flex flex-col gap-4">
      <h2 id="report-heading" className="text-base font-semibold">
        Consolidated report
      </h2>
      <p className="text-sm text-muted">
        {report.departments.join(', ')} · {report.employees.map(name).join(', ')} ·{' '}
        {report.counts.completed} completed, {report.counts.incomplete} in progress or waiting,{' '}
        {report.counts.blocked} blocked, {report.counts.failed} need you.
      </p>
      <Card className="p-4">
        <h3 className="text-sm font-semibold">Verified execution facts</h3>
        <p className="text-xs text-muted">From task, run, execution and approval records.</p>
        {report.verified.length === 0 ? (
          <p className="mt-2 text-sm text-muted">Nothing executed yet.</p>
        ) : (
          <ul className="mt-2 flex flex-col gap-1.5 text-sm" aria-label="Verified facts">
            {report.verified.map((fact) => (
              <li key={fact.text} className="break-words">
                {fact.text}{' '}
                {fact.evidence
                  .filter((id) => /^(task|prj|run)_/.test(id))
                  .map((id) => (
                    <EntityRef key={id} id={id} />
                  ))}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card className="p-4">
        <h3 className="text-sm font-semibold">Employee-reported findings</h3>
        <p className="text-xs text-muted">
          Their own words. Not verified unless a fact above backs it. {REPORT_RETENTION}
        </p>
        <Attributions items={report.reported} empty="No reports yet." name={name} />
      </Card>
      <Card className="p-4">
        <h3 className="text-sm font-semibold">AI-generated recommendations</h3>
        <p className="text-xs text-muted">
          Suggestions from the employees&rsquo; reports. None of these has been done.
        </p>
        <Attributions items={report.suggested} empty="No recommendations." name={name} />
      </Card>
      {report.outstanding.length > 0 ? (
        <Card className="p-4">
          <h3 className="text-sm font-semibold">Outstanding, as reported</h3>
          <Attributions items={report.outstanding} empty="" name={name} />
        </Card>
      ) : null}
      <p className="text-xs text-muted">
        Objective {plan.id}
        {plan.launchedAt ? (
          <>
            {' '}
            · launched <RelativeTime iso={plan.launchedAt} />
          </>
        ) : null}
      </p>
    </section>
  );
}

function Attributions({
  items,
  empty,
  name,
}: {
  items: readonly { text: string; employeeId: EmployeeId; runId: string }[];
  empty: string;
  name: (id: EmployeeId) => string;
}) {
  if (items.length === 0) return empty ? <p className="mt-2 text-sm text-muted">{empty}</p> : null;
  return (
    <ul className="mt-2 flex flex-col gap-1.5 text-sm">
      {items.map((item, index) => (
        <li key={`${item.runId}-${String(index)}`} className="break-words">
          {item.text}{' '}
          <span className="text-xs text-muted">
            — {name(item.employeeId)},{' '}
            <Link
              to={`${ROUTES.runs}/${item.runId}`}
              className="rounded-sm text-accent-strong hover:underline"
            >
              source run
            </Link>
          </span>
        </li>
      ))}
    </ul>
  );
}
