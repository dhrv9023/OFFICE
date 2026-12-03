import { conflict, validationError, type DomainResult } from '../errors';
import { err, ok, type Result } from '../result';
import {
  EXECUTION_POLICY,
  isTerminalStepStatus,
  PLAN_STEP_STATUSES,
  PLAN_STEP_TRANSITIONS,
  type DeliverableAction,
  type DeliverableStatus,
  type ExecutionPlan,
  type PlanStep,
  type PlanStepStatus,
  type RunStatus,
} from '../types/run';

/*
 * Execution plans (Phase 2.4): a small deterministic state machine, no workflow
 * engine. The model proposes a plan; these rules decide whether it is acceptable,
 * how its steps move, and what the plan's status is. Nothing here trusts the
 * model's own claims about progress.
 */

/** What the runtime knows about a tool when checking a plan that names it. */
export interface PlanToolInfo {
  /** True when calling it can change business data (a proposal). */
  readonly changesBusinessState: boolean;
  /** True when the employee's action through it will wait for the founder. */
  readonly needsApproval: boolean;
}

const STEP_ID = /^[A-Za-z0-9_-]{1,24}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const textOf = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() !== '' && value.length <= max ? value.trim() : null;

/** IDs of steps that lie on a dependency cycle (empty when there is none). */
export function findCycle(steps: readonly Pick<PlanStep, 'id' | 'dependsOn'>[]): string[] {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const state = new Map<string, 'visiting' | 'done'>();
  const path: string[] = [];
  const visit = (id: string): string[] | null => {
    if (state.get(id) === 'done') return null;
    if (state.get(id) === 'visiting') return path.slice(path.indexOf(id));
    state.set(id, 'visiting');
    path.push(id);
    for (const next of byId.get(id)?.dependsOn ?? []) {
      if (next === id) continue; // a self-dependency is reported on its own
      const cycle = visit(next);
      if (cycle) return cycle;
    }
    path.pop();
    state.set(id, 'done');
    return null;
  };
  for (const step of steps) {
    const cycle = visit(step.id);
    if (cycle) return cycle;
  }
  return [];
}

/**
 * Checks a plan the model submitted and builds the stored plan, or lists every
 * problem (so the model can be told exactly what to fix). `tools` are the tools
 * the employee may use right now; a step naming anything else is refused.
 */
