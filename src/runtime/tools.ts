import type { Reader } from '@/commands';
import type { DomainResult } from '@/domain/errors';
import type { EmployeeId, ProjectId, TaskId } from '@/domain/ids';
import type { ActionType, Permission } from '@/domain/types';
import type { ToolDefinition, ToolSchema } from './provider';

/*
 * The tool registry (Phase 2.4; tools since Phase 2.1). The ONLY source of tools
 * an AI employee can call: a name not listed here is refused, whatever the model
 * says. Every call goes through the runtime's tool gateway, which, in order:
 * resolves the tool here → validates the arguments against its schema → checks
 * the plan (business actions only inside a running step that lists the tool) →
 * runs it through the identity-bound reader or gateway, which re-check the
 * employee's CURRENT permissions (and approval policy) on every call →
 * validates the output → records the step → returns a structured result.
 *
 *  - read: thin wrappers over the employee's scoped reader (commands/reads.ts).
 *  - action: proposals for the Phase 1.8 pipeline (commands/execution.ts), which
 *    authorizes, applies the approval policy, and runs the same command handlers
 *    the founder's UI uses. There is no other way for an agent to change data.
 *  - plan: the runtime's own bookkeeping (plans, steps, the final report). They
 *    change no business data and need no permission.
 *
 * Timeouts: every handler is a synchronous, in-memory operation on bounded data,
 * so a per-call timer could never interrupt one. Calls are bounded by count
 * (EXECUTION_POLICY.maxToolCalls) and every run by its time limit instead.
 */

export type ToolCategory = 'read' | 'action' | 'plan';
/** none: bookkeeping · low: reads data · business: may change business data. */
export type ToolRisk = 'none' | 'low' | 'business';
/**
 * never: no approval (reads, planning) · policy: the founder's per-employee
 * setting decides · always: the approval floor (TD-95) — always the founder.
 */
export type ApprovalRule = 'never' | 'policy' | 'always';

interface ToolBase {
  readonly definition: ToolDefinition;
  readonly category: ToolCategory;
  readonly risk: ToolRisk;
  /** The permission the employee must hold (null: none, for planning tools). */
  readonly permission: Permission | null;
  readonly changesBusinessState: boolean;
  readonly approval: ApprovalRule;
  /** What a successful result is checked to be before the model sees it. */
  readonly output: 'view' | 'execution' | 'plan';
}

export interface ReadTool extends ToolBase {
  readonly category: 'read';
  readonly run: (
    reader: Reader,
    args: Readonly<Record<string, unknown>>,
  ) => DomainResult<unknown> | ArgumentError;
}

export interface ProposalTool extends ToolBase {
  readonly category: 'action';
  readonly action: ActionType;
  /** Builds the command input from the model's arguments (names mapped, unknowns dropped). */
  readonly input: (args: Readonly<Record<string, unknown>>) => Record<string, unknown>;
}

export const PLAN_TOOL_NAMES = [
  'submit_plan',
  'begin_step',
  'complete_step',
  'fail_step',
  'skip_step',
  'submit_report',
] as const;
export type PlanToolName = (typeof PLAN_TOOL_NAMES)[number];

export interface PlanTool extends ToolBase {
  readonly category: 'plan';
  readonly name: PlanToolName;
}

export type RegisteredTool = ReadTool | ProposalTool | PlanTool;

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

const string = (description: string): ToolSchema => ({ type: 'string', description });
const id = (kind: string): ToolSchema =>
  string(`The ${kind} ID, exactly as a read tool returned it.`);
const list = (description: string): ToolSchema => ({
  type: 'array',
  description,
  items: { type: 'string' },
});
const noArgs: ToolSchema = { type: 'object', properties: {} };

const read = (
  permission: Permission,
  definition: ToolDefinition,
  run: ReadTool['run'],
): ReadTool => ({
  definition,
  category: 'read',
  risk: 'low',
  permission,
  changesBusinessState: false,
  approval: 'never',
  output: 'view',
  run,
});

