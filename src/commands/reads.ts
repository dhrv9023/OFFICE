import { invalidReference, type DomainResult } from '@/domain/errors';
import type { DepartmentId, EmployeeId, MeetingId, ProjectId, TaskId } from '@/domain/ids';
import { err, ok } from '@/domain/result';
import { authorizeRead } from '@/domain/rules/access';
import type {
  AccessStatus,
  Employee,
  GrantScope,
  Meeting,
  Permission,
  Project,
  Task,
  WorkspaceState,
} from '@/domain/types';

/*
 * The scoped read API for AI employees (Phase 2.0). Each read:
 *   - is bound to one employee (identity fixed by the application),
 *   - requires an explicit read permission whose scope covers the resource
 *     (writing never implies reading),
 *   - returns a purpose-built, deep-frozen view with only what that read needs:
 *     no store, no persistence metadata, no access settings of others.
 * Refusals are structured DomainErrors (`permission_denied`, `invalid_actor`,
 * `invalid_reference`).
 */

export interface EmployeeView {
  readonly id: EmployeeId;
  readonly name: string;
  readonly role: string;
  readonly department: string;
  /** Use this ID when proposing work for the department. */
  readonly departmentId: DepartmentId;
  readonly description: string;
  readonly skills: readonly string[];
}

export interface OwnProfileView extends EmployeeView {
  /** What they may do, so a runner can plan within it. */
  readonly access: { readonly status: AccessStatus; readonly permissions: readonly string[] };
}

export interface TaskView {
  readonly id: TaskId;
  readonly title: string;
  readonly description: string;
  readonly status: Task['status'];
  readonly priority: Task['priority'];
  readonly deadline: string | null;
  readonly blockedReason: string | null;
  readonly projectId: ProjectId;
  readonly department: string;
  /** Use this ID when proposing work for the department. */
  readonly departmentId: DepartmentId;
  readonly assigneeId: EmployeeId | null;
  readonly dependencyIds: readonly TaskId[];
}

/** A dependency: its status always (to know what blocks you); its title only if readable. */
export interface DependencyView {
  readonly id: TaskId;
  readonly status: Task['status'];
  readonly title: string | null;
}

/** One event of a project's history (Phase 2.4). */
export interface ActivityView {
  readonly at: string;
  readonly type: string;
  readonly description: string;
  /** "founder", an employee's name, or "system". */
  readonly by: string;
  readonly taskId: TaskId | null;
}

/** How many events `projectActivity` returns at most (the newest). */
export const ACTIVITY_READ_LIMIT = 25;

export interface ProjectView {
  readonly id: ProjectId;
  readonly name: string;
  readonly description: string;
  readonly status: Project['status'];
  readonly priority: Project['priority'];
  readonly deadline: string | null;
  readonly objectives: readonly string[];
  readonly requirements: readonly string[];
}

export interface MeetingView {
  readonly id: MeetingId;
  readonly title: string;
  readonly agenda: string;
  readonly status: Meeting['status'];
  readonly startsAt: string | null;
  readonly durationMinutes: number | null;
  readonly participants: readonly string[];
  readonly notes: string;
}

export interface MessageView {
  readonly from: 'founder' | 'me';
  readonly body: string;
  readonly sentAt: string;
}

function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function employeeView(state: WorkspaceState, employee: Employee): EmployeeView {
  return {
    id: employee.id,
    name: employee.name,
    role: employee.role,
    department: state.departments[employee.departmentId]?.name ?? '',
    departmentId: employee.departmentId,
    description: employee.description,
    skills: [...employee.skills],
  };
}

function taskView(state: WorkspaceState, task: Task): TaskView {
  return {
    id: task.id,
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    deadline: task.deadline,
    blockedReason: task.blockedReason,
    projectId: task.projectId,
    department: state.departments[task.departmentId]?.name ?? '',
    departmentId: task.departmentId,
    assigneeId: task.assigneeId,
    dependencyIds: [...task.dependencies],
  };
}

function projectView(project: Project): ProjectView {
  return {
    id: project.id,
    name: project.name,
    description: project.description,
    status: project.status,
    priority: project.priority,
    deadline: project.deadline,
    objectives: [...project.objectives],
    requirements: [...project.requirements],
  };
}

const taskScope = (task: Task) => (scope: GrantScope, employee: Employee) =>
  scope === 'any' ||
  (scope === 'department' && task.departmentId === employee.departmentId) ||
  (scope === 'own' && task.assigneeId === employee.id);

