import type { PlanAssignmentInput, PlanDraftInput } from '@/commands';
import type { DomainResult } from '@/domain/errors';
import type { EmployeeId, PlanId, ProjectId } from '@/domain/ids';
import { AGENT_APPROVAL_FLOOR, hasPermission } from '@/domain/rules/access';
import {
  planWarnings,
  validatePlan,
  type PlanProblem,
  type PlanWarning,
} from '@/domain/rules/coordination';
import { validateProjectName } from '@/domain/rules/validation';
import {
  PLAN_LIMITS,
  type CoordinationPlan,
  type Priority,
  type Project,
  type WorkspaceState,
} from '@/domain/types';

/*
 * R6 "New work": the draft the founder builds in five steps, and everything
 * derived from it. Nothing here stores or creates anything. Validation is the
 * domain's (`validatePlan`, `planWarnings`, `validateProjectName`); this module
 * only says which step a problem belongs to and words permissions for review.
 * The draft lives in the page until the founder presses Launch (or saves it as a
 * draft objective); abandoning it leaves no project, task or assignment behind.
 */

export const STEPS = ['describe', 'context', 'plan', 'review', 'launch'] as const;
export type Step = (typeof STEPS)[number];

export const STEP_LABEL: Record<Step, string> = {
  describe: 'Describe',
  context: 'Context',
  plan: 'Recommend',
  review: 'Review',
  launch: 'Launch',
};

export interface Row {
  readonly id: string;
  readonly title: string;
  readonly instructions: string;
  readonly employeeId: EmployeeId | '';
  readonly priority: Priority;
  readonly deadline: string | null;
  readonly dependsOn: readonly string[];
}

export type DraftProject =
  | { readonly mode: 'existing'; readonly id: ProjectId | '' }
  | { readonly mode: 'new'; readonly name: string };

export interface Draft {
  readonly objective: string;
  readonly instructions: string;
  readonly project: DraftProject;
  /** Who may be given work (and who the coordinator may choose from). */
  readonly peopleIds: readonly EmployeeId[];
  readonly rows: readonly Row[];
  /** The saved draft objective, once one exists (coordinator draft, or "Save as draft"). */
  readonly planId: PlanId | null;
  /** A project created by a launch attempt that then failed: reused on retry, never created twice. */
  readonly createdProjectId: ProjectId | null;
  /** The coordinator's own explanation of its proposal, shown as theirs. */
  readonly rationale: string;
  /** Who drafted the current rows: the founder, or the coordinator (then edited freely). */
  readonly draftedBy: { readonly employeeId: EmployeeId; readonly model: string } | null;
}

export const emptyDraft = (peopleIds: readonly EmployeeId[]): Draft => ({
  objective: '',
  instructions: '',
  project: { mode: 'existing', id: '' },
  peopleIds,
  rows: [],
  planId: null,
  createdProjectId: null,
  rationale: '',
  draftedBy: null,
});

/** Whether the founder has entered anything that would be lost by leaving. */
export const hasContent = (draft: Draft): boolean =>
  draft.objective.trim() !== '' ||
  draft.instructions.trim() !== '' ||
  draft.rows.length > 0 ||
  (draft.project.mode === 'new' && draft.project.name.trim() !== '');

/* ───────────────────────── Rows ───────────────────────── */

export function nextRowId(rows: readonly Row[]): string {
  for (let index = 1; ; index++) {
    const id = `a${String(index)}`;
    if (!rows.some((row) => row.id === id)) return id;
  }
}

export const canAddRow = (rows: readonly Row[]) => rows.length < PLAN_LIMITS.maxAssignments;

export function addRow(rows: readonly Row[], employeeId: EmployeeId | ''): Row[] {
  if (!canAddRow(rows)) return [...rows];
  return [
    ...rows,
    {
      id: nextRowId(rows),
      title: '',
      instructions: '',
      employeeId,
      priority: 'medium',
      deadline: null,
      dependsOn: [],
    },
  ];
}

/** Removes an assignment, and it from everyone's "starts after". */
export const removeRow = (rows: readonly Row[], id: string): Row[] =>
  rows
    .filter((row) => row.id !== id)
    .map((row) => ({ ...row, dependsOn: row.dependsOn.filter((other) => other !== id) }));

export function moveRow(rows: readonly Row[], id: string, by: -1 | 1): Row[] {
  const from = rows.findIndex((row) => row.id === id);
  const to = from + by;
  const moved = rows[from];
  const swapped = rows[to];
  if (!moved || !swapped) return [...rows];
  const next = [...rows];
  next[from] = swapped;
  next[to] = moved;
  return next;
}

