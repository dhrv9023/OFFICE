import type { Reader } from '@/commands';
import type { DomainResult } from '@/domain/errors';
import type { EmployeeId, ProjectId, TaskId } from '@/domain/ids';
import type { ActionType } from '@/domain/types';
import type { ToolDefinition, ToolSchema } from './provider';

/*
 * The model's tools (Phase 2.1).
 *
 *  - read_* tools are thin wrappers over the employee's scoped reader
 *    (commands/reads.ts). They add no data and no permissions of their own: the
 *    reader decides, every call, with the employee's current grants.
 *  - propose_* tools turn into ActionProposals that the runtime validates and
 *    hands to the employee's gateway, where the Phase 1.8 pipeline decides.
 *
 * Tools are offered only when the employee's grants include the permission, and
 * that is a courtesy to the model, not a boundary: the reader and the gateway
 * refuse anything else anyway. Results are data, never instructions.
 */

const string = (description: string): ToolSchema => ({ type: 'string', description });
const id = (kind: string): ToolSchema =>
  string(`The ${kind} ID, exactly as a read tool returned it.`);

interface ReadTool {
  readonly definition: ToolDefinition;
  readonly permission: string;
  readonly run: (
    reader: Reader,
    args: Readonly<Record<string, unknown>>,
  ) => DomainResult<unknown> | ArgumentError;
}

export interface ArgumentError {
  readonly argumentError: string;
}

const isArgumentError = (value: unknown): value is ArgumentError =>
  typeof value === 'object' && value !== null && 'argumentError' in value;

/** An ID argument with the right prefix, or an argument error. */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- branded ID type chosen by the caller
function idArg<T extends string>(
  args: Readonly<Record<string, unknown>>,
  key: string,
  prefix: string,
): T | ArgumentError {
  const value = args[key];
  if (typeof value !== 'string' || !value.startsWith(`${prefix}_`) || value.length > 100) {
    return { argumentError: `"${key}" must be an ID starting with "${prefix}_".` };
  }
  return value as T;
}

const noArgs: ToolSchema = { type: 'object', properties: {} };

const READ_TOOLS: readonly ReadTool[] = [
  {
    permission: 'employee.read',
    definition: {
      name: 'read_my_profile',
      description: 'Your own profile and the permissions you hold.',
      parameters: noArgs,
    },
    run: (reader) => reader.profile(),
  },
  {
    permission: 'task.read',
    definition: {
      name: 'read_my_tasks',
      description: 'Tasks assigned to you, open and finished.',
      parameters: noArgs,
    },
    run: (reader) => reader.myTasks(),
  },
  {
    permission: 'task.read',
    definition: {
      name: 'read_task',
      description: 'One task you may read.',
      parameters: { type: 'object', properties: { task_id: id('task') }, required: ['task_id'] },
    },
    run: (reader, args) => {
      const taskId = idArg<TaskId>(args, 'task_id', 'task');
      return isArgumentError(taskId) ? taskId : reader.task(taskId);
    },
  },
  {
    permission: 'task.read',
    definition: {
      name: 'read_task_dependencies',
      description:
        'What a task depends on: each dependency’s status, and its title where you may read it.',
      parameters: { type: 'object', properties: { task_id: id('task') }, required: ['task_id'] },
    },
    run: (reader, args) => {
      const taskId = idArg<TaskId>(args, 'task_id', 'task');
      return isArgumentError(taskId) ? taskId : reader.dependencies(taskId);
    },
  },
  {
    permission: 'project.read',
    definition: {
      name: 'list_projects',
      description: 'Projects you may read, newest first, with their status and brief.',
      parameters: noArgs,
    },
    run: (reader) => reader.projects(),
  },
  {
    permission: 'project.read',
    definition: {
      name: 'read_project',
      description: 'One project you may read: brief, objectives, requirements, status.',
      parameters: {
        type: 'object',
        properties: { project_id: id('project') },
        required: ['project_id'],
      },
    },
    run: (reader, args) => {
      const projectId = idArg<ProjectId>(args, 'project_id', 'prj');
      return isArgumentError(projectId) ? projectId : reader.project(projectId);
    },
  },
  {
    permission: 'project.read',
    definition: {
      name: 'list_project_tasks',
      description: 'The tasks of a project that you may read.',
      parameters: {
        type: 'object',
        properties: { project_id: id('project') },
        required: ['project_id'],
      },
    },
    run: (reader, args) => {
      const projectId = idArg<ProjectId>(args, 'project_id', 'prj');
      return isArgumentError(projectId) ? projectId : reader.projectTasks(projectId);
    },
  },
  {
    permission: 'employee.read',
    definition: {
      name: 'list_employees',
      description: 'Colleagues you may see, with role, department and skills.',
      parameters: noArgs,
    },
    run: (reader) => reader.employees(),
  },
  {
    permission: 'employee.read',
    definition: {
      name: 'read_employee',
      description: 'One colleague’s profile, if you may see it.',
      parameters: {
        type: 'object',
        properties: { employee_id: id('employee') },
        required: ['employee_id'],
      },
    },
    run: (reader, args) => {
      const employeeId = idArg<EmployeeId>(args, 'employee_id', 'emp');
      return isArgumentError(employeeId) ? employeeId : reader.employee(employeeId);
    },
  },
  {
    permission: 'meeting.read',
    definition: {
      name: 'read_meetings',
      description: 'Meetings you may see.',
      parameters: noArgs,
    },
    run: (reader) => reader.meetings(),
  },
  {
    permission: 'message.read',
    definition: {
      name: 'read_messages',
      description: 'Your conversation with the founder, oldest first.',
      parameters: noArgs,
    },
    run: (reader) => reader.messages(),
  },
];

