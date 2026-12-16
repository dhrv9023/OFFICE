// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { commands } from '@/commands';
import type { EmployeeId, ProjectId } from '@/domain/ids';
import { PLAN_LIMITS, USER_ACTOR } from '@/domain/types';
import { getWorkspace } from '@/stores/workspace';
import { EMP } from '@/test/factories';
import { unwrap } from '@/test/harness';
import { freshWorkspace } from '@/test/render';
import {
  addRow,
  canEnter,
  checkDraft,
  dependencyLabels,
  emptyDraft,
  firstBlockedStep,
  hasContent,
  launchDraft,
  moveRow,
  ownerAccess,
  removeRow,
  type Draft,
  type LaunchCommands,
  type Row,
} from './newWorkModel';

/*
 * R6 "New work": the draft and its checks, against the real seed workspace. The
 * checks are the domain's own (validatePlan, planWarnings, validateProjectName).
 */

const everyone = () => Object.keys(getWorkspace().employees) as EmployeeId[];
const row = (id: string, employeeId: EmployeeId | '', title: string, dependsOn: string[] = []) =>
  ({
    id,
    title,
    instructions: '',
    employeeId,
    priority: 'medium',
    deadline: null,
    dependsOn,
  }) as Row;
const draft = (patch: Partial<Draft> = {}): Draft => ({
  ...emptyDraft(everyone()),
  objective: 'Prepare the pricing page launch',
  project: { mode: 'new', name: 'Pricing launch' },
  rows: [row('a1', EMP.sarah, 'Design the page')],
  ...patch,
});
const must = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error('missing');
  return value;
};
const check = (value: Draft) => checkDraft(value, getWorkspace());

beforeEach(async () => {
  await freshWorkspace();
});

