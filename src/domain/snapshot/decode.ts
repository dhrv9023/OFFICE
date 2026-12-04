import { validationError, type DomainError } from '../errors';
import { ID_PREFIXES, type EntityId, type EntityKind, type Id } from '../ids';
import { err, ok, type Result } from '../result';
import { validateDeadline } from '../rules/validation';
import type { WorkspaceRecords } from '../rules/workspaceIntegrity';
import {
  ACCESS_STATUSES,
  ACTION_TYPES,
  APPROVAL_STATUSES,
  EXECUTION_STATUSES,
  GRANT_SCOPES,
  PERMISSION_NAMES,
  type AccessProfile,
  type ActionTarget,
  type ApprovalRequest,
  type Execution,
  type Grant,
  type RequestedAction,
} from '../types/access';
import { ACTIVITY_EVENT_TYPES, type ActivityEvent } from '../types/activity';
import type { AgentConfig } from '../types/agentConfig';
import type { Message } from '../types/message';
import {
  RUN_ORIGINS,
  RUN_STATUSES,
  RUN_STEP_KINDS,
  RUN_STEP_STATUSES,
  type ModelMessage,
  type Run,
  type RunLink,
  type RunStep,
  PLAN_STEP_STATUSES,
  DELIVERABLE_STATUSES,
  type PlanStep,
  type ExecutionPlan,
  type Deliverable,
  type DeliverableAction,
} from '../types/run';
import type { WorkspaceSettings } from '../types/settings';
import type { ActorId } from '../types/actor';
import type { Department } from '../types/department';
import type { Employee } from '../types/employee';
import { ORGANIZATION_STATUSES, type Organization } from '../types/organization';
import { MEETING_STATUSES, type Meeting, type MeetingDecision } from '../types/meeting';
import {
  PLAN_STATUSES,
  type CoordinationPlan,
  type PlanAssignment,
  type PlanAuthor,
} from '../types/coordination';
import { NOTIFICATION_TYPES, type Notification } from '../types/notification';
import { PRIORITIES } from '../types/priority';
import { PROJECT_CATEGORIES, PROJECT_STATUSES, type Project } from '../types/project';
import { TASK_STATUSES, type Task } from '../types/task';

/*
 * Structural decoding of untrusted data (a saved database record or an import file)
 * into typed entity records. This checks SHAPE only — every field present with the
 * right type and a legal enum value. Relationships and business invariants are
 * checked afterwards by `buildWorkspace`.
 *
 * Properties that are not part of an entity are dropped, so nothing unexpected can
 * ride along into the application state.
 */

interface Issue {
  readonly path: string;
  readonly message: string;
}

/** Marks a value that failed to decode (distinct from every legal value, including null). */
const INVALID = Symbol('invalid');
type Invalid = typeof INVALID;

/** Returns the decoded value, or INVALID after recording why it is not acceptable. */
type Decoder<T> = (value: unknown, path: string, issues: Issue[]) => T | Invalid;

function fail(issues: Issue[], path: string, message: string): Invalid {
  issues.push({ path, message });
  return INVALID;
}

const text: Decoder<string> = (value, path, issues) =>
  typeof value === 'string' ? value : fail(issues, path, 'must be text');

const flag: Decoder<boolean> = (value, path, issues) =>
  typeof value === 'boolean' ? value : fail(issues, path, 'must be true or false');

const timestamp: Decoder<string> = (value, path, issues) =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value))
    ? value
    : fail(issues, path, 'must be a date-time such as 2026-01-31T09:00:00.000Z');

function isId<K extends EntityKind>(kind: K, value: unknown): value is Id<K> {
  const prefix = `${ID_PREFIXES[kind]}_`;
  return typeof value === 'string' && value.startsWith(prefix) && value.length > prefix.length;
}

const id =
  <K extends EntityKind>(kind: K): Decoder<Id<K>> =>
  (value, path, issues) =>
    isId(kind, value)
      ? value
      : fail(issues, path, `must be a ${kind} ID starting with "${ID_PREFIXES[kind]}_"`);

const oneOf =
  <T extends string>(options: readonly T[]): Decoder<T> =>
  (value, path, issues) =>
    options.find((option) => option === value) ??
    fail(issues, path, `must be one of: ${options.join(', ')}`);

