import { describe, expect, it } from 'vitest';
import type { CoordinationPlan, Execution, Run, RunStep } from '../types';
import { executionsOfRun, runContext, type ContextRecords } from './runContext';

/* R7.5: the work a run belongs to is read from stored IDs only, or said to be unknown. */

const AT = '2026-12-13T10:00:00.000Z';
const action = (executionId: RunStep['executionId']): RunStep => ({
  at: AT,
  kind: 'action',
  name: 'createTask',
  input: '',
  outcome: '',
  status: 'failed',
  executionId,
});
const run = (fields: Partial<Run> = {}): Run => ({
  id: 'run_1',
  employeeId: 'emp_sarah',
  origin: 'instruction',
  instruction: 'Write the launch copy for Website.',
  messageId: null,
  retryOf: null,
  continuesRunId: null,
  link: null,
  status: 'failed',
  providerId: null,
  model: '',
  startedAt: AT,
  updatedAt: AT,
  endedAt: AT,
  iterations: 0,
  activeMs: 0,
  usage: { inputTokens: 0, outputTokens: 0, costUsd: null },
  steps: [],
  pendingExecutionIds: [],
  result: '',
  error: null,
  transcript: [],
  plan: null,
  deliverable: null,
  toolCalls: 0,
  ...fields,
});
const LINK = { kind: 'assignment', planId: 'cpl_1', assignmentId: 'a1' } as const;
const plan = (fields: Partial<CoordinationPlan> = {}) =>
  ({
    id: 'cpl_1',
    objective: 'Launch',
    projectId: 'prj_web',
    status: 'launched',
    assignments: [
      { id: 'a1', title: 'Copy', employeeId: 'emp_sarah', taskId: 'task_1', dependsOn: [] },
    ],
    ...fields,
  }) as unknown as CoordinationPlan;

const full = (): ContextRecords =>
  ({
    employees: { emp_sarah: { id: 'emp_sarah', name: 'Sarah', departmentId: 'dept_design' } },
    departments: { dept_design: { id: 'dept_design', name: 'Design' } },
    plans: [plan()],
    tasks: { task_1: { id: 'task_1', title: 'Copy', status: 'done', projectId: 'prj_web' } },
    // Same name on purpose: a name must never be used to find a project.
    projects: {
      prj_web: { id: 'prj_web', name: 'Website' },
      prj_twin: { id: 'prj_twin', name: 'Website' },
    },
    meetings: { mtg_1: { id: 'mtg_1', title: 'Kick-off', projectId: 'prj_web' } },
  }) as unknown as ContextRecords;
const summary = (context: ReturnType<typeof runContext>) =>
  Object.fromEntries(
    (['employee', 'plan', 'assignment', 'task', 'project', 'meeting'] as const).map((key) => {
      const relation = context[key];
      return [
        key,
        relation.quality === 'unavailable'
          ? relation.reason
          : relation.quality === 'inconsistent'
            ? relation.ids
            : `${relation.quality} ${relation.id}`,
      ];
    }),
  );

