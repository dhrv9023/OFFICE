import { conflict, notFound, validationError, type DomainError } from '@/domain/errors';
import type {
  DepartmentId,
  EmployeeId,
  MeetingId,
  NotificationId,
  PlanId,
  ProjectId,
  TaskId,
} from '@/domain/ids';
import { err, ok } from '@/domain/result';
import { dependencyLevels, validatePlan } from '@/domain/rules/coordination';
import {
  MEETING_LIMITS,
  PLAN_LIMITS,
  PLAN_TRANSITIONS,
  type CoordinationPlan,
  type Department,
  type Meeting,
  type Notification,
  type NotificationType,
  type PlanAssignment,
  type PlanAuthor,
  type PlanStatus,
  type Priority,
  type Task,
  type WorkspaceState,
} from '@/domain/types';
import { activityEvent, checkActor, commit, detachNotifications, notification } from '../support';
import type { CommandHandler } from '../types';
import { assignTask } from './assignTask';
import { changeTaskStatus } from './changeTaskStatus';
import { createTask } from './createTask';

/*
 * Coordinated work (Phase 2.7): founder-only commands. A plan is drafted (by
 * the founder, or proposed by a coordinator and then saved by the founder),
 * edited, and launched by the founder. Launching creates one ordinary task per
 * assignment through the existing createTask handler, with task dependencies
 * mirroring the plan, all in one state change. Nothing here starts a run: the
 * application starts assignments through the runtime, one run per assignment.
 */

const PLAN_KEEP = PLAN_LIMITS.kept;

/** Inputs arrive from the UI untyped at run time: anything that is not text counts as empty. */
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

function problemsError(problems: { field: string; message: string }[]): DomainError {
  const first = problems[0];
  return validationError(
    first?.field ?? 'plan',
    problems.map((problem) => problem.message).join(' '),
  );
}

export interface PlanAssignmentInput {
  readonly id: string;
  readonly title: string;
  readonly instructions?: string;
  readonly employeeId: EmployeeId;
  readonly priority?: Priority;
  readonly deadline?: string | null;
  readonly dependsOn?: readonly string[];
}

export interface PlanDraftInput {
  readonly objective: string;
  readonly instructions?: string;
  readonly projectId: ProjectId | null;
  readonly assignments: readonly PlanAssignmentInput[];
  readonly author?: PlanAuthor;
}

/** Fills each assignment's department from its owner (never taken from input). */
function toAssignments(
  state: WorkspaceState,
  inputs: readonly PlanAssignmentInput[],
): PlanAssignment[] {
  return inputs.map((input) => ({
    id: str(input.id).trim(),
    title: str(input.title).trim(),
    instructions: str(input.instructions).trim(),
    employeeId: input.employeeId,
    departmentId: state.employees[input.employeeId]?.departmentId ?? 'dept_unknown',
    priority: input.priority ?? 'medium',
    deadline: input.deadline ?? null,
    dependsOn: [...new Set(input.dependsOn ?? [])],
    taskId: null,
  }));
}

export const createPlan: CommandHandler<PlanDraftInput, CoordinationPlan> = (
  state,
  input,
  context,
) => {
  const actor = checkActor(state, context);
  if (!actor.ok) return actor;
  if (!Array.isArray(input.assignments)) {
    return err(validationError('assignments', 'Assignments must be a list.'));
  }
  const now = context.clock.now();
  const plan: CoordinationPlan = {
    id: context.ids.next('plan'),
    objective: str(input.objective).trim(),
    instructions: str(input.instructions).trim(),
    projectId: input.projectId ?? null,
    status: 'draft',
    author: input.author ?? { kind: 'founder' },
    assignments: toAssignments(state, input.assignments),
    createdAt: now,
    updatedAt: now,
    launchedAt: null,
    endedAt: null,
  };
  if (plan.author.kind === 'coordinator' && !state.employees[plan.author.employeeId]) {
    return err(validationError('author', 'The coordinator must be an employee.'));
  }
  const problems = validatePlan(plan, state);
  if (problems.length > 0) return err(problemsError(problems));
  const plans = keep([...state.plans, plan]);
  // Notifications about plans trimmed from history lose their pointer (they stay readable).
  const dropped = new Set<string>(
    state.plans.filter((item) => !plans.some((kept) => kept.id === item.id)).map((item) => item.id),
  );
  return ok({
    value: plan,
    state: commit(
      state,
      {
        plans,
        ...(dropped.size > 0
          ? { notifications: detachNotifications(state.notifications, dropped) }
          : {}),
      },
      [],
      [],
    ),
  });
};

