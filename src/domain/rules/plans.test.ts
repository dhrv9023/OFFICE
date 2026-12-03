import { describe, expect, it } from 'vitest';
import { EXECUTION_POLICY, type ExecutionPlan } from '../types/run';
import {
  activeStep,
  checkPlanUpdate,
  closePlan,
  deliverableStatus,
  findCycle,
  moveStep,
  planStatus,
  reachable,
  validatePlanDraft,
  validateStoredPlan,
  type PlanToolInfo,
} from './plans';

const NOW = '2026-12-03T10:00:00.000Z';
const TOOLS: ReadonlyMap<string, PlanToolInfo> = new Map([
  ['list_projects', { changesBusinessState: false, needsApproval: false }],
  ['list_project_tasks', { changesBusinessState: false, needsApproval: false }],
  ['propose_create_task', { changesBusinessState: true, needsApproval: true }],
  ['propose_update_task', { changesBusinessState: true, needsApproval: false }],
]);
const draft = (steps: unknown[], objective = 'Do it.') => ({ objective, steps });
const ok = (steps: unknown[]): ExecutionPlan => {
  const result = validatePlanDraft(draft(steps), TOOLS, NOW);
  if (!result.ok) throw new Error(result.error.join(' '));
  return result.value;
};
const must = <T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T => {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
};
const three = () =>
  ok([
    { id: 'a', title: 'List', tools: ['list_projects'] },
    { id: 'b', title: 'Inspect', tools: ['list_project_tasks'], depends_on: ['a'] },
    { id: 'c', title: 'Propose', tools: ['propose_create_task'], depends_on: ['b'] },
  ]);

describe('plan drafts', () => {
  it('accepts a valid plan, deriving risk, approval and readiness itself', () => {
    const plan = three();
    expect(plan.steps.map((step) => [step.id, step.status, step.risk, step.needsApproval])).toEqual(
      [
        ['a', 'ready', 'read_only', false],
        ['b', 'pending', 'read_only', false],
        ['c', 'pending', 'business_change', true],
      ],
    );
  });

  it('refuses unknown or unavailable tools, duplicates, missing and self dependencies, cycles', () => {
    const result = validatePlanDraft(
      draft([
        { id: 'a', title: 'One', tools: ['drop_database'] },
        { id: 'a', title: 'Two', tools: [] },
        { id: 'b', title: 'Three', tools: [], depends_on: ['zzz'] },
        { id: 'c', title: 'Four', tools: [], depends_on: ['c'] },
        { id: 'd', title: 'Five', tools: [], depends_on: ['e'] },
        { id: 'e', title: 'Six', tools: [], depends_on: ['d'] },
      ]),
      TOOLS,
      NOW,
    );
    expect(result.ok).toBe(false);
    const text = result.ok ? '' : result.error.join('\n');
    expect(text).toMatch(/"drop_database" is not a tool you can use/);
    expect(text).toMatch(/the id "a" is used twice/);
    expect(text).toMatch(/depends on "zzz", which is not in the plan/);
    expect(text).toMatch(/Step "c" depends on itself/);
    expect(text).toMatch(/d → e|e → d/);
  });

  it('bounds the plan: steps, tools per step, text sizes, and a required objective', () => {
    const many = Array.from({ length: EXECUTION_POLICY.maxPlanSteps + 1 }, (_, index) => ({
      id: `s${String(index)}`,
      title: 'Step',
      tools: [],
    }));
    expect(validatePlanDraft(draft(many), TOOLS, NOW).ok).toBe(false);
    expect(
      validatePlanDraft(
        draft([{ id: 'a', title: 'x'.repeat(EXECUTION_POLICY.stepTitle + 1), tools: [] }]),
        TOOLS,
        NOW,
      ).ok,
    ).toBe(false);
    expect(validatePlanDraft(draft([{ id: 'a', title: 'ok', tools: [] }], ''), TOOLS, NOW).ok).toBe(
      false,
    );
    expect(validatePlanDraft('not a plan', TOOLS, NOW).ok).toBe(false);
  });

  it('finds cycles of any length', () => {
    expect(
      findCycle([
        { id: 'a', dependsOn: ['c'] },
        { id: 'b', dependsOn: ['a'] },
        { id: 'c', dependsOn: ['b'] },
      ]).sort(),
    ).toEqual(['a', 'b', 'c']);
    expect(findCycle([{ id: 'a', dependsOn: [] }])).toEqual([]);
  });
});