describe('New work: the draft and its checks (R6)', () => {
  it('an empty draft has no content and stops at Describe', () => {
    const empty = emptyDraft(everyone());
    expect(hasContent(empty)).toBe(false);
    const result = check(empty);
    expect(firstBlockedStep(result)).toBe('describe');
    expect(canEnter('describe', result)).toBe(true);
    expect(canEnter('context', result)).toBe(false);
  });

  it('a complete draft with a new project passes every domain check before anything exists', () => {
    const before = getWorkspace();
    const result = check(draft());
    expect(result.problems).toEqual([]);
    expect(firstBlockedStep(result)).toBeNull();
    expect(canEnter('launch', result)).toBe(true);
    // Checking created nothing.
    expect(getWorkspace()).toBe(before);
  });

  it('puts each problem on its step: objective, project, people, plan', () => {
    const steps = (value: Draft) => check(value).problems.map((problem) => problem.step);
    expect(steps(draft({ objective: '   ' }))).toEqual(['describe']);
    expect(steps(draft({ project: { mode: 'new', name: '' } }))).toEqual(['context']);
    expect(steps(draft({ project: { mode: 'existing', id: '' } }))).toEqual(['context']);
    expect(steps(draft({ peopleIds: [] }))).toEqual(['context']);
    expect(steps(draft({ rows: [] }))).toEqual(['plan']);
  });

  it('rejects an unknown project, an unknown or missing owner and an empty title, in place', () => {
    const problems = (value: Draft) => check(value).problems.map((problem) => problem.message);
    expect(problems(draft({ project: { mode: 'existing', id: 'prj_gone' as ProjectId } }))).toEqual(
      ['That project does not exist.'],
    );
    const ghost = check(draft({ rows: [row('a1', 'emp_ghost', 'Design')] }));
    expect(ghost.problems).toEqual([
      expect.objectContaining({
        step: 'plan',
        rowId: 'a1',
        message: 'There is no employee "emp_ghost".',
      }),
    ]);
    const unowned = check(draft({ rows: [row('a1', '', 'Design')] }));
    expect(unowned.problems).toEqual([
      expect.objectContaining({ rowId: 'a1', message: 'Choose who does this.' }),
    ]);
    const untitled = check(draft({ rows: [row('a1', EMP.sarah, '  ')] }));
    expect(untitled.problems[0]).toMatchObject({ rowId: 'a1', field: 'assignments[0].title' });
  });

  it('rejects a dependency on a removed assignment and a cycle, and explains the cycle', () => {
    const dangling = check(draft({ rows: [row('a1', EMP.sarah, 'Design', ['a9'])] }));
    expect(dangling.problems[0]?.message).toBe('There is no assignment "a9" in this plan.');
    const circle = check(
      draft({
        rows: [row('a1', EMP.sarah, 'Design', ['a2']), row('a2', EMP.ryan, 'Build', ['a1'])],
      }),
    );
    expect(circle.problems.map((problem) => problem.message)).toContain(
      'These assignments depend on each other in a circle: a1 → a2 → a1.',
    );
    expect(firstBlockedStep(circle)).toBe('plan');
  });

  it('holds at most eight assignments', () => {
    let rows: Row[] = [];
    for (let index = 0; index < 12; index++) rows = addRow(rows, EMP.sarah);
    expect(rows).toHaveLength(PLAN_LIMITS.maxAssignments);
    expect(rows.map((item) => item.id)).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8']);
  });

  it('removing an assignment also removes it from "starts after"; moving keeps dependencies', () => {
    const rows = [
      row('a1', EMP.sarah, 'Design'),
      row('a2', EMP.ryan, 'Build', ['a1']),
      row('a3', EMP.emma, 'Test', ['a1', 'a2']),
    ];
    expect(removeRow(rows, 'a1').map((item) => [item.id, item.dependsOn])).toEqual([
      ['a2', []],
      ['a3', ['a2']],
    ]);
    expect(moveRow(rows, 'a3', -1).map((item) => item.id)).toEqual(['a1', 'a3', 'a2']);
    expect(moveRow(rows, 'a1', -1).map((item) => item.id)).toEqual(['a1', 'a2', 'a3']);
  });

  it('describes dependencies by title and owner, never by internal ID', () => {
    const rows = [row('a1', EMP.sarah, 'Design'), row('a2', EMP.ryan, 'Build', ['a1'])];
    expect(dependencyLabels(must(rows[1]), rows, getWorkspace())).toEqual([
      '“Design” (Sarah Chen)',
    ]);
  });

  it('says what an owner may do, may not do and what waits for the founder, from their access', () => {
    const access = ownerAccess(EMP.ryan, getWorkspace());
    // The seed: AI access is disabled, so nothing is permitted yet.
    expect(access.can).toEqual([]);
    expect(access.cannot).toContain('propose new tasks');
    expect(access.needsApproval).toContain('Creating a task always needs the founder.');
    unwrap(commands.updateAccessProfile(USER_ACTOR, { employeeId: EMP.ryan, status: 'active' }));
    expect(ownerAccess(EMP.ryan, getWorkspace()).can).toContain('see projects');
  });

  it('warns, without blocking, when an owner is not set up for AI work', () => {
    const result = check(draft());
    expect(result.problems).toEqual([]);
    expect(result.warnings).toContainEqual(
      expect.objectContaining({ kind: 'not_ready', assignmentId: 'a1' }),
    );
  });
});