export function validatePlanDraft(
  raw: unknown,
  tools: ReadonlyMap<string, PlanToolInfo>,
  now: string,
): Result<ExecutionPlan, string[]> {
  const problems: string[] = [];
  const P = EXECUTION_POLICY;
  if (!isRecord(raw)) return err(['The plan must be an object with "objective" and "steps".']);
  const objective = textOf(raw.objective, P.objective);
  if (!objective) problems.push(`"objective" must be text of 1–${String(P.objective)} characters.`);
  const rawSteps = raw.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    return err([...problems, '"steps" must be a non-empty list.']);
  }
  if (rawSteps.length > P.maxPlanSteps) {
    problems.push(
      `A plan has at most ${String(P.maxPlanSteps)} steps (got ${String(rawSteps.length)}).`,
    );
  }
  const steps: PlanStep[] = [];
  const seen = new Set<string>();
  rawSteps.slice(0, P.maxPlanSteps).forEach((item, index) => {
    const where = `Step ${String(index + 1)}`;
    if (!isRecord(item)) {
      problems.push(`${where} must be an object.`);
      return;
    }
    const id = typeof item.id === 'string' && STEP_ID.test(item.id) ? item.id : null;
    if (!id) problems.push(`${where}: "id" must be 1–24 letters, digits, "-" or "_".`);
    else if (seen.has(id)) problems.push(`${where}: the id "${id}" is used twice.`);
    else seen.add(id);
    const title = textOf(item.title, P.stepTitle);
    if (!title)
      problems.push(`${where}: "title" must be text of 1–${String(P.stepTitle)} characters.`);
    const description = typeof item.description === 'string' ? item.description.trim() : '';
    const expected = typeof item.expected_output === 'string' ? item.expected_output.trim() : '';
    if (description.length > P.stepText || expected.length > P.stepText) {
      problems.push(
        `${where}: "description" and "expected_output" are limited to ${String(P.stepText)} characters.`,
      );
    }
    const toolNames = Array.isArray(item.tools) ? item.tools : [];
    if (!toolNames.every((name) => typeof name === 'string')) {
      problems.push(`${where}: "tools" must be a list of tool names.`);
    }
    if (toolNames.length > P.maxStepTools) {
      problems.push(`${where}: a step may use at most ${String(P.maxStepTools)} tools.`);
    }
    const names = [
      ...new Set(toolNames.filter((name): name is string => typeof name === 'string')),
    ];
    for (const name of names) {
      if (!tools.has(name)) {
        problems.push(
          `${where}: "${name}" is not a tool you can use. Use only the tools you were given.`,
        );
      }
    }
    const dependsOn = Array.isArray(item.depends_on) ? item.depends_on : [];
    if (!dependsOn.every((dep) => typeof dep === 'string')) {
      problems.push(`${where}: "depends_on" must be a list of step ids.`);
    }
    if (dependsOn.length > P.maxStepDependencies) {
      problems.push(`${where}: at most ${String(P.maxStepDependencies)} dependencies.`);
    }
    const known = names.filter((name) => tools.has(name));
    steps.push({
      id: id ?? `invalid-${String(index)}`,
      title: title ?? '',
      description: description.slice(0, P.stepText),
      expectedOutput: expected.slice(0, P.stepText),
      tools: known,
      dependsOn: [...new Set(dependsOn.filter((dep): dep is string => typeof dep === 'string'))],
      risk: known.some((name) => tools.get(name)?.changesBusinessState)
        ? 'business_change'
        : 'read_only',
      needsApproval: known.some((name) => tools.get(name)?.needsApproval === true),
      status: 'pending',
      toolCalls: 0,
      failures: 0,
      executionIds: [],
      outcome: '',
      startedAt: null,
      endedAt: null,
    });
  });
  const ids = new Set(steps.map((step) => step.id));
  for (const step of steps) {
    for (const dep of step.dependsOn) {
      if (dep === step.id) problems.push(`Step "${step.id}" depends on itself.`);
      else if (!ids.has(dep))
        problems.push(`Step "${step.id}" depends on "${dep}", which is not in the plan.`);
    }
  }
  const cycle = findCycle(steps);
  if (cycle.length > 0)
    problems.push(`The steps ${cycle.join(' → ')} depend on each other in a cycle.`);
  if (problems.length > 0 || !objective) return err(problems);
  return ok(refreshReadiness({ objective, steps, createdAt: now, updatedAt: now }));
}

/** Pending steps whose dependencies are all finished (completed or skipped) become ready. */
export function refreshReadiness(plan: ExecutionPlan): ExecutionPlan {
  const byId = new Map(plan.steps.map((step) => [step.id, step]));
  const steps = plan.steps.map((step) => {
    if (step.status !== 'pending') return step;
    const satisfied = step.dependsOn.every((dep) => {
      const status = byId.get(dep)?.status;
      return status === 'completed' || status === 'skipped';
    });
    return satisfied ? { ...step, status: 'ready' as const } : step;
  });
  return steps.some((step, index) => step !== plan.steps[index]) ? { ...plan, steps } : plan;
}