export const rowsOfPlan = (plan: CoordinationPlan): Row[] =>
  plan.assignments.map((item) => ({
    id: item.id,
    title: item.title,
    instructions: item.instructions,
    employeeId: item.employeeId,
    priority: item.priority,
    deadline: item.deadline,
    dependsOn: item.dependsOn,
  }));

/* ───────────────────────── Validation (the domain's) ───────────────────────── */

/** Stands in for a project that will only be created at launch. Never stored. */
const PREVIEW_PROJECT = 'prj_new_work_preview' as ProjectId;

export interface DraftProblem extends PlanProblem {
  readonly step: Step;
  /** The assignment the problem is about, if it is about one. */
  readonly rowId: string | null;
}

export interface DraftCheck {
  readonly problems: readonly DraftProblem[];
  readonly warnings: readonly PlanWarning[];
}

const assignmentIndex = (field: string): number | null => {
  const match = /^assignments\[(\d+)\]/.exec(field);
  return match ? Number(match[1]) : null;
};

const stepOf = (field: string): Step =>
  field === 'objective' || field === 'instructions'
    ? 'describe'
    : field.startsWith('project') || field === 'people'
      ? 'context'
      : 'plan';

/**
 * The plan as the domain will see it at launch, checked by the domain's own
 * rules. A project that does not exist yet is represented by a stand-in in a
 * copy of the state, so the rest of the plan can be validated before anything is
 * created.
 */
export function checkDraft(draft: Draft, state: WorkspaceState): DraftCheck {
  const problems: DraftProblem[] = [];
  const add = (field: string, message: string, rowId: string | null = null) => {
    problems.push({ field, message, step: stepOf(field), rowId });
  };

  let projectId: ProjectId | null = null;
  let view = state;
  if (draft.createdProjectId && state.projects[draft.createdProjectId]) {
    projectId = draft.createdProjectId;
  } else if (draft.project.mode === 'existing') {
    projectId = draft.project.id === '' ? null : draft.project.id;
  } else {
    const name: DomainResult<string> = validateProjectName(draft.project.name);
    if (!name.ok) add('projectName', name.error.message);
    else {
      projectId = PREVIEW_PROJECT;
      const preview = { id: PREVIEW_PROJECT, name: name.value, status: 'planning' } as Project;
      view = { ...state, projects: { ...state.projects, [PREVIEW_PROJECT]: preview } };
    }
  }
  if (draft.peopleIds.length === 0) add('people', 'Choose at least one person to consider.');

  const plan = {
    id: draft.planId ?? 'cpl_new_work_preview',
    objective: draft.objective,
    instructions: draft.instructions,
    projectId,
    assignments: draft.rows.map((row) => ({
      ...row,
      employeeId: row.employeeId as EmployeeId,
      departmentId: state.employees[row.employeeId as EmployeeId]?.departmentId ?? 'dept_unknown',
      taskId: null,
    })),
  };
  const skipProject = problems.some((problem) => problem.field === 'projectName');
  for (const problem of validatePlan(plan, view, { forLaunch: true })) {
    if (skipProject && problem.field === 'projectId') continue;
    const index = assignmentIndex(problem.field);
    const row = index === null ? null : draft.rows[index];
    const message =
      row?.employeeId === '' && problem.field.endsWith('.employeeId')
        ? 'Choose who does this.'
        : problem.message;
    add(problem.field, message, row?.id ?? null);
  }
  return { problems, warnings: planWarnings(plan, view) };
}

/** The first step that still has a problem, or null when the draft can launch. */
export const firstBlockedStep = (check: DraftCheck): Step | null =>
  STEPS.find((step) => check.problems.some((problem) => problem.step === step)) ?? null;

/** How far the founder may go: every earlier step must be free of problems. */
export function canEnter(step: Step, check: DraftCheck): boolean {
  const blocked = firstBlockedStep(check);
  return blocked === null || STEPS.indexOf(step) <= STEPS.indexOf(blocked);
}

/* ───────────────────────── Review facts ───────────────────────── */

export interface OwnerAccess {
  /** What their access lets them do that matters for assigned work. */
  readonly can: readonly string[];
  readonly cannot: readonly string[];
  /** What waits for the founder each time, whatever their access says. */
  readonly needsApproval: readonly string[];
}

const WORK_PERMISSIONS = [
  ['project.read', 'see projects'],
  ['task.read', 'see tasks'],
  ['task.create', 'propose new tasks'],
  ['task.change_status', 'move their tasks forward'],
  ['message.send', 'report back to you in a message'],
] as const;

/**
 * What an owner may do with their assignment, from their access profile and the
 * fixed approval policy. Launching grants nothing: this only describes.
 */