describe('New work: launching (R6)', () => {
  /** Real commands, counting what each was asked to do. */
  const real = () => {
    const calls = { project: 0, plan: 0, update: 0, launch: 0 };
    const api: LaunchCommands = {
      createProject: (name) => {
        calls.project++;
        const result = commands.createProject(USER_ACTOR, { name });
        return result.ok
          ? { ok: true, id: result.value.id }
          : { ok: false, message: result.error.message };
      },
      createPlan: (input) => {
        calls.plan++;
        const result = commands.createPlan(USER_ACTOR, input);
        return result.ok
          ? { ok: true, id: result.value.id }
          : { ok: false, message: result.error.message };
      },
      updatePlan: (planId, patch) => {
        calls.update++;
        const result = commands.updatePlan(USER_ACTOR, { planId, patch });
        return result.ok ? { ok: true } : { ok: false, message: result.error.message };
      },
      launchPlan: (planId) => {
        calls.launch++;
        const result = commands.launchPlan(USER_ACTOR, { planId });
        return result.ok
          ? { ok: true, plan: result.value }
          : { ok: false, message: result.error.message };
      },
    };
    return { api, calls };
  };

  it('creates the project, the plan and its tasks only when launched, once', () => {
    const projects = Object.keys(getWorkspace().projects).length;
    const tasks = Object.keys(getWorkspace().tasks).length;
    const { api, calls } = real();
    const outcome = launchDraft(
      draft({ rows: [row('a1', EMP.sarah, 'Design'), row('a2', EMP.ryan, 'Build', ['a1'])] }),
      api,
    );
    expect(outcome.ok).toBe(true);
    expect(calls).toEqual({ project: 1, plan: 1, update: 0, launch: 1 });
    const { projects: after, tasks: afterTasks, plans } = getWorkspace();
    expect(Object.keys(after)).toHaveLength(projects + 1);
    expect(Object.keys(afterTasks)).toHaveLength(tasks + 2);
    const plan = must(plans.at(-1));
    expect(plan.status).toBe('launched');
    expect(plan.assignments.every((assignment) => assignment.taskId !== null)).toBe(true);
    // The dependency became a task dependency.
    const build = afterTasks[must(plan.assignments[1]?.taskId)];
    expect(build?.dependencies).toEqual([plan.assignments[0]?.taskId]);
  });

  it('launching the same plan again is refused by the domain: no second set of tasks', () => {
    const { api } = real();
    const first = launchDraft(draft(), api);
    if (!first.ok) throw new Error(first.message);
    const tasks = Object.keys(getWorkspace().tasks).length;
    const again = launchDraft(first.draft, api);
    expect(again.ok).toBe(false);
    expect(Object.keys(getWorkspace().tasks)).toHaveLength(tasks);
    expect(getWorkspace().plans.filter((plan) => plan.status === 'launched')).toHaveLength(1);
  });

  it('after a failed launch, a retry reuses the created project and plan instead of creating them again', () => {
    const { api, calls } = real();
    let fail = true;
    const flaky: LaunchCommands = {
      ...api,
      launchPlan: (planId) =>
        fail ? { ok: false, message: 'The workspace could not be saved.' } : api.launchPlan(planId),
    };
    const projects = Object.keys(getWorkspace().projects).length;
    const failed = launchDraft(draft(), flaky);
    expect(failed).toMatchObject({ ok: false, stage: 'launch' });
    if (failed.ok) return;
    expect(failed.draft.createdProjectId).not.toBeNull();
    expect(failed.draft.planId).not.toBeNull();
    expect(getWorkspace().plans.at(-1)?.status).toBe('draft');
    fail = false;
    const retried = launchDraft(failed.draft, flaky);
    expect(retried.ok).toBe(true);
    expect(calls).toEqual({ project: 1, plan: 1, update: 1, launch: 1 });
    expect(Object.keys(getWorkspace().projects)).toHaveLength(projects + 1);
    expect(getWorkspace().plans).toHaveLength(1);
  });

  it('an existing project is used as it is: no project is created', () => {
    const project = unwrap(commands.createProject(USER_ACTOR, { name: 'Website' }));
    const { api, calls } = real();
    const outcome = launchDraft(draft({ project: { mode: 'existing', id: project.id } }), api);
    expect(outcome.ok).toBe(true);
    expect(calls.project).toBe(0);
  });

  it('a project that cannot be created stops the launch before anything else', () => {
    const { api, calls } = real();
    const outcome = launchDraft(draft({ project: { mode: 'new', name: '   ' } }), api);
    expect(outcome).toMatchObject({ ok: false, stage: 'project' });
    expect(calls).toEqual({ project: 1, plan: 0, update: 0, launch: 0 });
    expect(getWorkspace().plans).toEqual([]);
  });

  it('a saved draft objective is updated, not duplicated, when launched', () => {
    const saved = unwrap(
      commands.createPlan(USER_ACTOR, {
        objective: 'Old wording',
        projectId: null,
        assignments: [{ id: 'a1', title: 'Design', employeeId: EMP.sarah }],
      }),
    );
    const { api, calls } = real();
    const outcome = launchDraft(draft({ planId: saved.id }), api);
    expect(outcome.ok).toBe(true);
    expect(calls).toMatchObject({ plan: 0, update: 1 });
    expect(getWorkspace().plans).toHaveLength(1);
    expect(getWorkspace().plans[0]?.objective).toBe('Prepare the pricing page launch');
  });
});
