import { describe, expect, it } from 'vitest';
import type { Execution, Run } from '../types';
import type { ResolutionSource } from './failureResolution';
import { classifyRunFailure } from './runInsight';
import { runRecovery } from './runRecovery';

/* R7.5: what is offered for a run that stopped is never looser than the runtime's rules. */

const AT = '2026-12-13T10:00:00.000Z';
const run = (fields: Partial<Run> = {}): Run => ({
  id: 'run_1',
  employeeId: 'emp_sarah',
  origin: 'instruction',
  instruction: 'Work.',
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
  error: { code: 'rate_limited', message: 'Slow down.' },
  transcript: [],
  plan: null,
  deliverable: null,
  toolCalls: 0,
  ...fields,
});
const LINK = { kind: 'assignment', planId: 'cpl_1', assignmentId: 'a1' } as const;
const source = (plan = 'launched', task = 'in_progress', owner = 'emp_sarah') =>
  ({
    plans: [
      {
        id: 'cpl_1',
        status: plan,
        assignments: [{ id: 'a1', employeeId: owner, taskId: 'task_1', dependsOn: [] }],
      },
    ],
    tasks: { task_1: { id: 'task_1', status: task, assigneeId: owner } },
    meetings: {},
  }) as unknown as ResolutionSource;
const failedAction = (fields: Partial<Execution> = {}) =>
  ({
    id: 'exe_1',
    actorId: 'emp_sarah',
    status: 'failed',
    summary: 'Create task “Footer”',
    error: { code: 'validation', message: 'Title is taken.' },
    target: { id: 'prj_1' },
    result: '',
    ...fields,
  }) as Execution;
const withAction = (fields: Partial<Run> = {}) =>
  run({
    steps: [
      {
        at: AT,
        kind: 'action',
        name: 'createTask',
        input: 'Footer',
        outcome: 'Title is taken.',
        status: 'failed',
        executionId: 'exe_1',
      },
    ],
    ...fields,
  });
const recover = (
  subject: Run,
  options: {
    state?: ResolutionSource;
    others?: Run[];
    executions?: Execution[];
    notReady?: string[];
    accessActive?: boolean;
  } = {},
) => {
  const executions = options.executions ?? [];
  const failure = classifyRunFailure(subject, executions);
  if (!failure) throw new Error('not a failure');
  return runRecovery({
    run: subject,
    failure,
    state: options.state ?? source(),
    runs: [subject, ...(options.others ?? [])],
    executions,
    notReady: options.notReady ?? [],
    accessActive: options.accessActive ?? true,
  });
};

describe('runRecovery: continue', () => {
  it('is offered for an unresolved assignment whose employee can run', () => {
    expect(recover(run())).toMatchObject({ canContinue: true, continueUnavailable: null });
    expect(recover(run({ link: LINK }))).toMatchObject({ canContinue: true, settled: null });
  });

  it.each([
    ['its plan was cancelled', source('cancelled'), 'plan_cancelled'],
    ['its plan was closed', source('closed'), 'plan_closed'],
    ['its task is done', source('launched', 'done'), 'task_completed'],
    ['its task was cancelled', source('launched', 'cancelled'), 'task_cancelled'],
    ['it belongs to someone else', source('launched', 'todo', 'emp_alex'), 'reassigned'],
  ])('is not offered once %s', (_, state, kind) => {
    expect(recover(run({ link: LINK }), { state })).toMatchObject({
      canContinue: false,
      settled: { kind },
    });
    // Nor for a run the founder stopped: nobody waits for that work either.
    const stopped = run({
      link: LINK,
      status: 'cancelled',
      error: { code: 'cancelled', message: 'x' },
    });
    expect(recover(stopped, { state }).canContinue).toBe(false);
  });

  it('is not offered twice: the run that continues it is named', () => {
    const next = run({ id: 'run_2', continuesRunId: 'run_1', status: 'completed' });
    expect(recover(run(), { others: [next] })).toMatchObject({
      canContinue: false,
      settled: { kind: 'continued', runId: 'run_2' },
    });
  });

  it('says why not: a conversation, a rejected proposal, a busy or unready employee', () => {
    expect(recover(run({ origin: 'message' })).continueUnavailable).toMatch(/Only assignments/);
    const rejected = withAction({ status: 'completed', error: null });
    const step = rejected.steps[0];
    if (!step) throw new Error('no step');
    const refused: Run = {
      ...rejected,
      steps: [{ ...step, status: 'rejected' }],
      deliverable: { status: 'failed' } as Run['deliverable'],
    };
    expect(recover(refused).continueUnavailable).toMatch(/You rejected the proposal/);
    const busy = run({ id: 'run_9', status: 'running', endedAt: null });
    expect(recover(run(), { others: [busy] }).continueUnavailable).toMatch(/another run/);
    expect(recover(run(), { notReady: ['AI access is suspended.'] })).toMatchObject({
      canContinue: false,
      continueUnavailable: 'AI access is suspended.',
    });
  });
});

describe('runRecovery: retry one action', () => {
  it('lists this run’s failed actions only', () => {
    const retries = recover(withAction(), {
      executions: [
        failedAction(),
        failedAction({ id: 'exe_2' }), // another run's
      ],
    }).retries;
    expect(retries).toEqual([
      {
        executionId: 'exe_1',
        summary: 'Create task “Footer”',
        error: 'Title is taken.',
        retriedBy: null,
        unavailable: null,
      },
    ]);
    for (const status of ['succeeded', 'denied', 'rejected', 'expired', 'cancelled'] as const) {
      expect(recover(withAction(), { executions: [failedAction({ status })] }).retries).toEqual([]);
    }
    // The record is no longer kept: there is nothing the command could retry.
    expect(recover(withAction()).retries).toEqual([]);
  });

  it('is offered once, and not while the employee is busy or without access', () => {
    const executions = [failedAction()];
    const retry = run({ id: 'run_2', origin: 'retry', retryOf: 'exe_1', status: 'completed' });
    expect(recover(withAction(), { executions, others: [retry] }).retries[0]).toMatchObject({
      retriedBy: { id: 'run_2' },
      unavailable: 'Already retried.',
    });
    const busy = run({ id: 'run_9', status: 'running', endedAt: null });
    expect(recover(withAction(), { executions, others: [busy] }).retries[0]?.unavailable).toMatch(
      /another run/,
    );
    expect(
      recover(withAction(), { executions, accessActive: false }).retries[0]?.unavailable,
    ).toMatch(/access/);
  });

  it('offers nothing new once the work is settled', () => {
    expect(
      recover(withAction({ link: LINK }), {
        executions: [failedAction()],
        state: source('launched', 'done'),
      }).retries,
    ).toEqual([]);
  });
});