const READ_TOOLS: readonly ReadTool[] = [
  read(
    'employee.read',
    {
      name: 'read_my_profile',
      description: 'Your own profile and the permissions you hold.',
      parameters: noArgs,
    },
    (reader) => reader.profile(),
  ),
  read(
    'task.read',
    {
      name: 'read_my_tasks',
      description: 'Tasks assigned to you, open and finished.',
      parameters: noArgs,
    },
    (reader) => reader.myTasks(),
  ),
  read(
    'task.read',
    {
      name: 'read_task',
      description: 'One task you may read.',
      parameters: { type: 'object', properties: { task_id: id('task') }, required: ['task_id'] },
    },
    (reader, args) => {
      const taskId = idArg<TaskId>(args, 'task_id', 'task');
      return isArgumentError(taskId) ? taskId : reader.task(taskId);
    },
  ),
  read(
    'task.read',
    {
      name: 'read_task_dependencies',
      description:
        'What a task depends on: each dependency’s status, and its title where you may read it.',
      parameters: { type: 'object', properties: { task_id: id('task') }, required: ['task_id'] },
    },
    (reader, args) => {
      const taskId = idArg<TaskId>(args, 'task_id', 'task');
      return isArgumentError(taskId) ? taskId : reader.dependencies(taskId);
    },
  ),
  read(
    'project.read',
    {
      name: 'list_projects',
      description: 'Projects you may read, newest first, with their status and brief.',
      parameters: noArgs,
    },
    (reader) => reader.projects(),
  ),
  read(
    'project.read',
    {
      name: 'read_project',
      description: 'One project you may read: brief, objectives, requirements, status.',
      parameters: {
        type: 'object',
        properties: { project_id: id('project') },
        required: ['project_id'],
      },
    },
    (reader, args) => {
      const projectId = idArg<ProjectId>(args, 'project_id', 'prj');
      return isArgumentError(projectId) ? projectId : reader.project(projectId);
    },
  ),
  read(
    'project.read',
    {
      name: 'list_project_tasks',
      description: 'The tasks of a project that you may read (an empty list means none).',
      parameters: {
        type: 'object',
        properties: { project_id: id('project') },
        required: ['project_id'],
      },
    },
    (reader, args) => {
      const projectId = idArg<ProjectId>(args, 'project_id', 'prj');
      return isArgumentError(projectId) ? projectId : reader.projectTasks(projectId);
    },
  ),
  read(
    'project.read',
    {
      name: 'read_project_activity',
      description:
        'A project’s recent history, newest first (at most 25 events; only events you may see).',
      parameters: {
        type: 'object',
        properties: { project_id: id('project') },
        required: ['project_id'],
      },
    },
    (reader, args) => {
      const projectId = idArg<ProjectId>(args, 'project_id', 'prj');
      return isArgumentError(projectId) ? projectId : reader.projectActivity(projectId);
    },
  ),
  read(
    'employee.read',
    {
      name: 'list_employees',
      description: 'Colleagues you may see, with role, department and skills.',
      parameters: noArgs,
    },
    (reader) => reader.employees(),
  ),
  read(
    'employee.read',
    {
      name: 'read_employee',
      description: 'One colleague’s profile, if you may see it.',
      parameters: {
        type: 'object',
        properties: { employee_id: id('employee') },
        required: ['employee_id'],
      },
    },
    (reader, args) => {
      const employeeId = idArg<EmployeeId>(args, 'employee_id', 'emp');
      return isArgumentError(employeeId) ? employeeId : reader.employee(employeeId);
    },
  ),
  read(
    'meeting.read',
    { name: 'read_meetings', description: 'Meetings you may see.', parameters: noArgs },
    (reader) => reader.meetings(),
  ),
  read(
    'message.read',
    {
      name: 'read_messages',
      description: 'Your conversation with the founder, oldest first.',
      parameters: noArgs,
    },
    (reader) => reader.messages(),
  ),
];

const PRIORITY: ToolSchema = {
  type: 'string',
  enum: ['low', 'medium', 'high', 'critical'],
  description: 'Priority.',
};
const EXPLANATION: ToolSchema = string(
  'Why you propose this, in one or two sentences for the founder.',
);

const pick = (args: Readonly<Record<string, unknown>>, keys: readonly string[]) =>
  Object.fromEntries(keys.filter((key) => args[key] !== undefined).map((key) => [key, args[key]]));

const proposal = (
  permission: Permission,
  action: ActionType,
  approval: ApprovalRule,
  definition: ToolDefinition,
  input: ProposalTool['input'],
): ProposalTool => ({
  definition,
  category: 'action',
  risk: 'business',
  permission,
  changesBusinessState: true,
  approval,
  output: 'execution',
  action,
  input,
});

