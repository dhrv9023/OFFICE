import type { EmployeeId, TaskId } from '../ids';
import type { AgentConfig } from '../types/agentConfig';
import { PLAN_LIMITS, type CoordinationPlan, type PlanAssignment } from '../types/coordination';
import { PRIORITIES } from '../types/priority';
import { isTerminalRunStatus, type Run } from '../types/run';
import { isTerminalStatus } from '../types/task';
import type { WorkspaceState } from '../types/workspace';
import { awaitsDecision, waitsOnExpired } from './runs';
import { validateDeadline } from './validation';

/*
 * Coordinated work (Phase 2.7): the rules for a plan, derived assignment
 * progress, and employee workload. Pure functions of the workspace and the run
 * store; nothing here mutates or guesses.
 */

/* ───────────────────────── Validating a plan ───────────────────────── */

/** A problem that stops a plan from being saved or launched, tied to where it is. */
export interface PlanProblem {
  readonly field: string;
  readonly message: string;
}

const CLOSED_PROJECT = new Set(['completed', 'archived']);

/** The longest chain of dependencies ending at each assignment (1 = none), or null on a cycle. */
export function dependencyLevels(
  assignments: readonly Pick<PlanAssignment, 'id' | 'dependsOn'>[],
): ReadonlyMap<string, number> | null {
  const byId = new Map(assignments.map((item) => [item.id, item]));
  const levels = new Map<string, number>();
  const visiting = new Set<string>();
  const level = (id: string): number | null => {
    const known = levels.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return null;
    visiting.add(id);
    let deepest = 0;
    for (const dependency of byId.get(id)?.dependsOn ?? []) {
      if (!byId.has(dependency)) continue;
      const below = level(dependency);
      if (below === null) return null;
      deepest = Math.max(deepest, below);
    }
    visiting.delete(id);
    levels.set(id, deepest + 1);
    return deepest + 1;
  };
  for (const item of assignments) if (level(item.id) === null) return null;
  return levels;
}

/** A cycle among the assignments, as a path of IDs, or null. */
export function findAssignmentCycle(
  assignments: readonly Pick<PlanAssignment, 'id' | 'dependsOn'>[],
): string[] | null {
  const byId = new Map(assignments.map((item) => [item.id, item]));
  const state = new Map<string, 'visiting' | 'done'>();
  const walk = (id: string, path: string[]): string[] | null => {
    if (state.get(id) === 'visiting') return [...path.slice(path.indexOf(id)), id];
    if (state.get(id) === 'done') return null;
    state.set(id, 'visiting');
    for (const next of byId.get(id)?.dependsOn ?? []) {
      if (!byId.has(next)) continue;
      const cycle = walk(next, [...path, id]);
      if (cycle) return cycle;
    }
    state.set(id, 'done');
    return null;
  };
  for (const item of assignments) {
    const cycle = walk(item.id, []);
    if (cycle) return cycle;
  }
  return null;
}

/**
 * Everything that makes a plan invalid: bounds, unknown or inactive employees,
 * a department that does not match the owner, a closed or missing project,
 * dependencies on unknown assignments, cycles, chains deeper than the limit.
 * Every ID is checked against the workspace; none is trusted.
 */