export function ownerAccess(
  employeeId: EmployeeId,
  state: Pick<WorkspaceState, 'accessProfiles'>,
): OwnerAccess {
  const profile = state.accessProfiles[employeeId];
  const can: string[] = [];
  const cannot: string[] = [];
  for (const [permission, label] of WORK_PERMISSIONS) {
    (hasPermission(profile, permission) ? can : cannot).push(label);
  }
  const needsApproval = [
    AGENT_APPROVAL_FLOOR.createTask,
    AGENT_APPROVAL_FLOOR.closeTask,
    ...(profile?.grants ?? [])
      .filter((grant) => grant.requiresApproval)
      .map((grant) => `"${grant.permission}" is set to ask you first.`),
  ];
  return { can, cannot, needsApproval };
}

/** "Starts after" in words: the earlier assignments' titles and owners, never bare IDs. */
export function dependencyLabels(
  row: Row,
  rows: readonly Row[],
  state: Pick<WorkspaceState, 'employees'>,
): string[] {
  return row.dependsOn.map((id) => {
    const other = rows.find((item) => item.id === id);
    if (!other) return `an assignment that is no longer in the plan (${id})`;
    const owner = other.employeeId === '' ? undefined : state.employees[other.employeeId]?.name;
    const title = other.title.trim() === '' ? 'an untitled assignment' : `“${other.title.trim()}”`;
    return owner ? `${title} (${owner})` : title;
  });
}

/* ───────────────────────── Launch ───────────────────────── */

/** The existing commands the launch uses, passed in so the sequence can be tested. */
export interface LaunchCommands {
  createProject(name: string): { ok: true; id: ProjectId } | { ok: false; message: string };
  createPlan(input: PlanDraftInput): { ok: true; id: PlanId } | { ok: false; message: string };
  updatePlan(
    planId: PlanId,
    patch: Omit<PlanDraftInput, 'author'>,
  ): { ok: true } | { ok: false; message: string };
  launchPlan(planId: PlanId): { ok: true; plan: CoordinationPlan } | { ok: false; message: string };
}

export type LaunchOutcome =
  | { readonly ok: true; readonly plan: CoordinationPlan; readonly draft: Draft }
  | {
      readonly ok: false;
      readonly stage: 'project' | 'plan' | 'launch';
      readonly message: string;
      /** The draft with whatever was created so far recorded, so a retry reuses it. */
      readonly draft: Draft;
    };

const toInput = (draft: Draft, projectId: ProjectId | null): Omit<PlanDraftInput, 'author'> => ({
  objective: draft.objective,
  instructions: draft.instructions,
  projectId,
  assignments: draft.rows.map((row): PlanAssignmentInput => ({
    id: row.id,
    title: row.title,
    instructions: row.instructions,
    employeeId: row.employeeId as EmployeeId,
    priority: row.priority,
    deadline: row.deadline,
    dependsOn: row.dependsOn,
  })),
});

/**
 * Launches the draft with the existing commands, in order: the project (only if
 * it is new and not already created by an earlier attempt), the plan (created
 * once, updated on a retry), then `launchPlan`, which creates every task in one
 * state change and refuses a second launch. Whatever a failed attempt created is
 * recorded in the returned draft, so trying again never creates it twice.
 */
export function launchDraft(draft: Draft, commands: LaunchCommands): LaunchOutcome {
  let current = draft;
  let projectId: ProjectId | null =
    current.createdProjectId ??
    (current.project.mode === 'existing' && current.project.id !== '' ? current.project.id : null);
  if (projectId === null) {
    if (current.project.mode !== 'new') {
      return { ok: false, stage: 'project', message: 'Choose a project first.', draft: current };
    }
    const created = commands.createProject(current.project.name);
    if (!created.ok) {
      return { ok: false, stage: 'project', message: created.message, draft: current };
    }
    projectId = created.id;
    current = { ...current, createdProjectId: created.id };
  }
  const input = toInput(current, projectId);
  if (current.planId === null) {
    const created = commands.createPlan(input);
    if (!created.ok) return { ok: false, stage: 'plan', message: created.message, draft: current };
    current = { ...current, planId: created.id };
  } else {
    const updated = commands.updatePlan(current.planId, input);
    if (!updated.ok) return { ok: false, stage: 'plan', message: updated.message, draft: current };
  }
  const planId = current.planId;
  if (planId === null) {
    return { ok: false, stage: 'plan', message: 'The plan was not saved.', draft: current };
  }
  const launched = commands.launchPlan(planId);
  if (!launched.ok) {
    return { ok: false, stage: 'launch', message: launched.message, draft: current };
  }
  return { ok: true, plan: launched.plan, draft: current };
}

/** Saves the draft as a draft objective (the existing createPlan/updatePlan). Creates no project. */
export function draftInput(draft: Draft): Omit<PlanDraftInput, 'author'> {
  const projectId =
    draft.createdProjectId ??
    (draft.project.mode === 'existing' && draft.project.id !== '' ? draft.project.id : null);
  return toInput(draft, projectId);
}