/** Moves one step, refusing anything the lifecycle table does not allow. */
export function moveStep(
  plan: ExecutionPlan,
  stepId: string,
  to: PlanStepStatus,
  changes: Partial<PlanStep>,
  now: string,
): DomainResult<ExecutionPlan> {
  const step = plan.steps.find((item) => item.id === stepId);
  if (!step) return err(validationError('step', `There is no step "${stepId}" in the plan.`));
  if (step.status !== to && !PLAN_STEP_TRANSITIONS[step.status].includes(to)) {
    return err(
      conflict(
        'step_transition',
        `Step "${stepId}" is ${step.status.replace('_', ' ')}; it cannot become ${to.replace('_', ' ')}.`,
      ),
    );
  }
  const terminal = isTerminalStepStatus(to);
  const next: PlanStep = {
    ...step,
    ...changes,
    status: to,
    startedAt: step.startedAt ?? (to === 'running' ? now : null),
    endedAt: terminal ? (step.endedAt ?? now) : null,
  };
  return ok(
    refreshReadiness({
      ...plan,
      steps: plan.steps.map((item) => (item.id === stepId ? next : item)),
      updatedAt: now,
    }),
  );
}

/** The step currently being worked on (running or waiting for the founder), if any. */
export const activeStep = (plan: ExecutionPlan | null): PlanStep | undefined =>
  plan?.steps.find((step) => step.status === 'running' || step.status === 'awaiting_approval');

/**
 * Closes every unfinished step when the run ends: `skipped` (with a reason) when
 * the employee finished without them, `cancelled` when the run stopped otherwise.
 */
export function closePlan(
  plan: ExecutionPlan,
  how: 'skipped' | 'cancelled',
  reason: string,
  now: string,
): ExecutionPlan {
  return {
    ...plan,
    updatedAt: now,
    steps: plan.steps.map((step) => {
      if (isTerminalStepStatus(step.status)) return step;
      // A step already begun cannot be "skipped": it is cancelled.
      const to =
        how === 'skipped' && (step.status === 'pending' || step.status === 'ready')
          ? 'skipped'
          : 'cancelled';
      return { ...step, status: to, outcome: step.outcome || reason, endedAt: now };
    }),
  };
}

/** The plan's status, always derived from its steps. */
export type PlanStatus =
  | 'in_progress'
  | 'waiting_for_approval'
  | 'completed'
  | 'partially_completed'
  | 'failed'
  | 'cancelled';

export function planStatus(plan: ExecutionPlan): PlanStatus {
  const statuses = plan.steps.map((step) => step.status);
  if (statuses.includes('awaiting_approval')) return 'waiting_for_approval';
  if (!statuses.every(isTerminalStepStatus)) return 'in_progress';
  if (statuses.every((status) => status === 'completed')) return 'completed';
  if (statuses.every((status) => status === 'cancelled')) return 'cancelled';
  if (!statuses.includes('completed')) return statuses.includes('failed') ? 'failed' : 'cancelled';
  return 'partially_completed';
}

/**
 * The deliverable's status, from evidence only: how the run ended, the plan's
 * steps, and the recorded outcome of every action. Never from the model's words.
 */
export function deliverableStatus(
  runStatus: RunStatus,
  plan: ExecutionPlan | null,
  actions: readonly Pick<DeliverableAction, 'status'>[],
  /** Changes the employee attempted that were refused before reaching the pipeline. */
  refusedChanges = 0,
): DeliverableStatus {
  if (runStatus === 'waiting_for_approval') return 'waiting_for_approval';
  if (runStatus === 'cancelled') return 'cancelled';
  const actionFailed =
    refusedChanges > 0 || actions.some((action) => action.status !== 'succeeded');
  const actionDone = actions.some((action) => action.status === 'succeeded');
  if (runStatus !== 'completed') {
    const progress =
      actionDone || (plan?.steps.some((step) => step.status === 'completed') ?? false);
    return progress ? 'partially_completed' : 'failed';
  }
  if (!plan) {
    // No plan (a read-only answer, or changes refused before any plan): judged by
    // its changes alone. Nothing attempted failed → completed; nothing succeeded → failed.
    if (!actionFailed) return 'completed';
    return actionDone ? 'partially_completed' : 'failed';
  }
  const steps = planStatus(plan);
  if (steps === 'completed' && !actionFailed) return 'completed';
  if (steps === 'failed' && !actionDone) return 'failed';
  return 'partially_completed';
}