/** Keeps the newest plans; drafts and launched plans are never dropped. */
function keep(plans: readonly CoordinationPlan[]): CoordinationPlan[] {
  if (plans.length <= PLAN_KEEP) return [...plans];
  const ended = plans.filter((plan) => plan.status === 'closed' || plan.status === 'cancelled');
  const drop = new Set(ended.slice(0, plans.length - PLAN_KEEP).map((plan) => plan.id));
  return plans.filter((plan) => !drop.has(plan.id));
}

function findPlan(state: WorkspaceState, planId: PlanId) {
  const plan = state.plans.find((item) => item.id === planId);
  return plan ? ok(plan) : err(notFound('plan', planId));
}

function replacePlan(state: WorkspaceState, plan: CoordinationPlan): CoordinationPlan[] {
  return state.plans.map((item) => (item.id === plan.id ? plan : item));
}

function move(plan: CoordinationPlan, to: PlanStatus) {
  return PLAN_TRANSITIONS[plan.status].includes(to)
    ? ok(undefined)
    : err(conflict('plan_closed', `This plan is ${plan.status}; it cannot be ${to}.`));
}

export interface UpdatePlanInput {
  readonly planId: PlanId;
  readonly patch: Partial<Omit<PlanDraftInput, 'author'>>;
}

/** Edits a draft. A launched plan's assignments are tasks: change those instead. */
export const updatePlan: CommandHandler<UpdatePlanInput, CoordinationPlan> = (
  state,
  input,
  context,
) => {
  const actor = checkActor(state, context);
  if (!actor.ok) return actor;
  const found = findPlan(state, input.planId);
  if (!found.ok) return found;
  if (found.value.status !== 'draft') {
    return err(conflict('plan_closed', 'Only a draft plan can be edited.'));
  }
  const patch = input.patch;
  const next: CoordinationPlan = {
    ...found.value,
    ...(patch.objective !== undefined ? { objective: str(patch.objective).trim() } : {}),
    ...(patch.instructions !== undefined ? { instructions: str(patch.instructions).trim() } : {}),
    ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
    ...(patch.assignments !== undefined
      ? { assignments: toAssignments(state, patch.assignments) }
      : {}),
    updatedAt: context.clock.now(),
  };
  const problems = validatePlan(next, state);
  if (problems.length > 0) return err(problemsError(problems));
  return ok({ value: next, state: commit(state, { plans: replacePlan(state, next) }, [], []) });
};

/**
 * The founder launches a draft: every assignment becomes a task (owner,
 * department, priority, deadline, dependencies), created through the existing
 * createTask handler in dependency order, in one state change. Launching twice
 * is refused; nothing is half-created.
 */
export const launchPlan: CommandHandler<{ readonly planId: PlanId }, CoordinationPlan> = (
  state,
  input,
  context,
) => {
  const actor = checkActor(state, context);
  if (!actor.ok) return actor;
  const found = findPlan(state, input.planId);
  if (!found.ok) return found;
  const plan = found.value;
  const allowed = move(plan, 'launched');
  if (!allowed.ok) return allowed;
  const problems = validatePlan(plan, state, { forLaunch: true });
  if (problems.length > 0) return err(problemsError(problems));
  const projectId = plan.projectId;
  if (projectId === null) return err(validationError('projectId', 'Choose a project first.'));
  const levels = dependencyLevels(plan.assignments) ?? new Map<string, number>();
  const order = [...plan.assignments].sort(
    (a, b) => (levels.get(a.id) ?? 1) - (levels.get(b.id) ?? 1),
  );
  let next = state;
  const taskIds = new Map<string, TaskId>();
  for (const assignment of order) {
    const created = createTask(
      next,
      {
        projectId,
        departmentId: assignment.departmentId,
        title: assignment.title,
        description: [
          assignment.instructions,
          `Part of the objective "${plan.objective}" (${plan.id}, assignment ${assignment.id}).`,
        ]
          .filter(Boolean)
          .join('\n\n'),
        priority: assignment.priority,
        deadline: assignment.deadline,
        assigneeId: assignment.employeeId,
        dependencies: assignment.dependsOn
          .map((id) => taskIds.get(id))
          .filter((id): id is TaskId => id !== undefined),
      },
      context,
    );
    if (!created.ok) {
      return err(
        validationError(
          `assignments.${assignment.id}`,
          `Assignment ${assignment.id} could not become a task: ${created.error.message}`,
        ),
      );
    }
    next = created.value.state;
    taskIds.set(assignment.id, created.value.value.id);
  }
  const now = context.clock.now();
  const launched: CoordinationPlan = {
    ...plan,
    status: 'launched',
    launchedAt: now,
    updatedAt: now,
    assignments: plan.assignments.map((assignment) => ({
      ...assignment,
      taskId: taskIds.get(assignment.id) ?? null,
    })),
  };
  return ok({
    value: launched,
    state: commit(
      next,
      { plans: replacePlan(next, launched) },
      [
        activityEvent(context, now, {
          eventType: 'plan.launched',
          description: `The founder launched "${plan.objective}" with ${str(plan.assignments.length)} assignment(s).`,
          projectId,
        }),
      ],
      [],
    ),
  });
};