export function validatePlan(
  plan: Pick<CoordinationPlan, 'objective' | 'instructions' | 'projectId' | 'assignments'>,
  state: Pick<WorkspaceState, 'employees' | 'projects' | 'departments'>,
  options: { readonly forLaunch?: boolean } = {},
): PlanProblem[] {
  const L = PLAN_LIMITS;
  const problems: PlanProblem[] = [];
  const add = (field: string, message: string) => problems.push({ field, message });
  if (plan.objective.trim() === '' || plan.objective.length > L.objective) {
    add('objective', `An objective of 1–${String(L.objective)} characters is required.`);
  }
  if (plan.instructions.length > L.instructions) {
    add('instructions', `Instructions must be at most ${String(L.instructions)} characters.`);
  }
  if (plan.projectId !== null) {
    const project = state.projects[plan.projectId];
    if (!project) add('projectId', 'That project does not exist.');
    else if (CLOSED_PROJECT.has(project.status)) {
      add('projectId', `"${project.name}" is ${project.status}; choose an open project.`);
    }
  } else if (options.forLaunch) {
    add('projectId', 'Choose the project the work belongs to before launching.');
  }
  if (plan.assignments.length === 0 && options.forLaunch) {
    add('assignments', 'Add at least one assignment.');
  }
  if (plan.assignments.length > L.maxAssignments) {
    add('assignments', `A plan holds at most ${String(L.maxAssignments)} assignments.`);
  }
  const ids = new Set<string>();
  plan.assignments.forEach((assignment, index) => {
    const at = `assignments[${String(index)}]`;
    if (!/^[A-Za-z0-9_-]{1,12}$/.test(assignment.id) || ids.has(assignment.id)) {
      add(`${at}.id`, 'Each assignment needs a short, unique ID.');
    }
    ids.add(assignment.id);
    if (assignment.title.trim() === '' || assignment.title.length > L.assignmentTitle) {
      add(`${at}.title`, `A title of 1–${String(L.assignmentTitle)} characters is required.`);
    }
    if (assignment.instructions.length > L.assignmentInstructions) {
      add(
        `${at}.instructions`,
        `Instructions must be at most ${String(L.assignmentInstructions)} characters.`,
      );
    }
    const employee = state.employees[assignment.employeeId];
    if (!employee) add(`${at}.employeeId`, `There is no employee "${assignment.employeeId}".`);
    else if (employee.departmentId !== assignment.departmentId) {
      add(`${at}.departmentId`, `${employee.name} is not in that department.`);
    }
    if (!(PRIORITIES as readonly string[]).includes(assignment.priority)) {
      add(`${at}.priority`, 'Choose a priority.');
    }
    if (assignment.deadline !== null && !validateDeadline(assignment.deadline).ok) {
      add(`${at}.deadline`, 'A deadline must be a date like 2026-12-31.');
    }
    for (const dependency of assignment.dependsOn) {
      if (dependency === assignment.id)
        add(`${at}.dependsOn`, 'An assignment cannot depend on itself.');
      else if (!plan.assignments.some((other) => other.id === dependency)) {
        add(`${at}.dependsOn`, `There is no assignment "${dependency}" in this plan.`);
      }
    }
  });
  const cycle = findAssignmentCycle(plan.assignments);
  if (cycle) {
    add('assignments', `These assignments depend on each other in a circle: ${cycle.join(' → ')}.`);
  } else {
    const levels = dependencyLevels(plan.assignments);
    const deepest = Math.max(0, ...(levels ? [...levels.values()] : [0]));
    if (deepest > L.maxDependencyLevels) {
      add(
        'assignments',
        `Dependency chains are limited to ${String(L.maxDependencyLevels)} levels; this plan has ${String(deepest)}.`,
      );
    }
  }
  return problems;
}

/* ───────────────────────── Advisory conflicts ───────────────────────── */

export interface PlanWarning {
  readonly kind:
    | 'capacity'
    | 'duplicate_assignment'
    | 'existing_task'
    | 'deadline_order'
    | 'not_ready'
    | 'cancelled_dependency';
  readonly assignmentId: string | null;
  readonly message: string;
}

const normalize = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Explainable warnings the founder sees before launching. They never block on
 * their own and never claim to understand meaning: they compare owners,
 * titles, dates, capacity settings and access, nothing more.
 */