const projectScope =
  (state: WorkspaceState, project: Project) => (scope: GrantScope, employee: Employee) => {
    if (scope === 'any') return true;
    const tasks = Object.values(state.tasks).filter((task) => task.projectId === project.id);
    return scope === 'own'
      ? tasks.some((task) => task.assigneeId === employee.id)
      : tasks.some((task) => task.departmentId === employee.departmentId);
  };

/** Reads for one employee over `getState()`. */
export function createReader(getState: () => WorkspaceState, employeeId: EmployeeId) {
  const can = (
    state: WorkspaceState,
    permission: Permission,
    label: string,
    inScope: (scope: GrantScope, employee: Employee) => boolean,
  ) => authorizeRead(state, employeeId, permission, label, inScope);

  const read = <T>(produce: (state: WorkspaceState) => DomainResult<T>): DomainResult<T> => {
    const result = produce(getState());
    return result.ok ? ok(freeze(result.value)) : result;
  };

  return Object.freeze({
    employeeId,

    /** Their own profile and what they may do. Needs `employee.read`. */
    profile: (): DomainResult<OwnProfileView> =>
      read((state) => {
        const me = can(state, 'employee.read', 'their own profile', () => true);
        if (!me.ok) return me;
        const profile = state.accessProfiles[employeeId];
        return ok({
          ...employeeView(state, me.value),
          access: {
            status: profile?.status ?? 'disabled',
            permissions: (profile?.grants ?? []).map(
              (grant) => `${grant.permission}:${grant.scope}`,
            ),
          },
        });
      }),

    /** Another employee's public profile, within scope. Needs `employee.read`. */
    employee: (id: EmployeeId): DomainResult<EmployeeView> =>
      read((state) => {
        const other = state.employees[id];
        if (!other) return err(invalidReference('employee', id, 'employeeId'));
        const allowed = can(
          state,
          'employee.read',
          other.name,
          (scope, me) =>
            scope === 'any' ||
            (scope === 'department' && other.departmentId === me.departmentId) ||
            other.id === me.id,
        );
        return allowed.ok ? ok(employeeView(state, other)) : allowed;
      }),

    /** Tasks assigned to them (open and finished). Needs `task.read`. */
    myTasks: (): DomainResult<readonly TaskView[]> =>
      read((state) => {
        const allowed = can(state, 'task.read', 'their own tasks', () => true);
        if (!allowed.ok) return allowed;
        return ok(
          Object.values(state.tasks)
            .filter((task) => task.assigneeId === employeeId)
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
            .map((task) => taskView(state, task)),
        );
      }),

    /** One task, within scope. Needs `task.read`. */
    task: (id: TaskId): DomainResult<TaskView> =>
      read((state) => {
        const task = state.tasks[id];
        if (!task) return err(invalidReference('task', id, 'taskId'));
        const allowed = can(state, 'task.read', task.title, taskScope(task));
        return allowed.ok ? ok(taskView(state, task)) : allowed;
      }),

    /**
     * What a readable task depends on: every dependency's status (to know what
     * blocks it), and its title only where the employee may read that task.
     */
    dependencies: (id: TaskId): DomainResult<readonly DependencyView[]> =>
      read((state) => {
        const task = state.tasks[id];
        if (!task) return err(invalidReference('task', id, 'taskId'));
        const allowed = can(state, 'task.read', task.title, taskScope(task));
        if (!allowed.ok) return allowed;
        return ok(
          task.dependencies.flatMap((dependencyId) => {
            const dependency = state.tasks[dependencyId];
            if (!dependency) return [];
            const readable = can(state, 'task.read', dependency.title, taskScope(dependency)).ok;
            return [
              {
                id: dependency.id,
                status: dependency.status,
                title: readable ? dependency.title : null,
              },
            ];
          }),
        );
      }),

    /** A project's brief, within scope (own: has a task in it). Needs `project.read`. */
    project: (id: ProjectId): DomainResult<ProjectView> =>
      read((state) => {
        const project = state.projects[id];
        if (!project) return err(invalidReference('project', id, 'projectId'));
        const allowed = can(state, 'project.read', project.name, projectScope(state, project));
        if (!allowed.ok) return allowed;
        return ok(projectView(project));
      }),

    /**
     * Projects they may read, newest first (Phase 2.1). Needs `project.read`;
     * scope as for `project(id)`. Anything outside scope is simply not listed.
     */
    projects: (): DomainResult<readonly ProjectView[]> =>
      read((state) => {
        const allowed = can(state, 'project.read', 'projects', () => true);
        if (!allowed.ok) return allowed;
        return ok(
          Object.values(state.projects)
            .filter(
              (project) =>
                can(state, 'project.read', project.name, projectScope(state, project)).ok,
            )
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
            .map((project) => projectView(project)),
        );
      }),

    /**
     * The tasks of a readable project that they may read (Phase 2.1). Needs
     * `project.read` on the project and `task.read` on each task listed.
     */
    projectTasks: (id: ProjectId): DomainResult<readonly TaskView[]> =>
      read((state) => {
        const project = state.projects[id];
        if (!project) return err(invalidReference('project', id, 'projectId'));
        const allowed = can(state, 'project.read', project.name, projectScope(state, project));
        if (!allowed.ok) return allowed;
        const tasks = can(state, 'task.read', 'tasks', () => true);
        if (!tasks.ok) return tasks;
        return ok(
          Object.values(state.tasks)
            .filter(
              (task) =>
                task.projectId === id && can(state, 'task.read', task.title, taskScope(task)).ok,
            )
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
            .map((task) => taskView(state, task)),
        );
      }),

    /**
     * A readable project's recent history, newest first (Phase 2.4). Needs
     * `project.read` on the project; events about a task are included only when
     * they may read that task (activity text names tasks). At most 25 events.
     */
    projectActivity: (id: ProjectId): DomainResult<readonly ActivityView[]> =>
      read((state) => {
        const project = state.projects[id];
        if (!project) return err(invalidReference('project', id, 'projectId'));
        const allowed = can(state, 'project.read', project.name, projectScope(state, project));
        if (!allowed.ok) return allowed;
        const readableTask = (taskId: TaskId) => {
          const task = state.tasks[taskId];
          return task !== undefined && can(state, 'task.read', task.title, taskScope(task)).ok;
        };
        return ok(
          state.activity
            .filter(
              (event) =>
                event.projectId === id && (event.taskId === null || readableTask(event.taskId)),
            )
            .slice(-ACTIVITY_READ_LIMIT)
            .reverse()
            .map((event) => ({
              at: event.timestamp,
              type: event.eventType,
              description: event.description,
              by:
                event.actorId === 'user'
                  ? 'founder'
                  : event.actorId === 'system'
                    ? 'system'
                    : (state.employees[event.actorId]?.name ?? 'a former employee'),
              taskId: event.taskId,
            })),
        );
      }),

    /** Colleagues they may see (Phase 2.1). Needs `employee.read`; scope as for `employee(id)`. */
    employees: (): DomainResult<readonly EmployeeView[]> =>
      read((state) => {
        const allowed = can(state, 'employee.read', 'employees', () => true);
        if (!allowed.ok) return allowed;
        return ok(
          Object.values(state.employees)
            .filter(
              (other) =>
                can(
                  state,
                  'employee.read',
                  other.name,
                  (scope, me) =>
                    scope === 'any' ||
                    (scope === 'department' && other.departmentId === me.departmentId) ||
                    other.id === me.id,
                ).ok,
            )
            .map((other) => employeeView(state, other)),
        );
      }),

    /** Meetings they are invited to (own) or all (any). Needs `meeting.read`. */
    meetings: (): DomainResult<readonly MeetingView[]> =>
      read((state) => {
        const allowed = can(state, 'meeting.read', 'meetings', () => true);
        if (!allowed.ok) return allowed;
        const profile = state.accessProfiles[employeeId];
        const seesAll =
          profile?.grants.some(
            (grant) => grant.permission === 'meeting.read' && grant.scope === 'any',
          ) ?? false;
        return ok(
          Object.values(state.meetings)
            .filter((meeting) => seesAll || meeting.participantIds.includes(employeeId))
            .sort((a, b) => (a.startsAt ?? '').localeCompare(b.startsAt ?? ''))
            .map((meeting) => ({
              id: meeting.id,
              title: meeting.title,
              agenda: meeting.agenda,
              status: meeting.status,
              startsAt: meeting.startsAt,
              durationMinutes: meeting.durationMinutes,
              participants: meeting.participantIds.map(
                (pid) => state.employees[pid]?.name ?? 'A former employee',
              ),
              notes: meeting.notes,
            })),
        );
      }),

    /** Their conversation with the founder, oldest first. Needs `message.read`. */
    messages: (): DomainResult<readonly MessageView[]> =>
      read((state) => {
        const allowed = can(state, 'message.read', 'their messages', () => true);
        if (!allowed.ok) return allowed;
        return ok(
          state.messages
            .filter((message) => message.from === employeeId || message.to === employeeId)
            .map((message) => ({
              from: message.from === employeeId ? ('me' as const) : ('founder' as const),
              body: message.body,
              sentAt: message.createdAt,
            })),
        );
      }),
  });
}

export type Reader = ReturnType<typeof createReader>;