const nullable =
  <T>(decoder: Decoder<T>): Decoder<T | null> =>
  (value, path, issues) =>
    value === null ? null : decoder(value, path, issues);

const list =
  <T>(decoder: Decoder<T>): Decoder<T[]> =>
  (value, path, issues) => {
    if (!Array.isArray(value)) return fail(issues, path, 'must be a list');
    const items: T[] = [];
    let valid = true;
    const entries = value as unknown[];
    for (let index = 0; index < entries.length; index++) {
      const item = decoder(entries[index], `${path}[${index}]`, issues);
      if (item === INVALID) valid = false;
      else items.push(item);
    }
    return valid ? items : INVALID;
  };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A field added after records were first written (Phase 2.6): a record written
 * before it existed has no such key and gets `fallback`; a present value must
 * still be valid. Used instead of a schema bump for purely additive fields.
 */
const ADDED_FIELD = Symbol('added');
type AddedField<T> = Decoder<T> & { readonly [ADDED_FIELD]: T };
const added = <T>(decoder: Decoder<T>, fallback: T): AddedField<T> =>
  Object.assign<Decoder<T>, { [ADDED_FIELD]: T }>(
    (value, path, issues) => decoder(value, path, issues),
    { [ADDED_FIELD]: fallback },
  );

const shape =
  <T extends object>(fields: { readonly [K in keyof T]-?: Decoder<T[K]> }): Decoder<T> =>
  (value, path, issues) => {
    if (!isPlainObject(value)) return fail(issues, path, 'must be an object');
    const result: Record<string, unknown> = {};
    let valid = true;
    for (const key of Object.keys(fields) as (keyof T & string)[]) {
      const field = fields[key] as Decoder<T[typeof key]> & { [ADDED_FIELD]?: unknown };
      if (!(key in value) && ADDED_FIELD in field) {
        result[key] = field[ADDED_FIELD];
        continue;
      }
      if (!(key in value)) {
        fail(issues, `${path}.${key}`, 'is missing');
        valid = false;
        continue;
      }
      const decoded = fields[key](value[key], `${path}.${key}`, issues);
      if (decoded === INVALID) valid = false;
      else result[key] = decoded;
    }
    return valid ? (result as T) : INVALID;
  };

const actorId: Decoder<ActorId> = (value, path, issues) =>
  value === 'user' || value === 'system' || isId('employee', value)
    ? value
    : fail(issues, path, 'must be "user", "system" or an employee ID');

const entityId: Decoder<EntityId> = (value, path, issues) =>
  isId('department', value) ||
  isId('employee', value) ||
  isId('project', value) ||
  isId('task', value) ||
  isId('approval', value) ||
  isId('meeting', value) ||
  isId('run', value) ||
  isId('plan', value)
    ? value
    : fail(
        issues,
        path,
        'must be a department, employee, project, task, approval, meeting, run or plan ID',
      );

const deadline: Decoder<string | null> = (value, path, issues) => {
  const result = validateDeadline(value);
  return result.ok ? result.value : fail(issues, path, 'must be a date like 2026-12-31, or null');
};

const department = shape<Department>({
  id: id('department'),
  name: text,
  description: text,
  color: text,
  roomId: id('room'),
  objective: text,
  leadId: nullable(id('employee')),
});

const employee = shape<Employee>({
  id: id('employee'),
  name: text,
  role: text,
  departmentId: id('department'),
  description: text,
  skills: list(text),
  currentTaskId: nullable(id('task')),
  deskId: id('desk'),
  avatarId: text,
  createdAt: timestamp,
});

const project = shape<Project>({
  id: id('project'),
  name: text,
  description: text,
  category: oneOf(PROJECT_CATEGORIES),
  objectives: list(text),
  requirements: list(text),
  priority: oneOf(PRIORITIES),
  status: oneOf(PROJECT_STATUSES),
  deadline,
  createdAt: timestamp,
  updatedAt: timestamp,
});

const task = shape<Task>({
  id: id('task'),
  projectId: id('project'),
  departmentId: id('department'),
  assigneeId: nullable(id('employee')),
  title: text,
  description: text,
  priority: oneOf(PRIORITIES),
  status: oneOf(TASK_STATUSES),
  dependencies: list(id('task')),
  deadline,
  blockedReason: nullable(text),
  createdAt: timestamp,
  updatedAt: timestamp,
});

