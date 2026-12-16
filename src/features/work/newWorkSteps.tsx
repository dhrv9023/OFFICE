import { ArrowDown, ArrowUp, Plus, Sparkles, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { ROUTES } from '@/app/navigation';
import { Avatar } from '@/components/Avatar';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { cn } from '@/components/cn';
import { Input, Select, Textarea } from '@/components/Field';
import type { EmployeeId, ProjectId } from '@/domain/ids';
import { PLAN_LIMITS, PRIORITIES, type Priority, type WorkspaceState } from '@/domain/types';
import { useWorkforceActivity } from '@/features/common/useWorkforceActivity';
import { shownActivity } from '@/features/common/workforceActivity';
import type { EmployeeSummary } from '@/stores/selectors';
import {
  addRow,
  canAddRow,
  dependencyLabels,
  moveRow,
  ownerAccess,
  removeRow,
  type Draft,
  type DraftCheck,
  type DraftProblem,
  type Row,
} from './newWorkModel';
import type { OwnerReadiness } from './useOwnerReadiness';

/* Shared by the five steps of "New work" (R6). Each step is one question. */

export interface StepProps {
  draft: Draft;
  onChange: (patch: Partial<Draft>) => void;
  check: DraftCheck;
  /** The founder tried to continue: show this step's problems. */
  showProblems: boolean;
  workspace: WorkspaceState;
  team: readonly EmployeeSummary[];
}

const problemFor = (check: DraftCheck, field: string, show: boolean) =>
  show ? check.problems.find((problem) => problem.field === field)?.message : undefined;

function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2.5">
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        {hint ? <p className="mt-0.5 text-xs text-muted">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}

/* ───────────────────────── 1. Describe ───────────────────────── */

export function DescribeStep({ draft, onChange, check, showProblems }: StepProps) {
  return (
    <div className="flex flex-col gap-5">
      <Textarea
        label="What do you want done?"
        hint="One outcome, in your own words. You will choose who does what in the next steps."
        placeholder="e.g. Prepare the launch plan for the new pricing page"
        rows={4}
        value={draft.objective}
        maxLength={PLAN_LIMITS.objective}
        error={problemFor(check, 'objective', showProblems)}
        data-autofocus
        onChange={(event) => {
          onChange({ objective: event.target.value });
        }}
      />
      <ul className="flex list-disc flex-col gap-1 pl-5 text-xs text-muted">
        <li>Say what “done” looks like, not how to do it.</li>
        <li>Mention a date or a limit if there is one.</li>
        <li>Nothing is sent to an AI model or assigned to anyone from this screen.</li>
      </ul>
      <Textarea
        label="Anything everyone should know? (optional)"
        hint="Context, constraints or deadlines that apply to every assignment."
        rows={3}
        value={draft.instructions}
        maxLength={PLAN_LIMITS.instructions}
        error={problemFor(check, 'instructions', showProblems)}
        onChange={(event) => {
          onChange({ instructions: event.target.value });
        }}
      />
    </div>
  );
}

/* ───────────────────────── 2. Context ───────────────────────── */

const DOT = {
  accent: 'bg-accent',
  secondary: 'bg-secondary',
  danger: 'bg-danger',
  warning: 'bg-warning',
  neutral: 'bg-subtle',
  info: 'bg-info',
  success: 'bg-success',
} as const;

export function ContextStep({ draft, onChange, check, showProblems, workspace, team }: StepProps) {
  // R7.3: the same status as the office and People (R7.1 rule); readiness is separate.
  const activity = useWorkforceActivity();
  const projects = Object.values(workspace.projects).filter(
    (project) => project.status !== 'archived' && project.status !== 'completed',
  );
  const chosen = new Set(draft.peopleIds);
  const everyone = team.map((member) => member.employee.id);
  const toggle = (ids: readonly EmployeeId[], on: boolean) => {
    const next = new Set(draft.peopleIds);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    onChange({ peopleIds: everyone.filter((id) => next.has(id)) });
  };
  const departments = Object.values(workspace.departments)
    .map((department) => ({
      department,
      ids: team
        .filter((member) => member.employee.departmentId === department.id)
        .map((member) => member.employee.id),
    }))
    .filter((entry) => entry.ids.length > 0);
  const chip =
    'inline-flex min-h-8 items-center rounded-full border px-3 text-xs font-medium transition-colors pointer-coarse:min-h-11';
  const projectError =
    problemFor(check, 'projectId', showProblems) ?? problemFor(check, 'projectName', showProblems);

  return (
    <div className="flex flex-col gap-7">
      <Group
        title="Which project is this for?"
        hint="Each assignment becomes a task in this project when you launch."
      >
        <div role="radiogroup" aria-label="Project" className="flex flex-col gap-3">
          <label className="flex min-h-9 items-center gap-2 text-sm pointer-coarse:min-h-11">
            <input
              type="radio"
              name="new-work-project"
              checked={draft.project.mode === 'existing'}
              onChange={() => {
                onChange({ project: { mode: 'existing', id: '' } });
              }}
            />
            An existing project
          </label>
          {draft.project.mode === 'existing' ? (
            projects.length === 0 ? (
              <p className="text-sm text-muted">
                There is no open project yet. Choose “A new project” below.
              </p>
            ) : (
              <Select
                className="pointer-coarse:h-11"
                label="Project"
                hideLabel
                value={draft.project.id}
                error={projectError}
                onChange={(event) => {
                  onChange({
                    project: { mode: 'existing', id: event.target.value as ProjectId | '' },
                  });
                }}
                options={[
                  { value: '', label: 'Choose a project' },
                  ...projects.map((project) => ({ value: project.id, label: project.name })),
                ]}
              />
            )
          ) : null}
          <label className="flex min-h-9 items-center gap-2 text-sm pointer-coarse:min-h-11">
            <input
              type="radio"
              name="new-work-project"
              checked={draft.project.mode === 'new'}
              onChange={() => {
                onChange({ project: { mode: 'new', name: '' } });
              }}
            />
            A new project
          </label>
          {draft.project.mode === 'new' ? (
            <Input
              className="pointer-coarse:h-11"
              label="Name of the new project"
              hint="It is created only when you launch. Leaving this screen creates nothing."
              value={draft.project.name}
              error={projectError}
              onChange={(event) => {
                onChange({ project: { mode: 'new', name: event.target.value } });
              }}
            />
          ) : null}
        </div>
      </Group>

      <Group
        title="Who could work on it?"
        hint="The people you may give assignments to, and the only people a suggestion may choose from."
      >
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            aria-pressed={chosen.size === everyone.length}
            className={cn(
              chip,
              chosen.size === everyone.length
                ? 'border-accent bg-accent-soft text-content'
                : 'border-line text-muted hover:text-content',
            )}
            onClick={() => {
              toggle(everyone, chosen.size !== everyone.length);
            }}
          >
            Everyone
          </button>
          {departments.map(({ department, ids }) => {
            const all = ids.every((id) => chosen.has(id));
            return (
              <button
                key={department.id}
                type="button"
                aria-pressed={all}
                className={cn(
                  chip,
                  all
                    ? 'border-accent bg-accent-soft text-content'
                    : 'border-line text-muted hover:text-content',
                )}
                onClick={() => {
                  toggle(ids, !all);
                }}
              >
                {department.name}
              </button>
            );
          })}
        </div>
        <ul aria-label="People" className="divide-y divide-line rounded-xl border border-line">
          {team.map(({ employee, department, currentTask }) => {
            const shown = shownActivity(activity.get(employee.id));
            return (
              <li key={employee.id}>
                <label className="flex min-h-14 cursor-pointer items-center gap-3 px-3 py-2 hover:bg-surface-hover">
                  <input
                    type="checkbox"
                    className="size-4 shrink-0"
                    checked={chosen.has(employee.id)}
                    onChange={(event) => {
                      toggle([employee.id], event.target.checked);
                    }}
                  />
                  <span className="relative shrink-0">
                    <Avatar avatarId={employee.avatarId} color={department?.color} size="md" />
                    <span
                      aria-hidden="true"
                      className={cn(
                        'absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-surface',
                        DOT[shown.tone],
                      )}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{employee.name}</span>
                    <span className="block truncate text-xs text-muted">
                      {currentTask ? currentTask.title : employee.role}
                    </span>
                  </span>
                  <span className="max-w-[8rem] shrink-0 truncate text-right text-xs text-muted">
                    {shown.label}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        <p
          className={cn(
            'text-xs',
            showProblems && chosen.size === 0 ? 'text-danger' : 'text-muted',
          )}
          role={showProblems && chosen.size === 0 ? 'alert' : undefined}
        >
          {chosen.size === 0
            ? 'Choose at least one person to consider.'
            : `${String(chosen.size)} of ${String(everyone.length)} chosen`}
        </p>
      </Group>
    </div>
  );
}

/* ───────────────────────── 3. Recommend / build the plan ───────────────────────── */

export interface Suggestion {
  /** Employees whose AI configuration can draft (a provider and a model). */
  readonly coordinators: readonly { id: EmployeeId; label: string }[];
  readonly coordinatorId: EmployeeId | '';
  readonly onCoordinator: (id: EmployeeId) => void;
  readonly state:
    { kind: 'idle' } | { kind: 'asking'; model: string } | { kind: 'failed'; reason: string };
  readonly onSuggest: () => void;
}

export function PlanStep({
  draft,
  onChange,
  check,
  showProblems,
  workspace,
  suggestion,
  focusRowId,
}: StepProps & { suggestion: Suggestion; focusRowId: string | null }) {
  const pool = draft.peopleIds.filter((id) => workspace.employees[id]);
  const setRows = (rows: readonly Row[]) => {
    onChange({ rows });
  };
  const update = (id: string, patch: Partial<Row>) => {
    setRows(draft.rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };
  const general = check.problems.filter(
    (problem) => problem.step === 'plan' && problem.rowId === null,
  );
  const asking = suggestion.state.kind === 'asking';

  return (
    <div className="flex flex-col gap-7">
      <Group
        title="Suggest a team"
        hint="An AI model drafts assignments for you to edit. It only drafts: it cannot launch, approve, or change anyone's access."
      >
        {suggestion.coordinators.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line bg-surface-raised p-3 text-sm text-muted">
            No employee has an AI model configured, so there is nobody to ask for a suggestion.
            Building the plan yourself works without one.{' '}
            <Link
              to={ROUTES.employees}
              className="font-medium text-accent-strong hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
            >
              Set up an employee
            </Link>
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            <Select
              className="pointer-coarse:h-11"
              label="Whose AI model drafts it"
              hint="Their provider and model are used for this one draft. Nothing else of theirs is used."
              value={suggestion.coordinatorId}
              disabled={asking}
              onChange={(event) => {
                suggestion.onCoordinator(event.target.value as EmployeeId);
              }}
              options={suggestion.coordinators.map((item) => ({
                value: item.id,
                label: item.label,
              }))}
            />
            <div className="flex flex-wrap items-center gap-3">
              <Button
                icon={Sparkles}
                loading={asking}
                className="pointer-coarse:min-h-11"
                onClick={suggestion.onSuggest}
              >
                {draft.rows.length > 0 ? 'Suggest again' : 'Suggest a team'}
              </Button>
              {draft.rows.length > 0 && !asking ? (
                <span className="text-xs text-muted">Replaces the plan below.</span>
              ) : null}
            </div>
            <p aria-live="polite" className="text-sm text-muted">
              {suggestion.state.kind === 'asking'
                ? `Asking ${suggestion.state.model} for a draft. This can take a minute; nothing is assigned.`
                : ''}
            </p>
            {suggestion.state.kind === 'failed' ? (
              <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
                No suggestion: {suggestion.state.reason} Nothing was changed. You can try again or
                build the plan yourself.
              </p>
            ) : null}
          </div>
        )}
      </Group>

      <Group
        title={`The plan · ${String(draft.rows.length)} of at most ${String(PLAN_LIMITS.maxAssignments)}`}
        hint="One assignment per person and piece of work. Edit anything, whoever drafted it."
      >
        {draft.draftedBy ? (
          <p className="rounded-lg border border-line bg-surface-raised p-3 text-sm">
            Drafted with {draft.draftedBy.model} (using{' '}
            {workspace.employees[draft.draftedBy.employeeId]?.name ?? 'an employee'}’s
            configuration). It is a proposal, not a guarantee: check and edit it.
            {draft.rationale ? (
              <span className="mt-1 block text-muted">Its reasoning: {draft.rationale}</span>
            ) : null}
          </p>
        ) : null}
        {general.length > 0 && (showProblems || draft.rows.length > 0) ? (
          <ul role="alert" className="flex list-disc flex-col gap-1 pl-5 text-sm text-danger">
            {general.map((problem) => (
              <li key={`${problem.field}:${problem.message}`}>{problem.message}</li>
            ))}
          </ul>
        ) : null}
        {draft.rows.length === 0 ? (
          <p className="text-sm text-muted">
            No assignments yet. Add the first one, or ask for a suggestion above.
          </p>
        ) : (
          <ol className="flex flex-col gap-3">
            {draft.rows.map((row, index) => (
              <li key={row.id}>
                <RowEditor
                  row={row}
                  index={index}
                  rows={draft.rows}
                  pool={pool}
                  workspace={workspace}
                  problems={check.problems.filter((problem) => problem.rowId === row.id)}
                  showProblems={showProblems}
                  autoFocus={focusRowId === row.id}
                  onUpdate={(patch) => {
                    update(row.id, patch);
                  }}
                  onRemove={() => {
                    setRows(removeRow(draft.rows, row.id));
                  }}
                  onMove={(by) => {
                    setRows(moveRow(draft.rows, row.id, by));
                  }}
                />
              </li>
            ))}
          </ol>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            icon={Plus}
            disabled={!canAddRow(draft.rows)}
            className="pointer-coarse:min-h-11"
            onClick={() => {
              setRows(addRow(draft.rows, pool[0] ?? ''));
            }}
          >
            Add an assignment
          </Button>
          {canAddRow(draft.rows) ? null : (
            <span className="text-xs text-muted">
              {PLAN_LIMITS.maxAssignments} is the most one plan holds.
            </span>
          )}
        </div>
      </Group>
    </div>
  );
}

function RowEditor({
  row,
  index,
  rows,
  pool,
  workspace,
  problems,
  showProblems,
  autoFocus,
  onUpdate,
  onRemove,
  onMove,
}: {
  row: Row;
  index: number;
  rows: readonly Row[];
  pool: readonly EmployeeId[];
  workspace: WorkspaceState;
  problems: readonly DraftProblem[];
  showProblems: boolean;
  autoFocus: boolean;
  onUpdate: (patch: Partial<Row>) => void;
  onRemove: () => void;
  onMove: (by: -1 | 1) => void;
}) {
  const error = (suffix: string) =>
    showProblems ? problems.find((problem) => problem.field.endsWith(suffix))?.message : undefined;
  // The owner stays selectable even if they were later removed from "who could work on it".
  const owners = [...new Set([...pool, ...(row.employeeId === '' ? [] : [row.employeeId])])];
  const number = String(index + 1);
  const others = rows.filter((other) => other.id !== row.id);
  const name = row.title.trim() === '' ? `assignment ${number}` : `“${row.title.trim()}”`;
  const icon = 'size-8 pointer-coarse:size-11';
  return (
    <div
      role="group"
      aria-label={`Assignment ${number}`}
      data-row={row.id}
      className="flex flex-col gap-3 rounded-xl border border-line bg-card p-3 sm:p-4"
    >
      <div className="flex items-center gap-1">
        <span className="text-xs font-medium text-muted">Assignment {number}</span>
        <span className="ml-auto flex items-center">
          <Button
            variant="ghost"
            size="sm"
            icon={ArrowUp}
            aria-label={`Move ${name} up`}
            disabled={index === 0}
            className={cn('px-0', icon)}
            onClick={() => {
              onMove(-1);
            }}
          />
          <Button
            variant="ghost"
            size="sm"
            icon={ArrowDown}
            aria-label={`Move ${name} down`}
            disabled={index === rows.length - 1}
            className={cn('px-0', icon)}
            onClick={() => {
              onMove(1);
            }}
          />
          <Button
            variant="ghost"
            size="sm"
            icon={Trash2}
            aria-label={`Remove ${name}`}
            className={cn('px-0', icon)}
            onClick={onRemove}
          />
        </span>
      </div>
      <Select
        className="pointer-coarse:h-11"
        label="Who"
        value={row.employeeId}
        error={error('.employeeId') ?? error('.departmentId')}
        onChange={(event) => {
          onUpdate({ employeeId: event.target.value as EmployeeId | '' });
        }}
        options={[
          ...(row.employeeId === '' ? [{ value: '', label: 'Choose a person' }] : []),
          ...owners.map((id) => ({
            value: id,
            label: `${workspace.employees[id]?.name ?? id} · ${workspace.employees[id]?.role ?? ''}`,
          })),
        ]}
      />
      <Input
        className="pointer-coarse:h-11"
        label="What they should do"
        value={row.title}
        maxLength={PLAN_LIMITS.assignmentTitle}
        error={error('.title')}
        {...(autoFocus ? { 'data-focus-row': '' } : {})}
        onChange={(event) => {
          onUpdate({ title: event.target.value });
        }}
      />
      <Textarea
        label="Instructions (optional)"
        rows={2}
        value={row.instructions}
        maxLength={PLAN_LIMITS.assignmentInstructions}
        error={error('.instructions')}
        onChange={(event) => {
          onUpdate({ instructions: event.target.value });
        }}
      />
      {others.length > 0 ? (
        <fieldset className="text-sm">
          <legend className="text-sm font-medium">Starts after (optional)</legend>
          <div className="mt-1.5 flex flex-col gap-1">
            {others.map((other) => {
              const position = String(rows.indexOf(other) + 1);
              const owner =
                other.employeeId === '' ? undefined : workspace.employees[other.employeeId]?.name;
              return (
                <label
                  key={other.id}
                  className="flex min-h-8 items-center gap-2 pointer-coarse:min-h-11"
                >
                  <input
                    type="checkbox"
                    className="size-4 shrink-0"
                    checked={row.dependsOn.includes(other.id)}
                    onChange={(event) => {
                      onUpdate({
                        dependsOn: event.target.checked
                          ? [...row.dependsOn, other.id]
                          : row.dependsOn.filter((id) => id !== other.id),
                      });
                    }}
                  />
                  <span className="min-w-0">
                    {position}. {other.title.trim() === '' ? 'Untitled assignment' : other.title}
                    {owner ? <span className="text-muted"> · {owner}</span> : null}
                  </span>
                </label>
              );
            })}
          </div>
          {error('.dependsOn') ? (
            <p role="alert" className="mt-1 text-xs text-danger">
              {error('.dependsOn')}
            </p>
          ) : null}
        </fieldset>
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        <Select
          className="pointer-coarse:h-11"
          label="Priority"
          value={row.priority}
          error={error('.priority')}
          onChange={(event) => {
            onUpdate({ priority: event.target.value as Priority });
          }}
          options={PRIORITIES.map((value) => ({
            value,
            label: value.charAt(0).toUpperCase() + value.slice(1),
          }))}
        />
        <Input
          className="pointer-coarse:h-11"
          label="Due (optional)"
          type="date"
          value={row.deadline ?? ''}
          error={error('.deadline')}
          onChange={(event) => {
            onUpdate({ deadline: event.target.value || null });
          }}
        />
      </div>
    </div>
  );
}

/* ───────────────────────── 4. Review ───────────────────────── */

export function ReviewStep({
  draft,
  check,
  workspace,
  readiness,
  onEdit,
}: StepProps & {
  readiness: OwnerReadiness;
  onEdit: (rowId: string) => void;
}) {
  const general = check.warnings.filter((warning) => warning.assignmentId === null);
  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-muted">
        Check each assignment. Launching creates the tasks and nothing else: it grants no
        permission, and every change an employee proposes is still checked, and waits for you where
        approval is required.
      </p>
      {draft.draftedBy ? (
        <p className="rounded-lg border border-line bg-surface-raised p-3 text-sm">
          Suggested with {draft.draftedBy.model}, then yours to edit. A suggestion is not a
          guarantee that the work will succeed.
          {draft.rationale ? (
            <span className="mt-1 block text-muted">Its reasoning: {draft.rationale}</span>
          ) : null}
        </p>
      ) : null}
      {general.length > 0 ? (
        <ul aria-label="Warnings about the whole plan" className="flex flex-col gap-1.5">
          {general.map((warning) => (
            <li
              key={`${warning.kind}:${warning.message}`}
              className="rounded-lg bg-warning/10 px-3 py-2 text-sm"
            >
              {warning.message}
            </li>
          ))}
        </ul>
      ) : null}
      <ol className="flex flex-col gap-3">
        {draft.rows.map((row, index) => {
          const employee = row.employeeId === '' ? undefined : workspace.employees[row.employeeId];
          const department = employee ? workspace.departments[employee.departmentId] : undefined;
          const ready = employee ? readiness.get(employee.id) : undefined;
          const access = employee ? ownerAccess(employee.id, workspace) : null;
          const after = dependencyLabels(row, draft.rows, workspace);
          const warnings = check.warnings.filter(
            (warning) => warning.assignmentId === row.id && warning.kind !== 'not_ready',
          );
          const blockers = ready?.items.filter((item) => item.level === 'blocker') ?? [];
          const notes = ready?.items.filter((item) => item.level === 'note') ?? [];
          return (
            <li key={row.id}>
              <article
                aria-label={`Assignment ${String(index + 1)}: ${row.title}`}
                data-review-row={row.id}
                className="flex flex-col gap-3 rounded-xl border border-line bg-card p-3 sm:p-4"
              >
                <header className="flex items-start gap-3">
                  {employee ? (
                    <Avatar avatarId={employee.avatarId} color={department?.color} size="md" />
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-semibold break-words">{row.title}</h3>
                    <p className="text-xs text-muted">
                      {employee ? `${employee.name} · ${employee.role}` : 'No owner'} ·{' '}
                      {row.priority} priority{row.deadline ? ` · due ${row.deadline}` : ''}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    aria-label={`Edit assignment ${String(index + 1)}`}
                    className="pointer-coarse:min-h-11"
                    onClick={() => {
                      onEdit(row.id);
                    }}
                  >
                    Edit
                  </Button>
                </header>
                {row.instructions.trim() ? (
                  <p className="text-sm whitespace-pre-wrap break-words">{row.instructions}</p>
                ) : null}
                <dl className="flex flex-col gap-2 text-sm">
                  <Fact label="Starts">
                    {after.length === 0
                      ? 'As soon as you launch.'
                      : `After ${after.join(' and ')} ${after.length === 1 ? 'is' : 'are'} completed.`}
                  </Fact>
                  <Fact label="Readiness">
                    {ready ? (
                      <span data-readiness={ready.verdict}>
                        <Badge
                          tone={
                            ready.verdict === 'not_ready'
                              ? 'danger'
                              : ready.verdict === 'ready'
                                ? 'success'
                                : 'warning'
                          }
                        >
                          {ready.headline}
                        </Badge>
                        {blockers.length > 0 ? (
                          <span className="mt-1 block">
                            {blockers.map((item) => item.text).join(' ')} The task is created, but
                            no AI run starts until this is fixed in their profile.
                          </span>
                        ) : null}
                        {notes.length > 0 ? (
                          <span className="mt-1 block text-muted">
                            {notes.map((item) => item.text).join(' ')}
                          </span>
                        ) : null}
                      </span>
                    ) : (
                      'Unknown.'
                    )}
                  </Fact>
                  {access ? (
                    <>
                      <Fact label="May">
                        {access.can.length > 0 ? access.can.join(', ') : 'nothing yet'}.
                        {access.cannot.length > 0 ? (
                          <span className="mt-1 block text-warning">
                            May not: {access.cannot.join(', ')}. Launching does not change this;
                            their access is set in their profile.
                          </span>
                        ) : null}
                      </Fact>
                      <Fact label="Waits for you">
                        <span className="flex flex-col gap-0.5">
                          {access.needsApproval.map((text) => (
                            <span key={text}>{text}</span>
                          ))}
                        </span>
                      </Fact>
                    </>
                  ) : null}
                </dl>
                {warnings.length > 0 ? (
                  <ul aria-label="Warnings" className="flex flex-col gap-1.5">
                    {warnings.map((warning) => (
                      <li
                        key={`${warning.kind}:${warning.message}`}
                        className="rounded-lg bg-warning/10 px-3 py-2 text-sm"
                      >
                        {warning.message}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </article>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
      <dt className="text-xs font-medium text-muted">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

/* ───────────────────────── 5. Launch ───────────────────────── */

export function LaunchStep({
  draft,
  check,
  workspace,
  readiness,
  failure,
}: StepProps & {
  readiness: OwnerReadiness;
  failure: { message: string; projectCreated: string | null; planSaved: boolean } | null;
}) {
  const owners = [
    ...new Set(draft.rows.map((row) => row.employeeId).filter((id): id is EmployeeId => id !== '')),
  ];
  const dependent = draft.rows.filter((row) => row.dependsOn.length > 0).length;
  const notReady = owners.filter((id) => readiness.get(id)?.verdict === 'not_ready');
  const projectName =
    draft.createdProjectId && workspace.projects[draft.createdProjectId]
      ? workspace.projects[draft.createdProjectId]?.name
      : draft.project.mode === 'existing'
        ? draft.project.id === ''
          ? undefined
          : workspace.projects[draft.project.id]?.name
        : draft.project.name.trim();
  const isNew = draft.project.mode === 'new' && !draft.createdProjectId;
  return (
    <div className="flex flex-col gap-5">
      <dl
        aria-label="What will be launched"
        className="flex flex-col gap-3 rounded-xl border border-line bg-card p-4 text-sm"
      >
        <Fact label="Objective">
          <span className="whitespace-pre-wrap break-words">{draft.objective.trim()}</span>
        </Fact>
        <Fact label="Project">
          {projectName}
          {isNew ? <span className="text-muted"> · new, created when you launch</span> : null}
        </Fact>
        <Fact label="People">
          {owners.map((id) => workspace.employees[id]?.name ?? id).join(', ')}
        </Fact>
        <Fact label="Assignments">
          {draft.rows.length} {draft.rows.length === 1 ? 'task' : 'tasks'} will be created, one per
          assignment.
        </Fact>
        <Fact label="Order">
          {dependent === 0
            ? 'All can start at once.'
            : `${String(dependent)} ${dependent === 1 ? 'starts' : 'start'} after earlier work is completed; the rest can start at once.`}
        </Fact>
        <Fact label="Readiness">
          {notReady.length === 0 ? (
            'Everyone involved is set up to run.'
          ) : (
            <span className="text-warning">
              {notReady.map((id) => workspace.employees[id]?.name ?? id).join(', ')}{' '}
              {notReady.length === 1 ? 'is' : 'are'} not set up for AI work: their{' '}
              {notReady.length === 1 ? 'task is' : 'tasks are'} created, but no run starts until
              that is fixed.
            </span>
          )}
        </Fact>
        <Fact label="Approvals">
          Launching approves nothing. Each task an employee proposes, and each task they want to
          close, waits for your decision in Needs you.
        </Fact>
        {check.warnings.filter((warning) => warning.kind !== 'not_ready').length > 0 ? (
          <Fact label="Warnings">
            <span className="flex flex-col gap-1 text-warning">
              {check.warnings
                .filter((warning) => warning.kind !== 'not_ready')
                .map((warning) => (
                  <span key={`${warning.kind}:${warning.assignmentId ?? ''}:${warning.message}`}>
                    {warning.message}
                  </span>
                ))}
            </span>
          </Fact>
        ) : null}
      </dl>
      {failure ? (
        <div role="alert" className="rounded-xl border border-danger/40 bg-danger/10 p-4 text-sm">
          <p className="font-semibold">Not launched</p>
          <p className="mt-1">{failure.message}</p>
          <p className="mt-2 text-muted">
            No task was created and nobody received work.
            {failure.projectCreated
              ? ` The project “${failure.projectCreated}” was created; it is kept and will not be created again.`
              : ''}
            {failure.planSaved ? ' The plan is saved as a draft objective.' : ''} You can go back,
            change the plan and launch again.
          </p>
        </div>
      ) : null}
      <p className="text-xs text-muted">
        Nothing starts until you press Launch. You can still go back and change anything.
      </p>
    </div>
  );
}