const PRIORITY: ToolSchema = {
  type: 'string',
  enum: ['low', 'medium', 'high', 'critical'],
  description: 'Priority.',
};
const EXPLANATION: ToolSchema = string(
  'Why you propose this, in one or two sentences for the founder.',
);

interface ProposalTool {
  readonly permission: string;
  readonly action: ActionType;
  readonly definition: ToolDefinition;
  /** Builds the command input from the model's arguments (names mapped, unknowns dropped). */
  readonly input: (args: Readonly<Record<string, unknown>>) => Record<string, unknown>;
}

const pick = (args: Readonly<Record<string, unknown>>, keys: readonly string[]) =>
  Object.fromEntries(keys.filter((key) => args[key] !== undefined).map((key) => [key, args[key]]));

const PROPOSAL_TOOLS: readonly ProposalTool[] = [
  {
    permission: 'task.create',
    action: 'createTask',
    definition: {
      name: 'propose_create_task',
      description:
        'Propose creating a task. The company checks it; it may need the founder’s approval.',
      parameters: {
        type: 'object',
        properties: {
          projectId: id('project'),
          departmentId: string(
            'The owning department ID (dept_…), exactly as a task or colleague you read reports it (departmentId).',
          ),
          title: string('Short task title (up to 120 characters).'),
          description: string('What needs to be done.'),
          priority: PRIORITY,
          assigneeId: { ...id('employee'), nullable: true },
          deadline: { ...string('Due date YYYY-MM-DD.'), nullable: true },
          explanation: EXPLANATION,
        },
        required: ['projectId', 'departmentId', 'title', 'explanation'],
      },
    },
    input: (args) =>
      pick(args, [
        'projectId',
        'departmentId',
        'title',
        'description',
        'priority',
        'assigneeId',
        'deadline',
      ]),
  },
  {
    permission: 'task.edit',
    action: 'updateTask',
    definition: {
      name: 'propose_update_task',
      description: 'Propose editing a task’s title, description, priority or deadline.',
      parameters: {
        type: 'object',
        properties: {
          taskId: id('task'),
          title: string('New title.'),
          description: string('New description.'),
          priority: PRIORITY,
          deadline: { ...string('New due date YYYY-MM-DD.'), nullable: true },
          explanation: EXPLANATION,
        },
        required: ['taskId', 'explanation'],
      },
    },
    input: (args) => ({
      taskId: args.taskId,
      patch: pick(args, ['title', 'description', 'priority', 'deadline']),
    }),
  },
  {
    permission: 'task.change_status',
    action: 'changeTaskStatus',
    definition: {
      name: 'propose_change_task_status',
      description: 'Propose moving a task to another status.',
      parameters: {
        type: 'object',
        properties: {
          taskId: id('task'),
          status: {
            type: 'string',
            enum: ['todo', 'in_progress', 'in_review', 'blocked', 'done', 'cancelled'],
            description: 'The new status.',
          },
          reason: string('Why (required in practice for blocked or cancelled).'),
          explanation: EXPLANATION,
        },
        required: ['taskId', 'status', 'explanation'],
      },
    },
    input: (args) => pick(args, ['taskId', 'status', 'reason']),
  },
  {
    permission: 'task.assign',
    action: 'assignTask',
    definition: {
      name: 'propose_assign_task',
      description: 'Propose assigning a task to someone (or unassigning it with null).',
      parameters: {
        type: 'object',
        properties: {
          taskId: id('task'),
          assigneeId: { ...id('employee'), nullable: true },
          explanation: EXPLANATION,
        },
        required: ['taskId', 'assigneeId', 'explanation'],
      },
    },
    input: (args) => ({ taskId: args.taskId, assigneeId: args.assigneeId ?? null }),
  },
  {
    permission: 'task.delete',
    action: 'deleteTask',
    definition: {
      name: 'propose_delete_task',
      description: 'Propose deleting a task. Always needs the founder’s approval.',
      parameters: {
        type: 'object',
        properties: { taskId: id('task'), explanation: EXPLANATION },
        required: ['taskId', 'explanation'],
      },
    },
    input: (args) => ({ taskId: args.taskId }),
  },
];