const durationMinutes: Decoder<number> = (value, path, issues) =>
  typeof value === 'number' && Number.isInteger(value)
    ? value
    : fail(issues, path, 'must be a whole number of minutes');

const meeting = shape<Meeting>({
  id: id('meeting'),
  title: text,
  agenda: text,
  roomId: id('room'),
  participantIds: list(id('employee')),
  startsAt: nullable(text),
  durationMinutes: nullable(durationMinutes),
  projectId: nullable(id('project')),
  status: oneOf(MEETING_STATUSES),
  notes: text,
  objective: text,
  decisions: list(shape<MeetingDecision>({ id: text, text, recordedAt: timestamp })),
  followUpTaskIds: list(id('task')),
  createdAt: timestamp,
  updatedAt: timestamp,
});

const activityEvent = shape<ActivityEvent>({
  id: id('activity'),
  actorId,
  eventType: oneOf(ACTIVITY_EVENT_TYPES),
  description: text,
  projectId: nullable(id('project')),
  taskId: nullable(id('task')),
  employeeId: nullable(id('employee')),
  meetingId: nullable(id('meeting')),
  timestamp,
});

const notification = shape<Notification>({
  id: id('notification'),
  title: text,
  message: text,
  type: oneOf(NOTIFICATION_TYPES),
  relatedEntityId: nullable(entityId),
  isRead: flag,
  key: nullable(text),
  dismissed: flag,
  createdAt: timestamp,
});

const grant = shape<Grant>({
  permission: oneOf(PERMISSION_NAMES),
  scope: oneOf(GRANT_SCOPES),
  requiresApproval: flag,
});

const accessProfile = shape<AccessProfile>({
  employeeId: id('employee'),
  status: oneOf(ACCESS_STATUSES),
  grants: list(grant),
  updatedAt: timestamp,
});

const targetTypes = ['project', 'task', 'employee', 'meeting', 'workspace'] as const;
const actionTarget = shape<ActionTarget>({
  type: oneOf(targetTypes),
  id: nullable(text),
  label: text,
  version: text,
});

/** Action inputs are plain JSON written by the app; kept as they are. */
const json: Decoder<unknown> = (value) => value;

const requestedAction = shape<RequestedAction>({
  type: oneOf(ACTION_TYPES),
  input: json,
});

const approvalRequest = shape<ApprovalRequest>({
  id: id('approval'),
  executionId: id('execution'),
  requesterId: id('employee'),
  action: requestedAction,
  target: actionTarget,
  summary: text,
  reason: text,
  policyReason: text,
  status: oneOf(APPROVAL_STATUSES),
  createdAt: timestamp,
  expiresAt: timestamp,
  decidedAt: nullable(timestamp),
  decidedBy: nullable(actorId),
  decisionNote: text,
});

const executionError = shape<{ code: string; message: string }>({ code: text, message: text });

const execution = shape<Execution>({
  id: id('execution'),
  requestId: text,
  actorId: id('employee'),
  action: requestedAction,
  target: actionTarget,
  summary: text,
  status: oneOf(EXECUTION_STATUSES),
  approvalId: nullable(id('approval')),
  retryOf: nullable(id('execution')),
  requestedAt: timestamp,
  completedAt: nullable(timestamp),
  result: text,
  error: nullable(executionError),
});

const finite: Decoder<number> = (value, path, issues) =>
  typeof value === 'number' && Number.isFinite(value)
    ? value
    : fail(issues, path, 'must be a number');

/** Known fields only: anything else (a stray key, a credential) is dropped on load. */
const agentConfig = shape<AgentConfig>({
  employeeId: id('employee'),
  configVersion: finite,
  provider: nullable(text),
  model: text,
  systemInstructions: text,
  objective: added(text, ''),
  responsibilities: added(list(text), []),
  workingStyle: added(text, ''),
  maxOpenAssignments: finite,
  timeoutMs: finite,
  maxIterations: finite,
  maxTokens: finite,
  maxCostUsd: nullable(finite),
  updatedAt: timestamp,
});

const message = shape<Message>({
  id: id('message'),
  from: actorId,
  to: actorId,
  body: text,
  createdAt: timestamp,
});