describe('step lifecycle', () => {
  it('moves only along the table; a step becomes ready when its dependencies finish', () => {
    let plan = three();
    expect(moveStep(plan, 'b', 'running', {}, NOW).ok).toBe(false); // still pending
    plan = must(moveStep(plan, 'a', 'running', {}, NOW));
    expect(activeStep(plan)?.id).toBe('a');
    plan = must(moveStep(plan, 'a', 'completed', { outcome: 'Read.' }, NOW));
    expect(plan.steps.map((step) => step.status)).toEqual(['completed', 'ready', 'pending']);
    expect(moveStep(plan, 'a', 'running', {}, NOW).ok).toBe(false); // terminal: never again
    plan = must(moveStep(plan, 'b', 'skipped', { outcome: 'Not needed.' }, NOW));
    expect(plan.steps[2]?.status).toBe('ready'); // skipped counts as finished
  });

  it('closes unfinished steps: skipped when the employee finished, cancelled otherwise', () => {
    const begun = must(moveStep(three(), 'a', 'running', {}, NOW));
    expect(closePlan(begun, 'skipped', 'Not done.', NOW).steps.map((s) => s.status)).toEqual([
      'cancelled', // already begun: cannot be "skipped"
      'skipped',
      'skipped',
    ]);
    expect(closePlan(begun, 'cancelled', 'Stopped.', NOW).steps.map((s) => s.status)).toEqual([
      'cancelled',
      'cancelled',
      'cancelled',
    ]);
  });

  it('derives the plan status from the steps alone', () => {
    let plan = three();
    expect(planStatus(plan)).toBe('in_progress');
    plan = must(moveStep(plan, 'a', 'running', {}, NOW));
    plan = must(moveStep(plan, 'a', 'awaiting_approval', {}, NOW));
    expect(planStatus(plan)).toBe('waiting_for_approval');
    plan = must(moveStep(plan, 'a', 'running', {}, NOW));
    plan = must(moveStep(plan, 'a', 'completed', {}, NOW));
    plan = must(moveStep(plan, 'b', 'running', {}, NOW));
    plan = must(moveStep(plan, 'b', 'failed', { outcome: 'Boom.' }, NOW));
    plan = closePlan(plan, 'skipped', 'Not done.', NOW);
    expect(planStatus(plan)).toBe('partially_completed'); // a failed step is never "completed"
  });
});

describe('stored plans and updates', () => {
  it('rejects removal, replacement, rewriting, going backwards and shrinking history', () => {
    const plan = three();
    expect(checkPlanUpdate(null, plan).ok).toBe(true);
    expect(checkPlanUpdate(plan, null).ok).toBe(false);
    expect(checkPlanUpdate(plan, { ...plan, objective: 'Something else.' }).ok).toBe(false);
    const renamed = {
      ...plan,
      steps: plan.steps.map((s, i) => (i === 0 ? { ...s, title: 'X' } : s)),
    };
    expect(checkPlanUpdate(plan, renamed).ok).toBe(false);
    const done = must(
      moveStep(must(moveStep(plan, 'a', 'running', {}, NOW)), 'a', 'completed', {}, NOW),
    );
    expect(checkPlanUpdate(done, plan).ok).toBe(false); // completed → ready: backwards
    const withAction = must(moveStep(plan, 'a', 'running', { executionIds: ['exe_1'] }, NOW));
    const erased = must(moveStep(plan, 'a', 'running', { executionIds: [] }, NOW));
    expect(checkPlanUpdate(withAction, erased).ok).toBe(false);
  });

  it('accepts several forward moves in one save (one model turn)', () => {
    const plan = three();
    let next = must(moveStep(plan, 'a', 'running', {}, NOW));
    next = must(moveStep(next, 'a', 'awaiting_approval', {}, NOW));
    expect(reachable('ready', 'awaiting_approval')).toBe(true);
    expect(reachable('completed', 'running')).toBe(false);
    expect(checkPlanUpdate(plan, next).ok).toBe(true);
  });

  it('validates a stored plan (counts, ids, dependencies, cycles)', () => {
    expect(validateStoredPlan(three()).ok).toBe(true);
    const plan = three();
    const cyclic = {
      ...plan,
      steps: plan.steps.map((s) => (s.id === 'a' ? { ...s, dependsOn: ['c'] } : s)),
    };
    expect(validateStoredPlan(cyclic).ok).toBe(false);
  });
});

describe('deliverable status (from evidence)', () => {
  it('distinguishes completed, partial, failed, cancelled and waiting', () => {
    const plan = three();
    const finished = closePlan(
      must(moveStep(must(moveStep(plan, 'a', 'running', {}, NOW)), 'a', 'completed', {}, NOW)),
      'skipped',
      'Not done.',
      NOW,
    );
    expect(deliverableStatus('waiting_for_approval', plan, [])).toBe('waiting_for_approval');
    expect(deliverableStatus('cancelled', plan, [{ status: 'succeeded' }])).toBe('cancelled');
    expect(deliverableStatus('completed', null, [])).toBe('completed');
    expect(deliverableStatus('completed', null, [{ status: 'failed' }])).toBe('failed');
    expect(deliverableStatus('completed', null, [], 1)).toBe('failed'); // a refused change
    expect(deliverableStatus('completed', finished, [{ status: 'succeeded' }])).toBe(
      'partially_completed',
    );
    expect(deliverableStatus('failed', plan, [])).toBe('failed');
    expect(deliverableStatus('timed_out', plan, [{ status: 'succeeded' }])).toBe(
      'partially_completed',
    );
  });
});
