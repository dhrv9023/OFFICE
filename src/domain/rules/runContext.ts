import type { ExecutionId, MeetingId, PlanId, ProjectId, RunId } from '../ids';
import type { Execution } from '../types/access';
import type { CoordinationPlan, PlanAssignment } from '../types/coordination';
import type { Meeting } from '../types/meeting';
import type { Department } from '../types/department';
import type { Employee } from '../types/employee';
import type { Project } from '../types/project';
import type { Run, RunLink } from '../types/run';
import type { Task } from '../types/task';
import type { WorkspaceState } from '../types/workspace';

/*
 * R7.5: the work a run belongs to, and how each relationship is known.
 *
 * Only stored IDs are followed: never names, titles, roles, times, who is selected
 * or what the employee does now. The chain is
 *
 *   run ─ employeeId ─────────────────→ employee              (direct)
 *   run ─ link.planId ────────────────→ plan                  (direct)
 *   run ─ link.assignmentId ──────────→ assignment, in it     (direct)
 *   assignment ─ taskId ──────────────→ task                  (derived)
 *   task ─ projectId, plan ─ projectId → project              (derived; they must agree)
 *   run ─ link.meetingId ─────────────→ meeting → its project (direct, then derived)
 *   run ─ retryOf ─ the run that submitted that action ─ its link → all of the above (derived)
 *
 * A record that is gone is "unavailable", and records that contradict each other are
 * "inconsistent" with every candidate listed. Nothing is ever chosen or guessed.
 */

export type Relation<T> =
  | {
      /** `direct`: the run names it. `derived`: reached through a linked record. */
      readonly quality: 'direct' | 'derived';
      readonly id: string;
      readonly record: T;
    }
  | {
      readonly quality: 'unavailable';
      /** The ID that leads nowhere, when there is one. */
      readonly id: string | null;
      /**
       * `not_linked`: the records say there is none. `missing`: named, but the record
       * is gone. `unknown`: the record that would name it is gone.
       */
      readonly reason: 'not_linked' | 'missing' | 'unknown';
    }
  | { readonly quality: 'inconsistent'; readonly ids: readonly string[] };

export interface RunContext {
  readonly employee: Relation<Employee>;
  readonly department: Department | null;
  readonly plan: Relation<CoordinationPlan>;
  readonly assignment: Relation<PlanAssignment>;
  readonly task: Relation<Task>;
  readonly project: Relation<Project>;
  readonly meeting: Relation<Meeting>;
  /** For a retry: the run whose failed action it retries, when that is recorded. */
  readonly retriedRunId: RunId | null;
}

export type ContextRecords = Pick<
  WorkspaceState,
  'employees' | 'departments' | 'plans' | 'tasks' | 'projects' | 'meetings'
>;

const NOT_LINKED = { quality: 'unavailable', id: null, reason: 'not_linked' } as const;
const UNKNOWN = { quality: 'unavailable', id: null, reason: 'unknown' } as const;
const missing = (id: string) => ({ quality: 'unavailable', id, reason: 'missing' }) as const;

function related<T>(quality: 'direct' | 'derived', id: string, matches: readonly T[]): Relation<T> {
  const [record] = matches;
  if (record === undefined) return missing(id);
  if (matches.length > 1) return { quality: 'inconsistent', ids: matches.map(() => id) };
  return { quality, id, record };
}

/** Where the link comes from: the run itself, or the run whose action it retries. */
function linkSource(
  run: Pick<Run, 'id' | 'link' | 'origin' | 'retryOf'>,
  runs: readonly Run[],
): {
  readonly link: RunLink | null;
  readonly quality: 'direct' | 'derived';
  /** A retry of an action no kept run submitted: what it was for is not known. */
  readonly unknown: boolean;
  readonly retriedRunId: RunId | null;
} {
  const direct = { quality: 'direct', unknown: false, retriedRunId: null } as const;
  if (run.link !== null || run.origin !== 'retry' || run.retryOf === null) {
    return { ...direct, link: run.link };
  }
  let first: RunId | null = null;
  let action: ExecutionId | null = run.retryOf;
  const visited = new Set<RunId>([run.id]);
  while (action !== null) {
    const submitted: ExecutionId = action;
    const source = runs.find(
      (other) =>
        !visited.has(other.id) &&
        other.steps.some((step) => step.kind === 'action' && step.executionId === submitted),
    );
    if (!source) break;
    visited.add(source.id);
    first ??= source.id;
    if (source.link !== null || source.origin !== 'retry') {
      return { link: source.link, quality: 'derived', unknown: false, retriedRunId: first };
    }
    action = source.retryOf; // a retry of a retry
  }
  return { link: null, quality: 'derived', unknown: true, retriedRunId: first };
}