const count: Decoder<number> = (value, path, issues) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : fail(issues, path, 'must be a whole number, zero or more');

const runStep = shape<RunStep>({
  at: timestamp,
  kind: oneOf(RUN_STEP_KINDS),
  name: text,
  input: text,
  outcome: text,
  status: oneOf(RUN_STEP_STATUSES),
  executionId: nullable(id('execution')),
});

/** A transcript entry: checked by role; tool data and provider echoes stay opaque JSON. */
const transcriptEntry: Decoder<ModelMessage> = (value, path, issues) => {
  if (!isPlainObject(value)) return fail(issues, path, 'must be an object');
  if (value.role === 'user' && typeof value.content === 'string') {
    return { role: 'user', content: value.content };
  }
  if (
    value.role === 'assistant' &&
    typeof value.content === 'string' &&
    Array.isArray(value.calls)
  ) {
    const calls = (value.calls as unknown[]).every(
      (call) =>
        isPlainObject(call) &&
        typeof call.id === 'string' &&
        typeof call.name === 'string' &&
        isPlainObject(call.args),
    );
    return calls
      ? (value as unknown as ModelMessage)
      : fail(issues, `${path}.calls`, 'must be a list of calls with id, name and args');
  }
  if (value.role === 'tool' && Array.isArray(value.results)) {
    const results = (value.results as unknown[]).every(
      (result) =>
        isPlainObject(result) &&
        typeof result.callId === 'string' &&
        typeof result.name === 'string',
    );
    return results
      ? (value as unknown as ModelMessage)
      : fail(issues, `${path}.results`, 'must be a list of tool results');
  }
  return fail(issues, path, 'must be a user, assistant or tool turn');
};

/* Phase 2.4: plans and deliverables, kept on their run. */
const planStep = shape<PlanStep>({
  id: text,
  title: text,
  description: text,
  expectedOutput: text,
  tools: list(text),
  dependsOn: list(text),
  risk: oneOf(['read_only', 'business_change'] as const),
  needsApproval: flag,
  status: oneOf(PLAN_STEP_STATUSES),
  toolCalls: count,
  failures: count,
  executionIds: list(id('execution')),
  outcome: text,
  startedAt: nullable(timestamp),
  endedAt: nullable(timestamp),
});

const plan = shape<ExecutionPlan>({
  objective: text,
  steps: list(planStep),
  createdAt: timestamp,
  updatedAt: timestamp,
});

const deliverable = shape<Deliverable>({
  objective: text,
  summary: text,
  findings: list(text),
  recommendations: list(text),
  outstanding: list(text),
  completedSteps: list(
    shape<Deliverable['completedSteps'][number]>({ stepId: text, title: text, outcome: text }),
  ),
  failedSteps: list(
    shape<Deliverable['failedSteps'][number]>({ stepId: text, title: text, reason: text }),
  ),
  actions: list(
    shape<DeliverableAction>({
      executionId: id('execution'),
      action: text,
      summary: text,
      status: oneOf(EXECUTION_STATUSES),
      entityIds: list(text),
      stepId: nullable(text),
    }),
  ),
  entityIds: list(text),
  status: oneOf(DELIVERABLE_STATUSES),
  author: oneOf(['employee', 'runtime'] as const),
  createdAt: timestamp,
});

/** Phase 2.7: what a run was started for. */
const runLink: Decoder<RunLink> = (value, path, issues) => {
  if (isPlainObject(value) && value.kind === 'assignment') {
    return shape<Extract<RunLink, { kind: 'assignment' }>>({
      kind: oneOf(['assignment'] as const),
      planId: id('plan'),
      assignmentId: text,
    })(value, path, issues);
  }
  if (isPlainObject(value) && value.kind === 'meeting_preparation') {
    return shape<Extract<RunLink, { kind: 'meeting_preparation' }>>({
      kind: oneOf(['meeting_preparation'] as const),
      meetingId: id('meeting'),
      employeeId: id('employee'),
    })(value, path, issues);
  }
  return fail(issues, path, 'must be an assignment or meeting-preparation link');
};

const planAssignment = shape<PlanAssignment>({
  id: text,
  title: text,
  instructions: text,
  employeeId: id('employee'),
  departmentId: id('department'),
  priority: oneOf(PRIORITIES),
  deadline,
  dependsOn: list(text),
  taskId: nullable(id('task')),
});