export function planWarnings(
  plan: Pick<CoordinationPlan, 'id' | 'projectId' | 'assignments'>,
  state: Pick<WorkspaceState, 'employees' | 'tasks' | 'accessProfiles' | 'agentConfigs' | 'plans'>,
): PlanWarning[] {
  const warnings: PlanWarning[] = [];
  const seen = new Map<string, string>();
  for (const assignment of plan.assignments) {
    const name = state.employees[assignment.employeeId]?.name ?? assignment.employeeId;
    const twin = seen.get(normalize(assignment.title));
    if (twin && twin !== assignment.id) {
      warnings.push({
        kind: 'duplicate_assignment',
        assignmentId: assignment.id,
        message: `"${assignment.title}" appears twice in this plan (also ${twin}).`,
      });
    }
    seen.set(normalize(assignment.title), assignment.id);
    if (plan.projectId) {
      const existing = Object.values(state.tasks).find(
        (task) =>
          task.projectId === plan.projectId &&
          !isTerminalStatus(task.status) &&
          normalize(task.title) === normalize(assignment.title) &&
          task.id !== assignment.taskId,
      );
      if (existing) {
        warnings.push({
          kind: 'existing_task',
          assignmentId: assignment.id,
          message: `The project already has an open task "${existing.title}" (${existing.id}).`,
        });
      }
    }
    const profile = state.accessProfiles[assignment.employeeId];
    const config = state.agentConfigs[assignment.employeeId];
    if (profile?.status !== 'active' || !config?.provider || config.model === '') {
      warnings.push({
        kind: 'not_ready',
        assignmentId: assignment.id,
        message:
          profile?.status !== 'active'
            ? `${name}'s AI access is ${profile?.status ?? 'not set up'}; the assignment will not start until it is active.`
            : `${name} has no AI model configured; the assignment will not start until one is.`,
      });
    }
    for (const dependency of assignment.dependsOn) {
      const before = plan.assignments.find((item) => item.id === dependency);
      if (before?.deadline && assignment.deadline && assignment.deadline < before.deadline) {
        warnings.push({
          kind: 'deadline_order',
          assignmentId: assignment.id,
          message: `Due ${assignment.deadline}, before ${before.id} which it depends on (due ${before.deadline}).`,
        });
      }
      const task = before?.taskId ? state.tasks[before.taskId] : undefined;
      if (task?.status === 'cancelled') {
        warnings.push({
          kind: 'cancelled_dependency',
          assignmentId: assignment.id,
          message: `It depends on ${before?.id ?? dependency}, whose task was cancelled.`,
        });
      }
    }
  }
  // Capacity: open assignments already held, plus this plan's, against the setting.
  const owners = new Set(plan.assignments.map((item) => item.employeeId));
  for (const employeeId of owners) {
    const config = state.agentConfigs[employeeId];
    const limit = config?.maxOpenAssignments ?? 3;
    const already = openAssignmentsOf(employeeId, state).filter(
      (entry) => entry.plan.id !== plan.id,
    ).length;
    const adding = plan.assignments.filter((item) => item.employeeId === employeeId).length;
    if (already + adding > limit) {
      warnings.push({
        kind: 'capacity',
        assignmentId: null,
        message: `${state.employees[employeeId]?.name ?? employeeId} would hold ${String(already + adding)} open assignments (their limit is ${String(limit)}).`,
      });
    }
  }
  return warnings;
}

/* ───────────────────────── Assignment progress ───────────────────────── */

export type AssignmentStatus =
  | 'draft'
  | 'waiting_on_dependencies'
  | 'ready'
  | 'running'
  | 'waiting_for_approval'
  | 'completed'
  | 'failed'
  | 'blocked'
  | 'cancelled';

/** Runs started for an assignment (continuations keep the link), oldest first. */
export function runsOfAssignment(
  planId: CoordinationPlan['id'],
  assignmentId: string,
  runs: readonly Run[],
): Run[] {
  return runs
    .filter(
      (run) =>
        run.link?.kind === 'assignment' &&
        run.link.planId === planId &&
        run.link.assignmentId === assignmentId,
    )
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
}

/**
 * Where an assignment stands, from its task and its runs only:
 *  - completed: its latest run delivered a completed assignment, or its task is done;
 *  - running / waiting_for_approval: a run is in progress;
 *  - failed: its latest run ended without completing (needs the founder);
 *  - blocked: a prerequisite failed or was cancelled;
 *  - waiting_on_dependencies: a prerequisite is not completed yet;
 *  - ready: nothing stops it from starting.
 */
export function assignmentStatus(
  plan: CoordinationPlan,
  assignment: PlanAssignment,
  state: Pick<WorkspaceState, 'tasks'>,
  runs: readonly Run[],
  seen: ReadonlySet<string> = new Set(),
): AssignmentStatus {
  if (plan.status === 'draft') return 'draft';
  const task = assignment.taskId ? state.tasks[assignment.taskId] : undefined;
  if (task?.status === 'cancelled') return 'cancelled';
  if (task?.status === 'done') return 'completed';
  const latest = runsOfAssignment(plan.id, assignment.id, runs).at(-1);
  if (latest && !isTerminalRunStatus(latest.status)) {
    return latest.status === 'waiting_for_approval' ? 'waiting_for_approval' : 'running';
  }
  if (latest) {
    const done =
      latest.status === 'completed' && (latest.deliverable?.status ?? 'completed') === 'completed';
    return done ? 'completed' : 'failed';
  }
  if (plan.status === 'cancelled') return 'cancelled';
  const loop = new Set([...seen, assignment.id]);
  for (const dependency of assignment.dependsOn) {
    const before = plan.assignments.find((item) => item.id === dependency);
    if (!before || loop.has(before.id)) return 'blocked';
    const status = assignmentStatus(plan, before, state, runs, loop);
    if (status === 'failed' || status === 'blocked' || status === 'cancelled') return 'blocked';
    if (status !== 'completed') return 'waiting_on_dependencies';
  }
  return 'ready';
}

