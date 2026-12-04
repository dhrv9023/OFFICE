import type { DepartmentId, EmployeeId, PlanId, ProjectId, TaskId } from '../ids';
import type { Priority } from './priority';

/*
 * Coordinated work (Phase 2.7). A founder-defined objective becomes a plan of
 * assignments, each owned by one employee. When the founder launches the plan,
 * every assignment becomes an ordinary TASK (owner, department, priority,
 * deadline, task dependencies): there is no second task system. Each assignment
 * is then executed by one run of the existing runtime, linked back here.
 *
 * Only what cannot be derived is stored. An assignment's progress (waiting,
 * running, blocked, done…) is derived from its task and its runs.
 */

export const PLAN_STATUSES = ['draft', 'launched', 'cancelled', 'closed'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

/**
 *   draft → launched → closed      (the founder closes it once reviewed)
 *     │        └─────→ cancelled
 *     └──────────────→ cancelled
 */
export const PLAN_TRANSITIONS: Readonly<Record<PlanStatus, readonly PlanStatus[]>> = {
  draft: ['launched', 'cancelled'],
  launched: ['closed', 'cancelled'],
  cancelled: [],
  closed: [],
};

/** Hard bounds on one plan (Phase 2.7). The founder cannot exceed them; a model cannot either. */
export const PLAN_LIMITS = {
  /** Assignments in one plan. */
  maxAssignments: 8,
  /** Longest dependency chain: a → b → c is 3 levels. */
  maxDependencyLevels: 3,
  objective: 600,
  instructions: 2_000,
  assignmentTitle: 120,
  assignmentInstructions: 1_500,
  /** Plans kept; the oldest closed or cancelled ones are dropped first. */
  kept: 200,
} as const;

/** Who drafted the plan. A coordinator only drafts; the founder edits and launches. */
export type PlanAuthor =
  | { readonly kind: 'founder' }
  | {
      readonly kind: 'coordinator';
      /** The employee whose provider and model drafted it (no workspace access, no tools). */
      readonly employeeId: EmployeeId;
      readonly providerId: string;
      readonly model: string;
    };

export interface PlanAssignment {
  /** Short ID unique within the plan, e.g. "a1". */
  readonly id: string;
  readonly title: string;
  /** What the owner should do, in the founder's words (edited before launch). */
  readonly instructions: string;
  /** The single owner. */
  readonly employeeId: EmployeeId;
  /** The owner's department when planned (the task is created in it). */
  readonly departmentId: DepartmentId;
  readonly priority: Priority;
  /** `YYYY-MM-DD` or null. */
  readonly deadline: string | null;
  /** Assignments (by plan ID) that must be completed first. */
  readonly dependsOn: readonly string[];
  /** The task created at launch (null while the plan is a draft). */
  readonly taskId: TaskId | null;
}

export interface CoordinationPlan {
  readonly id: PlanId;
  readonly objective: string;
  /** Context for everyone, e.g. constraints. Optional. */
  readonly instructions: string;
  /** The business context: tasks are created in this project. */
  readonly projectId: ProjectId | null;
  readonly status: PlanStatus;
  readonly author: PlanAuthor;
  readonly assignments: readonly PlanAssignment[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly launchedAt: string | null;
  readonly endedAt: string | null;
}