const planAuthor: Decoder<PlanAuthor> = (value, path, issues) => {
  if (isPlainObject(value) && value.kind === 'founder') return { kind: 'founder' };
  return shape<Extract<PlanAuthor, { kind: 'coordinator' }>>({
    kind: oneOf(['coordinator'] as const),
    employeeId: id('employee'),
    providerId: text,
    model: text,
  })(value, path, issues);
};

const coordinationPlan = shape<CoordinationPlan>({
  id: id('plan'),
  objective: text,
  instructions: text,
  projectId: nullable(id('project')),
  status: oneOf(PLAN_STATUSES),
  author: planAuthor,
  assignments: list(planAssignment),
  createdAt: timestamp,
  updatedAt: timestamp,
  launchedAt: nullable(timestamp),
  endedAt: nullable(timestamp),
});

const run = shape<Run>({
  id: id('run'),
  employeeId: id('employee'),
  origin: oneOf(RUN_ORIGINS),
  instruction: text,
  messageId: nullable(id('message')),
  retryOf: nullable(id('execution')),
  continuesRunId: added(nullable(id('run')), null),
  link: added(nullable(runLink), null),
  status: oneOf(RUN_STATUSES),
  providerId: nullable(text),
  model: text,
  startedAt: timestamp,
  updatedAt: timestamp,
  endedAt: nullable(timestamp),
  iterations: count,
  activeMs: count,
  usage: shape<Run['usage']>({
    inputTokens: count,
    outputTokens: count,
    costUsd: nullable(finite),
  }),
  steps: list(runStep),
  pendingExecutionIds: list(id('execution')),
  result: text,
  error: nullable(executionError),
  transcript: list(transcriptEntry),
  plan: nullable(plan),
  deliverable: nullable(deliverable),
  toolCalls: count,
});

const settings = shape<WorkspaceSettings>({ approvalExpiryMinutes: finite });

const organization = shape<Organization>({
  id: id('organization'),
  name: text,
  slug: text,
  status: oneOf(ORGANIZATION_STATUSES),
  createdAt: timestamp,
});

const workspaceRecords = shape<WorkspaceRecords>({
  organization,
  departments: list(department),
  employees: list(employee),
  projects: list(project),
  tasks: list(task),
  meetings: list(meeting),
  activity: list(activityEvent),
  notifications: list(notification),
  accessProfiles: list(accessProfile),
  approvals: list(approvalRequest),
  executions: list(execution),
  agentConfigs: list(agentConfig),
  messages: list(message),
  plans: list(coordinationPlan),
  settings,
});

/**
 * Decodes a list of run records (Phase 2.3: an export's `runs`, runs embedded in
 * an older workspace record, or records read from the run store). On failure,
 * returns every structural problem with its path (e.g. `runs[3].status`).
 */
export function decodeRuns(value: unknown, path = 'runs'): Result<Run[], DomainError[]> {
  const issues: Issue[] = [];
  const runs = list(run)(value, path, issues);
  if (runs === INVALID) {
    return err(
      issues.map((issue) => validationError(issue.path, `${issue.path} ${issue.message}.`)),
    );
  }
  return ok([...runs]);
}

/** Decodes one stored run record (the run store; unknown properties such as `version` dropped). */
export function decodeRun(value: unknown, path = 'run'): Result<Run, DomainError[]> {
  const issues: Issue[] = [];
  const decoded = run(value, path, issues);
  if (decoded === INVALID) {
    return err(
      issues.map((issue) => validationError(issue.path, `${issue.path} ${issue.message}.`)),
    );
  }
  return ok(decoded);
}

/**
 * Decodes the `workspace` payload of a snapshot. On failure, returns EVERY
 * structural problem found, each with the path of the offending value
 * (e.g. `workspace.tasks[3].status`).
 */
export function decodeWorkspaceRecords(value: unknown): Result<WorkspaceRecords, DomainError[]> {
  const issues: Issue[] = [];
  const records = workspaceRecords(value, 'workspace', issues);
  if (records === INVALID) {
    return err(
      issues.map((issue) => validationError(issue.path, `${issue.path} ${issue.message}.`)),
    );
  }
  return ok(records);
}