describe('runContext', () => {
  it('an assignment run: employee, plan and assignment are direct; task and project derived', () => {
    const context = runContext(run({ link: LINK }), full(), []);
    expect(summary(context)).toEqual({
      employee: 'direct emp_sarah',
      plan: 'direct cpl_1',
      assignment: 'direct a1',
      task: 'derived task_1',
      project: 'derived prj_web',
      meeting: 'not_linked',
    });
    expect(context.department?.name).toBe('Design');
  });

  it('a one-off run has no project, plan or task, although its words name a project and the employee has tasks', () => {
    const state = full();
    const context = runContext(
      run({ instruction: 'Work on Website (prj_web), task_1.' }),
      state,
      [],
    );
    expect(summary(context)).toMatchObject({
      employee: 'direct emp_sarah',
      plan: 'not_linked',
      task: 'not_linked',
      project: 'not_linked',
    });
  });

  it('a deleted plan leaves the rest unknown, not "none"', () => {
    const context = runContext(run({ link: LINK }), { ...full(), plans: [] }, []);
    expect(summary(context)).toMatchObject({
      plan: 'missing',
      assignment: 'unknown',
      task: 'unknown',
      project: 'unknown',
    });
  });

  it('an assignment no longer in its plan: the plan and its project stay, the task is unknown', () => {
    const state = { ...full(), plans: [plan({ assignments: [] })] };
    expect(summary(runContext(run({ link: LINK }), state, []))).toMatchObject({
      plan: 'direct cpl_1',
      assignment: 'missing',
      task: 'unknown',
      project: 'derived prj_web',
    });
  });

  it('a deleted task, project or employee is missing on its own', () => {
    const state = full();
    expect(summary(runContext(run({ link: LINK }), { ...state, tasks: {} }, []))).toMatchObject({
      task: 'missing',
      project: 'derived prj_web',
    });
    expect(summary(runContext(run({ link: LINK }), { ...state, projects: {} }, []))).toMatchObject({
      task: 'derived task_1',
      project: 'missing',
    });
    expect(summary(runContext(run({ link: LINK }), { ...state, employees: {} }, []))).toMatchObject(
      { employee: 'missing', plan: 'direct cpl_1' },
    );
  });

  it('a draft assignment without a task says there is none', () => {
    const bare = plan({ projectId: null });
    const state = {
      ...full(),
      plans: [{ ...bare, assignments: bare.assignments.map((a) => ({ ...a, taskId: null })) }],
    };
    expect(summary(runContext(run({ link: LINK }), state, []))).toMatchObject({
      task: 'not_linked',
      project: 'not_linked',
    });
  });

  it('a task and a plan in different projects are inconsistent: both are given, neither chosen', () => {
    const state = { ...full(), plans: [plan({ projectId: 'prj_twin' })] };
    expect(runContext(run({ link: LINK }), state, []).project).toEqual({
      quality: 'inconsistent',
      ids: ['prj_web', 'prj_twin'],
    });
  });

  it('an assignment ID used twice is inconsistent', () => {
    const one = plan();
    const state = {
      ...full(),
      plans: [plan({ assignments: [...one.assignments, ...one.assignments] })],
    };
    expect(runContext(run({ link: LINK }), state, []).assignment.quality).toBe('inconsistent');
  });

  it('meeting preparation leads to the meeting, and its project is derived', () => {
    const link = {
      kind: 'meeting_preparation',
      meetingId: 'mtg_1',
      employeeId: 'emp_sarah',
    } as const;
    expect(summary(runContext(run({ link }), full(), []))).toMatchObject({
      meeting: 'direct mtg_1',
      project: 'derived prj_web',
      plan: 'not_linked',
    });
    expect(summary(runContext(run({ link }), { ...full(), meetings: {} }, []))).toMatchObject({
      meeting: 'missing',
      project: 'unknown',
    });
  });

  it('a retry (and a retry of a retry) gets its context through the run whose action it retries, as derived', () => {
    const original = run({ id: 'run_0', link: LINK, steps: [action('exe_1')] });
    const first = run({ id: 'run_1', origin: 'retry', retryOf: 'exe_1', steps: [action('exe_2')] });
    const second = run({ id: 'run_2', origin: 'retry', retryOf: 'exe_2' });
    const runs = [original, first, second];
    for (const [retry, from] of [
      [first, 'run_0'],
      [second, 'run_1'],
    ] as const) {
      const context = runContext(retry, full(), runs);
      expect(summary(context)).toMatchObject({
        plan: 'derived cpl_1',
        assignment: 'derived a1',
        task: 'derived task_1',
      });
      expect(context.retriedRunId).toBe(from);
    }
    // The original was pruned with older history: unknown, not "none".
    const alone = runContext(first, full(), [first]);
    expect(summary(alone)).toMatchObject({ plan: 'unknown', project: 'unknown' });
    expect(alone.retriedRunId).toBeNull();
  });
});

describe('executionsOfRun', () => {
  const execution = (fields: Partial<Execution>) =>
    ({ id: 'exe_1', requestId: 'run_1:k', action: { type: 'createTask' }, ...fields }) as Execution;

  it('finds a run’s actions by request and by step, not its messages or another run’s', () => {
    const retry = run({ steps: [action('exe_2'), action('exe_gone')] });
    const { records, missing } = executionsOfRun(retry, [
      execution({}),
      execution({ id: 'exe_2', requestId: 'retry:exe_0' }),
      execution({ id: 'exe_3', requestId: 'run_10:k' }),
      execution({ id: 'exe_4', action: { type: 'sendMessage' } as Execution['action'] }),
    ]);
    expect(records.map((item) => item.id)).toEqual(['exe_1', 'exe_2']);
    expect(missing).toBe(1);
  });
});