/** The project two records name: it must be the same one. */
function projectOf(
  ids: readonly (ProjectId | null)[],
  known: boolean,
  state: ContextRecords,
): Relation<Project> {
  const named = [...new Set(ids.filter((id): id is ProjectId => id !== null))];
  if (named.length > 1) return { quality: 'inconsistent', ids: named };
  const [id] = named;
  if (id === undefined) return known ? NOT_LINKED : UNKNOWN;
  const project = state.projects[id];
  return related('derived', id, project ? [project] : []);
}

export function runContext(run: Run, state: ContextRecords, runs: readonly Run[]): RunContext {
  const found = state.employees[run.employeeId];
  const employee = related('direct', run.employeeId, found ? [found] : []);
  const base = {
    employee,
    department: found ? (state.departments[found.departmentId] ?? null) : null,
  };
  const { link, quality, unknown, retriedRunId } = linkSource(run, runs);
  const none = unknown ? UNKNOWN : NOT_LINKED;
  if (link === null) {
    return {
      ...base,
      plan: none,
      assignment: none,
      task: none,
      project: none,
      meeting: none,
      retriedRunId,
    };
  }
  if (link.kind === 'meeting_preparation') {
    const record = state.meetings[link.meetingId];
    return {
      ...base,
      plan: NOT_LINKED,
      assignment: NOT_LINKED,
      task: NOT_LINKED,
      meeting: related<Meeting>(
        quality,
        link.meetingId satisfies MeetingId,
        record ? [record] : [],
      ),
      project: projectOf([record?.projectId ?? null], record !== undefined, state),
      retriedRunId,
    };
  }
  const planId: PlanId = link.planId;
  const plan = related(
    quality,
    planId,
    state.plans.filter((item) => item.id === planId),
  );
  if (!('record' in plan)) {
    // Without the plan the assignment, its task and its project cannot be read.
    return {
      ...base,
      plan,
      assignment: { quality: 'unavailable', id: link.assignmentId, reason: 'unknown' },
      task: UNKNOWN,
      project: UNKNOWN,
      meeting: NOT_LINKED,
      retriedRunId,
    };
  }
  const assignment = related(
    quality,
    link.assignmentId,
    plan.record.assignments.filter((item) => item.id === link.assignmentId),
  );
  const taskId = 'record' in assignment ? assignment.record.taskId : undefined;
  const taskRecord = taskId ? state.tasks[taskId] : undefined;
  const task: Relation<Task> =
    taskId === undefined
      ? UNKNOWN
      : taskId === null
        ? NOT_LINKED
        : related('derived', taskId, taskRecord ? [taskRecord] : []);
  return {
    ...base,
    plan,
    assignment,
    task,
    project: projectOf([taskRecord?.projectId ?? null, plan.record.projectId], true, state),
    meeting: NOT_LINKED,
    retriedRunId,
  };
}

/**
 * The execution records of a run's own actions: those it submitted (the request ID
 * starts with the run's) and those its steps name. A retry's record is keyed by the
 * action it retries, so only its step leads to it.
 */
export function executionsOfRun(
  run: Pick<Run, 'id' | 'steps'>,
  executions: readonly Execution[],
): {
  readonly records: readonly Execution[];
  /** Named by a step, no longer kept. */ readonly missing: number;
} {
  const named = new Set(
    run.steps.flatMap((step) =>
      step.kind === 'action' && step.executionId !== null ? [step.executionId] : [],
    ),
  );
  const records = executions.filter(
    (execution) =>
      execution.action.type !== 'sendMessage' &&
      (execution.requestId.startsWith(`${run.id}:`) || named.has(execution.id)),
  );
  const kept = new Set(records.map((execution) => execution.id));
  return { records, missing: [...named].filter((id) => !kept.has(id)).length };
}
