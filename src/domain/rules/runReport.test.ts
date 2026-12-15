import { describe, expect, it } from 'vitest';
import type { CoordinationPlan, Deliverable, Execution, Run, RunStep } from '../types';
import { runReport, runsOfTask } from './runReport';

/* R7.6: what was said and what was done are read apart, for every screen alike. */

const AT = '2026-12-13T10:00:00.000Z';
const run = (fields: Partial<Run> = {}): Run => ({
  id: 'run_1',
  employeeId: 'emp_sarah',
  origin: 'instruction',
  instruction: 'Add the task.',
  messageId: null,
  retryOf: null,
  continuesRunId: null,
  link: null,
  status: 'completed',
  providerId: null,
  model: '',
  startedAt: AT,
  updatedAt: AT,
  endedAt: AT,
  iterations: 1,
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
const deliverable = (fields: Partial<Deliverable> = {}): Deliverable => ({
  objective: 'Add it.',
  summary: 'I created the task.',
  findings: [],
  recommendations: [],
  outstanding: [],
  completedSteps: [],
  failedSteps: [],
  actions: [],
  entityIds: [],
  status: 'completed',
  author: 'employee',
  createdAt: AT,
  ...fields,
});
const execution = (fields: Record<string, unknown> = {}) =>
  ({
    id: 'exe_1',
    requestId: 'run_1:c1',
    actorId: 'emp_sarah',
    action: { type: 'createTask', input: {} },
    target: { type: 'project', id: 'prj_1' },
    summary: 'Create task "Copy"',
    status: 'succeeded',
    result: 'Done: task_9',
    error: null,
    ...fields,
  }) as unknown as Execution;
const step = (fields: Partial<RunStep> = {}): RunStep => ({
  at: AT,
  kind: 'action',
  name: 'createTask',
  input: 'Create task "Copy"',
  outcome: 'Waiting.',
  status: 'awaiting_approval',
  executionId: 'exe_1',
  ...fields,
});
const approval = (status: string) => ({ executionId: 'exe_1', status }) as never;

describe('runReport', () => {
  it('keeps the words and the recorded actions apart', () => {
    const report = runReport(
      run({ deliverable: deliverable({ findings: ['One gap.'] }), steps: [step()] }),
      [execution(), execution({ id: 'exe_2', requestId: 'run_2:c1' })],
      [approval('approved')],
    );
    expect(report).toMatchObject({
      author: 'employee',
      status: 'completed',
      summary: 'I created the task.',
      findings: ['One gap.'],
      unverified: [],
    });
    // The record now says succeeded, although the step still said waiting.
    expect(report.actions).toEqual([
      {
        executionId: 'exe_1',
        summary: 'Create task "Copy"',
        status: 'succeeded',
        entityIds: ['prj_1', 'task_9'],
        approval: 'approved',
        error: null,
        source: 'execution',
      },
    ]);
  });

  it('flags a claimed change when this run changed nothing, also when the change was refused', () => {
    expect(runReport(run({ deliverable: deliverable() }), [], []).unverified).toEqual([
      'I created the task.',
    ]);
    expect(
      runReport(run({ deliverable: deliverable() }), [execution({ status: 'rejected' })], [])
        .unverified,
    ).toHaveLength(1);
  });

  it('a reply in Talk is not a change: a claim in it is still flagged', () => {
    const report = runReport(
      run({ origin: 'message', result: 'I created the task.' }),
      [execution({ action: { type: 'sendMessage', input: {} } })],
      [],
    );
    expect(report.actions).toEqual([]);
    expect(report).toMatchObject({ author: 'employee', status: null });
    expect(report.unverified).toEqual(['I created the task.']);
  });

  it('text Project HQ wrote is never given to the employee, nor checked as their claim', () => {
    expect(
      runReport(run({ origin: 'retry', retryOf: 'exe_0', result: 'Retry succeeded.' }), [], []),
    ).toMatchObject({ author: 'runtime', unverified: [] });
    expect(
      runReport(
        run({
          status: 'failed',
          deliverable: deliverable({
            author: 'runtime',
            summary: 'The connection was set up twice.',
          }),
        }),
        [],
        [],
      ),
    ).toMatchObject({ author: 'runtime', unverified: [] });
  });

  it('says when nothing was written, instead of quoting the placeholder', () => {
    expect(
      runReport(run({ deliverable: deliverable({ summary: 'No report.' }) }), [], []),
    ).toMatchObject({ author: null, summary: '' });
    expect(runReport(run({ status: 'running', endedAt: null }), [], [])).toMatchObject({
      author: null,
      writtenAt: null,
      actions: [],
    });
  });

  it('an execution record no longer kept: the run’s own last step still says how it ended', () => {
    const report = runReport(
      run({
        steps: [
          step(),
          step({ kind: 'note', name: 'approval', outcome: 'Done: task_9', status: 'succeeded' }),
          step({
            executionId: 'exe_3',
            input: 'Delete task',
            outcome: 'Refused.',
            status: 'denied',
          }),
          step({ executionId: 'exe_4', kind: 'reply', input: 'Hi', status: 'succeeded' }),
        ],
        deliverable: deliverable({
          actions: [
            {
              executionId: 'exe_1',
              action: 'createTask',
              summary: '',
              status: 'succeeded',
              entityIds: ['task_9'],
              stepId: null,
            },
          ],
        }),
      }),
      [],
      [],
    );
    expect(
      report.actions.map(({ executionId, status, entityIds, error, source }) => [
        executionId,
        status,
        entityIds,
        error,
        source,
      ]),
    ).toEqual([
      ['exe_1', 'succeeded', ['task_9'], null, 'run'],
      ['exe_3', 'denied', [], 'Refused.', 'run'],
    ]);
    expect(report.unverified).toEqual([]);
  });
});

describe('runsOfTask', () => {
  const plans = [
    {
      id: 'cpl_1',
      assignments: [
        { id: 'a1', taskId: 'task_1', dependsOn: [] },
        { id: 'a2', taskId: 'task_2', dependsOn: [] },
      ],
    },
  ] as unknown as CoordinationPlan[];
  const linked = (id: Run['id'], assignmentId: string, startedAt = AT) =>
    run({ id, startedAt, link: { kind: 'assignment', planId: 'cpl_1', assignmentId } });

  it('finds the runs of the assignment that names the task, newest first', () => {
    const runs = [
      linked('run_1', 'a1'),
      linked('run_2', 'a2'),
      linked('run_3', 'a1', '2026-12-13T11:00:00.000Z'),
      run({ id: 'run_4', instruction: 'Work on task_1.' }),
    ];
    expect(runsOfTask('task_1', plans, runs).runs.map((item) => item.id)).toEqual([
      'run_3',
      'run_1',
    ]);
  });

  it('tells a planned task without a kept run from one no plan names', () => {
    expect(runsOfTask('task_1', plans, [])).toEqual({ planned: true, runs: [] });
    expect(runsOfTask('task_7', plans, [linked('run_1', 'a1')])).toEqual({
      planned: false,
      runs: [],
    });
  });
});