/** Assignments that may start now (launched plan, prerequisites complete, never started). */
export function startableAssignments(
  plan: CoordinationPlan,
  state: Pick<WorkspaceState, 'tasks'>,
  runs: readonly Run[],
): PlanAssignment[] {
  if (plan.status !== 'launched') return [];
  return plan.assignments.filter(
    (assignment) =>
      assignment.taskId !== null &&
      assignmentStatus(plan, assignment, state, runs) === 'ready' &&
      runsOfAssignment(plan.id, assignment.id, runs).length === 0,
  );
}

/* ───────────────────────── Workload ───────────────────────── */

export type WorkloadState =
  'available' | 'busy' | 'at_capacity' | 'waiting' | 'blocked' | 'unavailable';

export interface Workload {
  readonly state: WorkloadState;
  /** Why, in plain sentences, each from a record. */
  readonly reasons: readonly string[];
  readonly activeRun: Run | null;
  readonly openAssignments: number;
  readonly capacity: number;
  readonly openTasks: number;
  readonly blockedTasks: number;
  readonly overdueTasks: number;
  readonly pendingApprovals: number;
}

/** Open coordinated assignments an employee holds (launched plans, not finished). */
export function openAssignmentsOf(
  employeeId: EmployeeId,
  state: Pick<WorkspaceState, 'plans' | 'tasks'>,
  runs: readonly Run[] = [],
): { plan: CoordinationPlan; assignment: PlanAssignment }[] {
  return state.plans.flatMap((plan) =>
    plan.status === 'launched' || plan.status === 'draft'
      ? plan.assignments
          .filter((assignment) => assignment.employeeId === employeeId)
          .filter((assignment) => {
            if (plan.status === 'draft') return false;
            const status = assignmentStatus(plan, assignment, state, runs);
            return status !== 'completed' && status !== 'cancelled';
          })
          .map((assignment) => ({ plan, assignment }))
      : [],
  );
}

/**
 * An employee's workload, derived from their runs, coordinated assignments,
 * tasks, approvals and access. "At capacity" compares open assignments with
 * the founder's setting; it is a warning, not a measure of productivity.
 */
export function deriveWorkload(
  employeeId: EmployeeId,
  state: Pick<WorkspaceState, 'plans' | 'tasks' | 'approvals' | 'accessProfiles' | 'agentConfigs'>,
  runs: readonly Run[],
  today: string,
  /** ISO time: a request past its expiry is no longer waiting (R7.7). */
  now: string,
): Workload {
  const config: AgentConfig | undefined = state.agentConfigs[employeeId];
  const capacity = config?.maxOpenAssignments ?? 3;
  const activeRun =
    runs.find((run) => run.employeeId === employeeId && !isTerminalRunStatus(run.status)) ?? null;
  const tasks = Object.values(state.tasks).filter((task) => task.assigneeId === employeeId);
  const open = tasks.filter((task) => !isTerminalStatus(task.status));
  const blockedTasks = open.filter((task) => task.status === 'blocked').length;
  const overdueTasks = open.filter(
    (task) => task.deadline !== null && task.deadline < today,
  ).length;
  const pendingApprovals = state.approvals.filter(
    (approval) => approval.requesterId === employeeId && awaitsDecision(approval, now),
  ).length;
  const assignments = openAssignmentsOf(employeeId, state, runs);
  const blockedAssignments = assignments.filter(
    ({ plan, assignment }) => assignmentStatus(plan, assignment, state, runs) === 'blocked',
  );
  const access = state.accessProfiles[employeeId]?.status;
  const base = {
    activeRun,
    openAssignments: assignments.length,
    capacity,
    openTasks: open.length,
    blockedTasks,
    overdueTasks,
    pendingApprovals,
  };
  const reasons: string[] = [];
  if (access !== 'active') {
    reasons.push(access === 'suspended' ? 'AI access is suspended.' : 'AI access is not enabled.');
    return { ...base, state: 'unavailable', reasons };
  }
  if (activeRun && waitsOnExpired(activeRun, state.approvals, now)) {
    reasons.push(`The request of run ${activeRun.id} expired; the run is about to end.`);
    return { ...base, state: 'busy', reasons };
  }
  if (activeRun?.status === 'waiting_for_approval') {
    reasons.push(
      `Run ${activeRun.id} is waiting for your decision on ${String(activeRun.pendingExecutionIds.length)} proposal(s).`,
    );
    return { ...base, state: 'waiting', reasons };
  }
  if (activeRun) {
    reasons.push(`Working on run ${activeRun.id}: "${activeRun.instruction.slice(0, 80)}".`);
    if (assignments.length >= capacity) {
      reasons.push(`${String(assignments.length)} open assignments (limit ${String(capacity)}).`);
    }
    return { ...base, state: assignments.length >= capacity ? 'at_capacity' : 'busy', reasons };
  }
  if (assignments.length >= capacity) {
    reasons.push(`${String(assignments.length)} open assignments (limit ${String(capacity)}).`);
    return { ...base, state: 'at_capacity', reasons };
  }
  if (blockedAssignments.length > 0 || (blockedTasks > 0 && open.length === blockedTasks)) {
    if (blockedAssignments.length > 0) {
      reasons.push(
        `${String(blockedAssignments.length)} assignment(s) blocked by a failed or cancelled prerequisite.`,
      );
    }
    if (blockedTasks > 0) reasons.push(`${String(blockedTasks)} blocked task(s).`);
    return { ...base, state: 'blocked', reasons };
  }
  if (open.some((task) => task.status === 'in_progress' || task.status === 'in_review')) {
    reasons.push('A task is in progress.');
    return { ...base, state: 'busy', reasons };
  }
  reasons.push(
    assignments.length > 0
      ? `${String(assignments.length)} open assignment(s), none running now.`
      : 'No active run and no open assignment.',
  );
  return { ...base, state: 'available', reasons };
}