export interface CancelPlanInput {
  readonly planId: PlanId;
  /**
   * Assignments that never started a run (the application knows: runs live in
   * their own store). Their tasks, if still to do, are cancelled with the plan.
   */
  readonly notStarted?: readonly string[];
}

/** Cancels a draft or a launched plan. Work already done keeps its records. */
export const cancelPlan: CommandHandler<CancelPlanInput, CoordinationPlan> = (
  state,
  input,
  context,
) => {
  const actor = checkActor(state, context);
  if (!actor.ok) return actor;
  const found = findPlan(state, input.planId);
  if (!found.ok) return found;
  const plan = found.value;
  const allowed = move(plan, 'cancelled');
  if (!allowed.ok) return allowed;
  let next = state;
  const notStarted = new Set(input.notStarted ?? []);
  for (const assignment of plan.assignments) {
    if (!notStarted.has(assignment.id) || !assignment.taskId) continue;
    const task: Task | undefined = next.tasks[assignment.taskId];
    if (task?.status !== 'todo') continue;
    const cancelled = changeTaskStatus(next, { taskId: task.id, status: 'cancelled' }, context);
    if (cancelled.ok) next = cancelled.value.state;
  }
  const now = context.clock.now();
  const updated: CoordinationPlan = { ...plan, status: 'cancelled', endedAt: now, updatedAt: now };
  return ok({
    value: updated,
    state: commit(
      next,
      { plans: replacePlan(next, updated) },
      [
        activityEvent(context, now, {
          eventType: 'plan.cancelled',
          description: `The founder cancelled "${plan.objective}".`,
          projectId: plan.projectId,
        }),
      ],
      [],
    ),
  });
};

/** The founder closes a launched plan once reviewed. */
export const closePlan: CommandHandler<{ readonly planId: PlanId }, CoordinationPlan> = (
  state,
  input,
  context,
) => {
  const actor = checkActor(state, context);
  if (!actor.ok) return actor;
  const found = findPlan(state, input.planId);
  if (!found.ok) return found;
  const allowed = move(found.value, 'closed');
  if (!allowed.ok) return allowed;
  const now = context.clock.now();
  const updated: CoordinationPlan = {
    ...found.value,
    status: 'closed',
    endedAt: now,
    updatedAt: now,
  };
  return ok({
    value: updated,
    state: commit(
      state,
      { plans: replacePlan(state, updated) },
      [
        activityEvent(context, now, {
          eventType: 'plan.closed',
          description: `The founder closed "${found.value.objective}".`,
          projectId: found.value.projectId,
        }),
      ],
      [],
    ),
  });
};

/* ───────────────────────── Departments ───────────────────────── */

export interface UpdateDepartmentInput {
  readonly departmentId: DepartmentId;
  readonly patch: Partial<Pick<Department, 'name' | 'description' | 'objective' | 'leadId'>>;
}