/** The tools for an employee holding `permissions` ("permission:scope" strings). */
export function toolsFor(permissions: readonly string[]): ToolDefinition[] {
  const held = new Set(permissions.map((entry) => entry.split(':')[0]));
  return [
    ...READ_TOOLS.filter((tool) => held.has(tool.permission)).map((tool) => tool.definition),
    ...PROPOSAL_TOOLS.filter((tool) => held.has(tool.permission)).map((tool) => tool.definition),
  ];
}

export type ClassifiedCall =
  | { readonly kind: 'read'; readonly tool: ReadTool }
  | { readonly kind: 'proposal'; readonly tool: ProposalTool }
  | { readonly kind: 'unknown' };

export function classify(name: string): ClassifiedCall {
  const read = READ_TOOLS.find((tool) => tool.definition.name === name);
  if (read) return { kind: 'read', tool: read };
  const proposal = PROPOSAL_TOOLS.find((tool) => tool.definition.name === name);
  if (proposal) return { kind: 'proposal', tool: proposal };
  return { kind: 'unknown' };
}

/** What the model is told when a read is refused: never whether the thing exists. */
export const NOT_AVAILABLE = {
  error: 'not_available',
  message: 'This is not available to you: it does not exist, or you are not permitted to read it.',
} as const;

export type ReadOutcome =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly modelError: unknown; readonly founderReason: string };

/** Runs a read tool through the reader. The founder sees the real reason; the model does not. */
export function runRead(
  tool: ReadTool,
  reader: Reader,
  args: Readonly<Record<string, unknown>>,
): ReadOutcome {
  const result = tool.run(reader, args);
  if (isArgumentError(result)) {
    return {
      ok: false,
      modelError: { error: 'invalid_arguments', message: result.argumentError },
      founderReason: result.argumentError,
    };
  }
  if (!result.ok) {
    return { ok: false, modelError: NOT_AVAILABLE, founderReason: result.error.message };
  }
  return { ok: true, data: result.value };
}

/** Caps a JSON-safe value for the transcript. */
export function capForModel(value: unknown, maxChars = 6_000): unknown {
  const json = (JSON.stringify(value) as string | undefined) ?? 'null';
  if (json.length <= maxChars) return JSON.parse(json) as unknown;
  return { truncated: true, preview: json.slice(0, maxChars) };
}

/** One-line summary for the founder's step list. */
export function summarize(value: unknown, max = 160): string {
  if (Array.isArray(value)) return `${String(value.length)} item${value.length === 1 ? '' : 's'}`;
  const json = (JSON.stringify(value) as string | undefined) ?? '';
  return json.length > max ? `${json.slice(0, max - 1)}…` : json;
}

/** A stable key for an action: the same proposal in one run never runs twice. */
export function actionKey(type: string, input: unknown): string {
  const stable = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(stable)
      : typeof value === 'object' && value !== null
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, stable((value as Record<string, unknown>)[key])]),
          )
        : value;
  const text = `${type}:${JSON.stringify(stable(input))}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  }
  return (hash >>> 0).toString(36);
}