/** The project a plan works in, if it still exists. */
export const planProject = (
  plan: Pick<CoordinationPlan, 'projectId'>,
  state: Pick<WorkspaceState, 'projects'>,
) => (plan.projectId ? state.projects[plan.projectId] : undefined);

export type { TaskId };

/* ───────────────────────── Assignment instructions ───────────────────────── */

const INSTRUCTION_LIMIT = 4_000;

/**
 * What an assignment's owner is told when its run starts: the founder's
 * objective, the project, their task, the founder's instructions, and what the
 * prerequisite assignments delivered, labelled as that employee's report (not
 * verified facts). Bounded to the run instruction limit.
 */
export function assignmentInstruction(
  plan: CoordinationPlan,
  assignment: PlanAssignment,
  state: Pick<WorkspaceState, 'projects' | 'employees'>,
  runs: readonly Run[],
): string {
  const project = plan.projectId ? state.projects[plan.projectId] : undefined;
  const prerequisites = assignment.dependsOn.flatMap((id) => {
    const before = plan.assignments.find((item) => item.id === id);
    if (!before) return [];
    const deliverable = runsOfAssignment(plan.id, before.id, runs).at(-1)?.deliverable;
    const owner = state.employees[before.employeeId]?.name ?? before.employeeId;
    const findings = deliverable
      ? [deliverable.summary, ...deliverable.findings.map((item) => `- ${item}`)]
          .join('\n')
          .slice(0, 700)
      : '(no report)';
    return [`"${before.title}" by ${owner} (their report, not verified):\n${findings}`];
  });
  const text = [
    `Assignment from the founder, part of the objective "${plan.objective}".`,
    project ? `Project: ${project.name} (${project.id}).` : '',
    assignment.taskId
      ? `Your task: ${assignment.taskId} "${assignment.title}".`
      : `Your assignment: "${assignment.title}".`,
    assignment.instructions ? `What to do:\n${assignment.instructions}` : '',
    plan.instructions ? `Context from the founder:\n${plan.instructions}` : '',
    prerequisites.length > 0
      ? `Results of the work this depends on:\n${prerequisites.join('\n\n')}`
      : '',
    'Work only within your own tools and permissions. Report what you found and what you proposed; your report should be grounded in what you read.',
  ]
    .filter(Boolean)
    .join('\n\n');
  return text.length > INSTRUCTION_LIMIT ? `${text.slice(0, INSTRUCTION_LIMIT - 1)}…` : text;
}

/** Whether an employee holds an open assignment that is blocked or needs the founder (Phase 2.7). */
export function hasBlockedAssignment(
  employeeId: EmployeeId,
  state: Pick<WorkspaceState, 'plans' | 'tasks'>,
  runs: readonly Run[],
): boolean {
  return state.plans.some(
    (plan) =>
      plan.status === 'launched' &&
      plan.assignments.some((assignment) => {
        if (assignment.employeeId !== employeeId) return false;
        const status = assignmentStatus(plan, assignment, state, runs);
        return status === 'blocked' || status === 'failed';
      }),
  );
}