export const updateDepartment: CommandHandler<UpdateDepartmentInput, Department> = (
  state,
  input,
  context,
) => {
  const actor = checkActor(state, context);
  if (!actor.ok) return actor;
  const current = state.departments[input.departmentId];
  if (!current) return err(notFound('department', input.departmentId));
  const patch = input.patch;
  const next: Department = {
    ...current,
    ...(patch.name !== undefined ? { name: str(patch.name).trim() } : {}),
    ...(patch.description !== undefined ? { description: str(patch.description).trim() } : {}),
    ...(patch.objective !== undefined ? { objective: str(patch.objective).trim() } : {}),
    ...(patch.leadId !== undefined ? { leadId: patch.leadId } : {}),
  };
  if (next.name === '' || next.name.length > 60) {
    return err(validationError('name', 'A name of 1–60 characters is required.'));
  }
  if (next.description.length > 600 || next.objective.length > 600) {
    return err(
      validationError('objective', 'Description and objective are at most 600 characters.'),
    );
  }
  if (next.leadId !== null && state.employees[next.leadId]?.departmentId !== current.id) {
    return err(validationError('leadId', 'The lead must be a member of the department.'));
  }
  return ok({
    value: next,
    state: commit(state, { departments: { ...state.departments, [current.id]: next } }, [], []),
  });
};

/* ───────────────────────── Meetings ───────────────────────── */

function findMeeting(state: WorkspaceState, meetingId: MeetingId) {
  const meeting = state.meetings[meetingId];
  return meeting ? ok(meeting) : err(notFound('meeting', meetingId));
}

function saveMeeting(state: WorkspaceState, meeting: Meeting) {
  return { meetings: { ...state.meetings, [meeting.id]: meeting } };
}

/** The founder records a decision (only the founder: decisions are never generated). */
export const recordMeetingDecision: CommandHandler<
  { readonly meetingId: MeetingId; readonly text: string },
  Meeting
> = (state, input, context) => {
  const actor = checkActor(state, context);
  if (!actor.ok) return actor;
  if (context.actor.kind !== 'user') {
    return err(validationError('actor', 'Only the founder records meeting decisions.'));
  }
  const found = findMeeting(state, input.meetingId);
  if (!found.ok) return found;
  const meeting = found.value;
  if (meeting.status === 'cancelled') {
    return err(conflict('meeting_closed', 'A cancelled meeting has no decisions.'));
  }
  const text = str(input.text).trim();
  if (text === '' || text.length > MEETING_LIMITS.decision) {
    return err(
      validationError(
        'text',
        `A decision of 1–${str(MEETING_LIMITS.decision)} characters is required.`,
      ),
    );
  }
  if (meeting.decisions.length >= MEETING_LIMITS.decisions) {
    return err(
      validationError('decisions', 'This meeting already has the most decisions it can hold.'),
    );
  }
  const now = context.clock.now();
  const next: Meeting = {
    ...meeting,
    decisions: [
      ...meeting.decisions,
      { id: `d${String(meeting.decisions.length + 1)}`, text, recordedAt: now },
    ],
    updatedAt: now,
  };
  return ok({ value: next, state: commit(state, saveMeeting(state, next), [], []) });
};

/** Sets a meeting's objective (open meetings). */
export const setMeetingObjective: CommandHandler<
  { readonly meetingId: MeetingId; readonly objective: string },
  Meeting
> = (state, input, context) => {
  const actor = checkActor(state, context);
  if (!actor.ok) return actor;
  const found = findMeeting(state, input.meetingId);
  if (!found.ok) return found;
  const objective = str(input.objective).trim();
  if (objective.length > MEETING_LIMITS.objective) {
    return err(
      validationError('objective', `At most ${str(MEETING_LIMITS.objective)} characters.`),
    );
  }
  const next: Meeting = { ...found.value, objective, updatedAt: context.clock.now() };
  return ok({ value: next, state: commit(state, saveMeeting(state, next), [], []) });
};

/** The founder turns a meeting outcome into a task, linked to the meeting. */
export const addMeetingFollowUp: CommandHandler<
  {
    readonly meetingId: MeetingId;
    readonly task: {
      readonly projectId: ProjectId;
      readonly departmentId: DepartmentId;
      readonly title: string;
      readonly description?: string;
      readonly assigneeId?: EmployeeId | null;
      readonly deadline?: string | null;
    };
  },
  Task
> = (state, input, context) => {
  const actor = checkActor(state, context);
  if (!actor.ok) return actor;
  const found = findMeeting(state, input.meetingId);
  if (!found.ok) return found;
  const created = createTask(
    state,
    {
      ...input.task,
      description: [
        input.task.description ?? '',
        `Follow-up from the meeting "${found.value.title}".`,
      ]
        .filter(Boolean)
        .join('\n\n'),
      allowCrossDepartment: true,
    },
    context,
  );
  if (!created.ok) return created;
  const after = created.value.state;
  const meeting = after.meetings[found.value.id] ?? found.value;
  const next: Meeting = {
    ...meeting,
    followUpTaskIds: [...meeting.followUpTaskIds, created.value.value.id],
    updatedAt: context.clock.now(),
  };
  return ok({ value: created.value.value, state: commit(after, saveMeeting(after, next), [], []) });
};