/** A stored plan's own consistency (on every write and on load). */
export function validateStoredPlan(plan: ExecutionPlan): DomainResult<ExecutionPlan> {
  const fail = (message: string) => err(validationError('plan', message));
  const P = EXECUTION_POLICY;
  if (plan.objective.trim() === '' || plan.objective.length > P.objective) {
    return fail('A plan needs an objective.');
  }
  if (plan.steps.length === 0 || plan.steps.length > P.maxPlanSteps) {
    return fail(`A plan has 1–${String(P.maxPlanSteps)} steps.`);
  }
  const ids = new Set<string>();
  for (const step of plan.steps) {
    if (!STEP_ID.test(step.id) || ids.has(step.id)) return fail('Plan step IDs must be unique.');
    ids.add(step.id);
    if (!PLAN_STEP_STATUSES.includes(step.status))
      return fail(`Step ${step.id} has an unknown status.`);
    if (step.tools.length > P.maxStepTools || step.dependsOn.length > P.maxStepDependencies) {
      return fail(`Step ${step.id} is too large.`);
    }
    if (!Number.isInteger(step.toolCalls) || !Number.isInteger(step.failures)) {
      return fail(`Step ${step.id} has invalid counters.`);
    }
  }
  for (const step of plan.steps) {
    if (step.dependsOn.some((dep) => dep === step.id || !ids.has(dep))) {
      return fail(`Step ${step.id} depends on a step that is not in the plan.`);
    }
  }
  if (findCycle(plan.steps).length > 0) return fail('Plan steps depend on each other in a cycle.');
  return ok(plan);
}

/** Whether `to` can be reached from `from` by moves the lifecycle table allows (or is `from`). */
export function reachable(from: PlanStepStatus, to: PlanStepStatus): boolean {
  const seen = new Set<PlanStepStatus>([from]);
  const queue: PlanStepStatus[] = [from];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (next === to) return true;
    for (const following of PLAN_STEP_TRANSITIONS[next]) {
      if (!seen.has(following)) {
        seen.add(following);
        queue.push(following);
      }
    }
  }
  return false;
}

/**
 * Whether `next` may replace `previous` (same run): a plan is never removed or
 * replaced; steps keep their identity; each step only moves along the lifecycle
 * table; its actions and counters only grow.
 */
export function checkPlanUpdate(
  previous: ExecutionPlan | null,
  next: ExecutionPlan | null,
): DomainResult<ExecutionPlan | null> {
  if (previous === null) return ok(next);
  const fail = (message: string) => err(conflict('plan_update', message));
  if (next === null) return fail('A plan cannot be removed from its run.');
  if (next.objective !== previous.objective || next.steps.length !== previous.steps.length) {
    return fail('A plan cannot be replaced once submitted.');
  }
  for (const [index, before] of previous.steps.entries()) {
    const after = next.steps[index];
    if (!after) return fail(`Step ${before.id} cannot be removed.`);
    if (
      after.id !== before.id ||
      after.title !== before.title ||
      after.tools.join() !== before.tools.join() ||
      after.dependsOn.join() !== before.dependsOn.join()
    ) {
      return fail(`Step ${before.id} cannot be rewritten.`);
    }
    // One save may cover several moves (e.g. ready → running → awaiting approval
    // in one model turn): the new status must be reachable along the table.
    if (!reachable(before.status, after.status)) {
      return fail(`Step ${before.id} cannot go from ${before.status} to ${after.status}.`);
    }
    if (
      after.toolCalls < before.toolCalls ||
      after.failures < before.failures ||
      after.executionIds.length < before.executionIds.length ||
      before.executionIds.some((id, at) => after.executionIds[at] !== id)
    ) {
      return fail(`Step ${before.id}'s history is append-only.`);
    }
  }
  return ok(next);
}