const PROPOSAL_TOOLS: readonly ProposalTool[] = [
  proposal(
    'task.create',
    'createTask',
    'always',
    {
      name: 'propose_create_task',
      description: 'Propose creating a task. It always waits for the founder’s approval.',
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
    (args) =>
      pick(args, [
        'projectId',
        'departmentId',
        'title',
        'description',
        'priority',
        'assigneeId',
        'deadline',
      ]),
  ),
  proposal(
    'task.edit',
    'updateTask',
    'policy',
    {
      name: 'propose_update_task',
      description:
        'Propose editing a task’s title, description (e.g. adding notes), priority or deadline.',
      parameters: {
        type: 'object',
        properties: {
          taskId: id('task'),
          title: string('New title.'),
          description: string('New description (include the existing text to keep it).'),
          priority: PRIORITY,
          deadline: { ...string('New due date YYYY-MM-DD.'), nullable: true },
          explanation: EXPLANATION,
        },
        required: ['taskId', 'explanation'],
      },
    },
    (args) => ({
      taskId: args.taskId,
      patch: pick(args, ['title', 'description', 'priority', 'deadline']),
    }),
  ),
  proposal(
    'task.change_status',
    'changeTaskStatus',
    'policy',
    {
      name: 'propose_change_task_status',
      description:
        'Propose moving a task to another status. Done or cancelled always waits for the founder.',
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
    (args) => pick(args, ['taskId', 'status', 'reason']),
  ),
  proposal(
    'task.assign',
    'assignTask',
    'always',
    {
      name: 'propose_assign_task',
      description:
        'Propose assigning a task to someone (or unassigning it with null). Always waits for the founder.',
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
    (args) => ({ taskId: args.taskId, assigneeId: args.assigneeId ?? null }),
  ),
  proposal(
    'task.delete',
    'deleteTask',
    'always',
    {
      name: 'propose_delete_task',
      description: 'Propose deleting a task. Always waits for the founder.',
      parameters: {
        type: 'object',
        properties: { taskId: id('task'), explanation: EXPLANATION },
        required: ['taskId', 'explanation'],
      },
    },
    (args) => ({ taskId: args.taskId }),
  ),
  proposal(
    'project.edit',
    'updateProject',
    'always',
    {
      name: 'propose_update_project',
      description:
        'Propose updating a project’s details (not its status). Always waits for the founder.',
      parameters: {
        type: 'object',
        properties: {
          projectId: id('project'),
          description: string('New description.'),
          objectives: list('New list of objectives (replaces the existing list).'),
          requirements: list('New list of requirements (replaces the existing list).'),
          priority: PRIORITY,
          deadline: { ...string('New deadline YYYY-MM-DD.'), nullable: true },
          explanation: EXPLANATION,
        },
        required: ['projectId', 'explanation'],
      },
    },
    (args) => ({
      projectId: args.projectId,
      patch: pick(args, ['description', 'objectives', 'requirements', 'priority', 'deadline']),
    }),
  ),
];

const STEP_ID: ToolSchema = string('The step id from your plan.');
const planTool = (name: PlanToolName, description: string, parameters: ToolSchema): PlanTool => ({
  definition: { name, description, parameters },
  category: 'plan',
  risk: 'none',
  permission: null,
  changesBusinessState: false,
  approval: 'never',
  output: 'plan',
  name,
});

const PLAN_TOOLS: readonly PlanTool[] = [
  planTool(
    'submit_plan',
    'Submit your plan for the assignment, once, before you change anything. Each step lists the tools it will use and the steps it depends on.',
    {
      type: 'object',
      properties: {
        objective: string('What the assignment is meant to achieve, in one sentence.'),
        steps: {
          type: 'array',
          description: 'Ordered steps (at most 8).',
          items: {
            type: 'object',
            properties: {
              id: string('Short unique id, e.g. "s1".'),
              title: string('What the step does, in a few words.'),
              description: string('How, in a sentence or two.'),
              expected_output: string('What the step will produce.'),
              tools: list('Names of the tools this step will call (only tools you have).'),
              depends_on: list('Ids of steps that must be finished first.'),
            },
            required: ['id', 'title', 'tools'],
          },
        },
      },
      required: ['objective', 'steps'],
    },
  ),
  planTool(
    'begin_step',
    'Start a step of your plan (its dependencies must be finished). One step at a time.',
    { type: 'object', properties: { step_id: STEP_ID }, required: ['step_id'] },
  ),
  planTool(
    'complete_step',
    'Finish the running step, with what it produced. A step whose last action did not succeed is recorded as failed, not completed.',
    {
      type: 'object',
      properties: { step_id: STEP_ID, outcome: string('What the step produced, briefly.') },
      required: ['step_id', 'outcome'],
    },
  ),
  planTool('fail_step', 'Record that the running step could not be done, and why.', {
    type: 'object',
    properties: { step_id: STEP_ID, reason: string('Why it failed.') },
    required: ['step_id', 'reason'],
  }),
  planTool('skip_step', 'Decide not to do a step that has not started, and why.', {
    type: 'object',
    properties: { step_id: STEP_ID, reason: string('Why it is not needed or not possible.') },
    required: ['step_id', 'reason'],
  }),
  planTool(
    'submit_report',
    'Finish the assignment with your report. Close or skip your steps first. Report only confirmed outcomes.',
    {
      type: 'object',
      properties: {
        summary: string('What you did and what came of it, for the founder.'),
        findings: list('What you found, grounded in what you read.'),
        recommendations: list('What you recommend next.'),
        outstanding: list('What is still open or waiting.'),
      },
      required: ['summary'],
    },
  ),
];

/** Every registered tool. */
export const TOOL_REGISTRY: readonly RegisteredTool[] = [
  ...READ_TOOLS,
  ...PROPOSAL_TOOLS,
  ...PLAN_TOOLS,
];

const BY_NAME: ReadonlyMap<string, RegisteredTool> = new Map(
  TOOL_REGISTRY.map((tool) => [tool.definition.name, tool]),
);

/**
 * The registered tool behind a business action type, and what it requires (for
 * screens: read-only metadata).
 */
export function toolForAction(
  type: string,
): { readonly name: string; readonly permission: string | null; readonly approval: string } | null {
  const tool = TOOL_REGISTRY.find((item) => item.category === 'action' && item.action === type);
  return tool
    ? { name: tool.definition.name, permission: tool.permission, approval: tool.approval }
    : null;
}

/** The registered tool with this exact name, or undefined (never a guess). */
export const resolveTool = (name: string): RegisteredTool | undefined => BY_NAME.get(name);

/**
 * The business and read tools an employee holding `permissions` ("permission:scope"
 * strings) may call, plus the planning tools when `planning` (assignments).
 */
export function toolsFor(
  permissions: readonly string[],
  options: { planning?: boolean } = {},
): ToolDefinition[] {
  const held = new Set(permissions.map((entry) => entry.split(':')[0]));
  const allowed = TOOL_REGISTRY.filter((tool) =>
    tool.category === 'plan'
      ? options.planning === true
      : tool.permission !== null && held.has(tool.permission),
  );
  // On an assignment the planning tools come first: the plan is the first thing
  // the model must produce, and small models favour the top of the list (Phase 2.5).
  return [
    ...allowed.filter((tool) => tool.category === 'plan'),
    ...allowed.filter((tool) => tool.category !== 'plan'),
  ].map((tool) => tool.definition);
}

/** What the model is told when a read is refused: never whether the thing exists. */
export const NOT_AVAILABLE = {
  error: 'not_available',
  message: 'This is not available to you: it does not exist, or you are not permitted to read it.',
} as const;

export type ReadOutcome =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly modelError: unknown; readonly founderReason: string };

/**
 * Runs a read tool through the reader and validates its output. The founder sees
 * the real reason for a refusal; the model does not. A handler that throws, or
 * returns something that is not plain data, is a tool failure (never a success).
 */
export function runRead(
  tool: ReadTool,
  reader: Reader,
  args: Readonly<Record<string, unknown>>,
): ReadOutcome {
  let result: ReturnType<ReadTool['run']>;
  try {
    result = tool.run(reader, args);
  } catch {
    return {
      ok: false,
      modelError: { error: 'tool_failed', message: 'The tool failed. Nothing was changed.' },
      founderReason: 'The read tool failed unexpectedly.',
    };
  }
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
  if (!isPlainData(result.value)) {
    return {
      ok: false,
      modelError: { error: 'invalid_output', message: 'The tool returned no usable data.' },
      founderReason: 'The read tool returned something that is not plain data.',
    };
  }
  return { ok: true, data: result.value };
}

/** An object or list made only of JSON values (what a read may return). */
function isPlainData(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  try {
    return (JSON.stringify(value) as string | undefined) !== undefined;
  } catch {
    return false;
  }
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