/* ───────────────────────── Notifications ───────────────────────── */

export interface NotifyInput {
  /** What it is about; at most one notification per key, ever (across tabs: checked on the current state). */
  readonly key: string;
  readonly type: NotificationType;
  readonly title: string;
  readonly message: string;
  readonly relatedEntityId: Notification['relatedEntityId'];
}

/** Raises a notification for a real event, once per key. Returns the existing one on a repeat. */
export const notify: CommandHandler<
  NotifyInput,
  { notification: Notification; duplicate: boolean }
> = (state, input, context) => {
  const actor = checkActor(state, context);
  if (!actor.ok) return actor;
  const key = str(input.key).trim();
  if (key === '' || key.length > 200) return err(validationError('key', 'A key is required.'));
  const existing = state.notifications.find((item) => item.key === key);
  if (existing) return ok({ value: { notification: existing, duplicate: true }, state });
  const created = notification(context, context.clock.now(), {
    type: input.type,
    title: str(input.title).slice(0, 160),
    message: str(input.message).slice(0, 600),
    relatedEntityId: input.relatedEntityId,
    key,
  });
  return ok({
    value: { notification: created, duplicate: false },
    state: commit(state, {}, [], [created]),
  });
};

/**
 * The founder dismisses a notification: hidden from the centre, but kept (read)
 * so the same event is never raised again.
 */
export const dismissNotification: CommandHandler<
  { readonly notificationId: NotificationId },
  null
> = (state, input, context) => {
  const actor = checkActor(state, context);
  if (!actor.ok) return actor;
  const current = state.notifications.find((item) => item.id === input.notificationId);
  if (!current) return err(notFound('notification', input.notificationId));
  const dismissed: Notification = { ...current, dismissed: true, isRead: true };
  return ok({
    value: null,
    state: {
      ...state,
      notifications: state.notifications.map((item) => (item.id === current.id ? dismissed : item)),
    },
  });
};

export interface ReassignAssignmentInput {
  readonly planId: PlanId;
  readonly assignmentId: string;
  readonly employeeId: EmployeeId;
  /** The application confirms the assignment has not started (runs live in their own store). */
  readonly notStarted: boolean;
}

/**
 * The founder gives a launched plan's assignment to someone else, before it
 * starts: the task is reassigned through the existing assignTask handler and
 * the plan's owner follows, in one change. Never silent, never after a start.
 */
export const reassignAssignment: CommandHandler<ReassignAssignmentInput, CoordinationPlan> = (
  state,
  input,
  context,
) => {
  const actor = checkActor(state, context);
  if (!actor.ok) return actor;
  const found = findPlan(state, input.planId);
  if (!found.ok) return found;
  const plan = found.value;
  if (plan.status !== 'launched') {
    return err(
      conflict(
        'plan_closed',
        'Only a launched plan’s assignments are reassigned here; edit a draft directly.',
      ),
    );
  }
  const assignment = plan.assignments.find((item) => item.id === input.assignmentId);
  if (!assignment?.taskId) return err(notFound('task', input.assignmentId));
  if (!input.notStarted) {
    return err(
      conflict('plan_closed', 'This assignment has started; continue or cancel it instead.'),
    );
  }
  const employee = state.employees[input.employeeId];
  if (!employee) return err(validationError('employeeId', 'Choose an existing employee.'));
  const moved = assignTask(
    state,
    { taskId: assignment.taskId, assigneeId: employee.id, allowCrossDepartment: true },
    context,
  );
  if (!moved.ok) return moved;
  const next = moved.value.state;
  const updated: CoordinationPlan = {
    ...plan,
    updatedAt: context.clock.now(),
    assignments: plan.assignments.map((item) =>
      item.id === assignment.id
        ? { ...item, employeeId: employee.id, departmentId: employee.departmentId }
        : item,
    ),
  };
  return ok({ value: updated, state: commit(next, { plans: replacePlan(next, updated) }, [], []) });
};
