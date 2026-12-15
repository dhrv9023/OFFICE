import { describe, expect, it } from 'vitest';
import { decodeRun, decodeWorkspaceRecords } from '../snapshot/decode';
import { migrateV8ToV9, migrateV9ToV10 } from '../snapshot/migrations';
import type { Execution, PlanStep, Run, RunStep } from '../types';
import {
  applyAgentConfigPatch,
  defaultAgentConfig,
  limitsBelowRecommended,
  RECOMMENDED_LIMITS,
} from './agentConfig';
import {
  classifyRunFailure,
  deriveAgentPresence,
  describeRunActivity,
  executionEntityIds,
  runBudget,
} from './runInsight';

/*
 * Phase 2.6: what a run is doing, why it stopped, the budget, the office's
 * agent state, the recommended limits, and loading records written before the
 * new fields existed.
 */

const AT = '2026-12-04T10:00:00.000Z';
const step = (fields: Partial<RunStep>): RunStep => ({
  at: AT,
  kind: 'read',
  name: 'list_projects',
  input: '',
  outcome: '',
  status: 'ok',
  executionId: null,
  ...fields,
});
const planStep = (id: string, status: PlanStep['status']): PlanStep => ({
  id,
  title: `Step ${id}`,
  description: '',
  expectedOutput: '',
  tools: ['list_projects'],
  dependsOn: [],
  risk: 'read_only',
  needsApproval: false,
  status,
  toolCalls: 0,
  failures: 0,
  executionIds: [],
  outcome: '',
  startedAt: null,
  endedAt: null,
});
const run = (fields: Partial<Run> = {}): Run => ({
  id: 'run_1',
  employeeId: 'emp_ryan_miller',
  origin: 'instruction',
  instruction: 'Do the work.',
  messageId: null,
  retryOf: null,
  continuesRunId: null,
  link: null,
  status: 'running',
  providerId: 'gemini',
  model: 'm',
  startedAt: AT,
  updatedAt: AT,
  endedAt: null,
  iterations: 3,
  activeMs: 12_000,
  usage: { inputTokens: 9_000, outputTokens: 300, costUsd: null },
  steps: [],
  pendingExecutionIds: [],
  result: '',
  error: null,
  transcript: [],
  plan: null,
  deliverable: null,
  toolCalls: 4,
  ...fields,
});
const ended = (fields: Partial<Run>) => run({ status: 'failed', endedAt: AT, ...fields });

describe('describeRunActivity', () => {
  it('derives the phase from the record, never inventing one', () => {
    expect(describeRunActivity(run({ status: 'preparing' })).phase).toBe('starting');
    expect(describeRunActivity(run()).phase).toBe('planning');
    expect(describeRunActivity(run({ origin: 'message' })).phase).toBe('working');
    const plan = {
      objective: 'x',
      steps: [planStep('s1', 'completed'), planStep('s2', 'running'), planStep('s3', 'pending')],
      createdAt: AT,
      updatedAt: AT,
    };
    const executing = describeRunActivity(run({ plan }));
    expect(executing).toMatchObject({
      phase: 'executing',
      live: true,
      currentStep: { id: 's2' },
      stepsDone: 1,
      stepsTotal: 3,
    });
    const retrying = describeRunActivity(
      run({
        steps: [step({ kind: 'note', name: 'provider_retry', outcome: 'Busy. Retrying in 8 s.' })],
      }),
    );
    expect(retrying).toMatchObject({
      phase: 'waiting_for_provider',
      waitingReason: 'Busy. Retrying in 8 s.',
    });
    expect(
      describeRunActivity(run({ steps: [step({ kind: 'note', name: 'empty_reply' })] })).phase,
    ).toBe('recovering');
    const waiting = describeRunActivity(
      run({ status: 'waiting_for_approval', pendingExecutionIds: ['exe_1'] }),
    );
    expect(waiting.waitingReason).toBe('1 proposed change waiting for your decision.');
    // The last recorded operation, not a guess about the current one.
    expect(
      describeRunActivity(run({ steps: [step({ name: 'list_project_tasks' })] })).lastOperation
        ?.name,
    ).toBe('list_project_tasks');
  });

  it('reports partial completion from the deliverable', () => {
    const deliverable = {
      objective: '',
      summary: '',
      findings: [],
      recommendations: [],
      outstanding: [],
      completedSteps: [],
      failedSteps: [],
      actions: [],
      entityIds: [],
      status: 'partially_completed' as const,
      author: 'employee' as const,
      createdAt: AT,
    };
    const activity = describeRunActivity(run({ status: 'completed', endedAt: AT, deliverable }));
    expect(activity).toMatchObject({ phase: 'partially_completed', live: false });
  });
});

describe('runBudget', () => {
  it('separates model turns from tool calls, against the limits that apply now', () => {
    const config = defaultAgentConfig({ id: 'emp_ryan_miller' }, AT);
    expect(runBudget(run(), config)).toEqual({
      turns: { used: 3, limit: 24 },
      toolCalls: { used: 4, limit: 40 },
      tokens: { used: 9_300, limit: 200_000 },
      activeMs: { used: 12_000, limit: 300_000 },
      costUsd: null,
    });
  });
});

describe('recommended limits', () => {
  it('fit the Phase 2.5 evidence (19 turns, 94,242 tokens, 110 s) with headroom', () => {
    expect(RECOMMENDED_LIMITS.maxIterations).toBeGreaterThan(19);
    expect(RECOMMENDED_LIMITS.maxTokens).toBeGreaterThan(94_242);
    expect(RECOMMENDED_LIMITS.timeoutMs).toBeGreaterThan(110_000);
    // The old defaults would each have stopped that run.
    expect(
      limitsBelowRecommended({ maxIterations: 8, maxTokens: 50_000, timeoutMs: 120_000 }),
    ).toEqual(['maxIterations', 'maxTokens', 'timeoutMs']);
    expect(limitsBelowRecommended(defaultAgentConfig({ id: 'emp_ryan_miller' }, AT))).toEqual([]);
  });

  it('validates the role brief and never accepts unknown or credential-like fields', () => {
    const config = defaultAgentConfig({ id: 'emp_ryan_miller' }, AT);
    const next = applyAgentConfigPatch(config, {
      objective: '  Ship on time ',
      responsibilities: [' Review tasks ', '', 'Flag risks'],
      workingStyle: 'Brief.',
    });
    expect(next.ok && next.value).toMatchObject({
      objective: 'Ship on time',
      responsibilities: ['Review tasks', 'Flag risks'],
      workingStyle: 'Brief.',
    });
    expect(applyAgentConfigPatch(config, { responsibilities: 'one' }).ok).toBe(false);
    expect(applyAgentConfigPatch(config, { responsibilities: Array(13).fill('x') }).ok).toBe(false);
    expect(applyAgentConfigPatch(config, { permissions: ['task.delete'] }).ok).toBe(false);
    expect(applyAgentConfigPatch(config, { apiKey: 'x' }).ok).toBe(false);
  });
});

describe('classifyRunFailure', () => {
  const execution = (fields: Partial<Execution>) =>
    ({
      id: 'exe_1',
      status: 'succeeded',
      summary: 'Create task "Footer"',
      target: { type: 'project', id: 'prj_1', label: 'Website', version: '1' },
      result: 'Done: task_9',
      ...fields,
    }) as Execution;

  it('is null for a live or fully completed run', () => {
    expect(classifyRunFailure(run(), [])).toBeNull();
    expect(classifyRunFailure(run({ status: 'completed', endedAt: AT }), [])).toBeNull();
  });

  it.each([
    ['provider_unavailable', 'provider_unavailable', 'continue'],
    ['rate_limited', 'rate_limited', 'continue'],
    ['provider_timeout', 'provider_timeout', 'continue'],
    ['invalid_response', 'invalid_response', 'continue'],
    ['missing_credential', 'provider_setup', 'fix_first'],
    ['budget_exceeded', 'budget_exhausted', 'continue'],
    ['timeout', 'budget_exhausted', 'continue'],
    ['approval_expired', 'approval_expired', 'continue'],
    ['cancelled', 'cancelled', 'continue'],
    ['interrupted', 'interrupted', 'continue'],
    ['persistence_unavailable', 'persistence', 'fix_first'],
    ['something_new', 'unknown', 'continue'],
  ])('a run ending with %s is classified %s', (code, category, retry) => {
    const failure = classifyRunFailure(ended({ error: { code, message: 'It stopped.' } }), []);
    expect(failure).toMatchObject({ category, retry: { kind: retry }, what: 'It stopped.' });
  });

  it('classifies from the last unsuccessful action when the run ended normally', () => {
    const completed = (actionStatus: RunStep['status'], outcome = '') =>
      run({
        status: 'completed',
        endedAt: AT,
        steps: [
          step({
            kind: 'action',
            name: 'createTask',
            status: actionStatus,
            outcome,
            executionId: 'exe_2',
          }),
        ],
        deliverable: {
          objective: '',
          summary: '',
          findings: [],
          recommendations: [],
          outstanding: [],
          completedSteps: [],
          failedSteps: [],
          actions: [],
          entityIds: [],
          status: 'failed',
          author: 'employee',
          createdAt: AT,
        },
      });
    expect(classifyRunFailure(completed('denied'), [])?.category).toBe('missing_permission');
    expect(classifyRunFailure(completed('rejected'), [])).toMatchObject({
      category: 'approval_rejected',
      retry: { kind: 'none', safe: false },
    });
    expect(classifyRunFailure(completed('expired'), [])?.category).toBe('approval_expired');
    expect(
      classifyRunFailure(completed('failed', '"Footer" changed after the request was made.'), [])
        ?.category,
    ).toBe('stale_target');
    expect(classifyRunFailure(completed('failed', 'Title is required.'), [])?.category).toBe(
      'tool_failure',
    );
  });

  it('lists what is already done, with the entities it changed, from the execution records', () => {
    const failed = ended({
      error: { code: 'provider_timeout', message: 'Too slow.' },
      steps: [
        step({
          kind: 'action',
          name: 'createTask',
          status: 'awaiting_approval',
          executionId: 'exe_1',
        }),
        step({
          kind: 'action',
          name: 'createTask',
          status: 'succeeded',
          executionId: 'exe_1',
        }),
      ],
    });
    const failure = classifyRunFailure(failed, [execution({})]);
    expect(failure?.succeeded).toEqual([
      { executionId: 'exe_1', summary: 'Create task "Footer"', entityIds: ['prj_1', 'task_9'] },
    ]);
    expect(failure?.pending).toBe(0);
    expect(executionEntityIds(execution({ result: 'Done' }))).toEqual(['prj_1']);
  });

  // R7.5: the founder can see which record a category was read from.
  it.each([
    ['not_configured', 'provider_setup'],
    ['budget_unenforceable', 'budget_exhausted'],
    ['record_failed', 'persistence'],
    ['not_permitted', 'missing_permission'],
  ])('%s is classified %s, from the recorded code', (code, category) => {
    expect(classifyRunFailure(ended({ error: { code, message: 'x' } }), [])).toMatchObject({
      category,
      basis: { kind: 'error_code', code },
    });
  });

  it('classifies refused calls, and says which step showed it', () => {
    const refused = (name: string, outcome: string) =>
      classifyRunFailure(
        run({
          status: 'completed',
          endedAt: AT,
          steps: [step({ name, status: 'refused', outcome })],
          deliverable: { status: 'failed' } as Run['deliverable'],
        }),
        [],
      );
    expect(refused('list_tasks', 'Invalid arguments: x')).toMatchObject({
      category: 'invalid_arguments',
      basis: { kind: 'step', name: 'list_tasks', status: 'refused' },
    });
    expect(refused('submit_plan', 'Too many steps.')?.category).toBe('invalid_plan');
    expect(refused('x', 'There is no tool named x.')?.category).toBe('missing_permission');
    expect(refused('x', 'Something else.')).toMatchObject({
      category: 'stopped_early',
      basis: { kind: 'ended_early' },
    });
  });

  it('a general provider error is set up only when its message says so, otherwise unknown', () => {
    const of = (message: string) =>
      classifyRunFailure(ended({ error: { code: 'provider_error', message } }), []);
    expect(of('Invalid API key.')).toMatchObject({
      category: 'provider_setup',
      basis: { kind: 'error_message', code: 'provider_error' },
    });
    expect(of('Scripted failure.')).toMatchObject({
      category: 'unknown',
      label: 'Unknown cause',
      basis: { kind: 'unrecognised_error', code: 'provider_error' },
      what: 'Scripted failure.',
    });
  });

  it.each(['constructor', 'toString', '__proto__', ''])(
    'a malformed code (%j) is unknown and never crashes',
    (code) => {
      const failure = classifyRunFailure(ended({ error: { code, message: 'Odd.' } }), []);
      expect(failure).toMatchObject({ category: 'unknown', label: 'Unknown cause', what: 'Odd.' });
      expect(failure?.next.length).toBeGreaterThan(0);
    },
  );

  it('invents nothing when the record is empty', () => {
    // Failed with no error at all: not "the employee stopped early".
    expect(classifyRunFailure(ended({}), [])).toMatchObject({
      category: 'unknown',
      basis: { kind: 'nothing_recorded' },
      what: 'The run is recorded as failed, without an error.',
      operation: 'Not recorded',
    });
    // A known code without words keeps its category and says there are none.
    expect(
      classifyRunFailure(ended({ error: { code: 'rate_limited', message: ' ' } }), []),
    ).toMatchObject({ category: 'rate_limited', what: 'No description was recorded.' });
  });

  it('names a model call only when the recorded error came from one', () => {
    const operation = (code: string) =>
      classifyRunFailure(
        ended({ error: { code, message: 'x' }, steps: [step({ name: 'list_projects' })] }),
        [],
      )?.operation;
    expect(operation('provider_timeout')).toBe('Model call');
    for (const code of ['not_permitted', 'record_failed', 'timeout', 'interrupted']) {
      expect(operation(code)).toBe('After “list_projects”');
    }
  });

  it('never offers to continue a conversation', () => {
    const failure = classifyRunFailure(
      ended({ origin: 'message', error: { code: 'rate_limited', message: 'Slow down.' } }),
      [],
    );
    expect(failure?.retry).toMatchObject({ kind: 'none', safe: false });
  });
});

describe('deriveAgentPresence (the office)', () => {
  const runs = [
    { employeeId: 'emp_a' as const, status: 'running' as const },
    { employeeId: 'emp_b' as const, status: 'waiting_for_approval' as const },
    { employeeId: 'emp_c' as const, status: 'completed' as const },
  ];
  it('comes from runs and access only', () => {
    expect(deriveAgentPresence('emp_a', runs, { status: 'active' })).toBe('running');
    expect(deriveAgentPresence('emp_b', runs, { status: 'active' })).toBe('waiting_for_approval');
    // A finished run is not work in progress.
    expect(deriveAgentPresence('emp_c', runs, { status: 'active' })).toBeNull();
    expect(deriveAgentPresence('emp_c', runs, { status: 'suspended' })).toBe('unavailable');
    expect(deriveAgentPresence('emp_d', [], undefined)).toBeNull();
  });
});

describe('records written before Phase 2.6', () => {
  it('load with the new fields defaulted; a present value must still be valid', () => {
    const old = without(run({ status: 'completed', endedAt: AT }), ['continuesRunId']);
    const decoded = decodeRun(old);
    expect(decoded.ok && decoded.value.continuesRunId).toBeNull();
    expect(decodeRun({ ...old, continuesRunId: 'not-a-run' }).ok).toBe(false);
    expect(decodeRun({ ...old, continuesRunId: 'run_0' }).ok).toBe(true);
  });

  it('an old agent configuration loads with an empty brief and keeps its limits', () => {
    const old = without(
      { ...defaultAgentConfig({ id: 'emp_ryan_miller' }, AT), maxIterations: 8 },
      ['objective', 'responsibilities', 'workingStyle', 'maxOpenAssignments'],
    );
    // A v8 record reaches the decoder through the v8 → v9 migration (Phase 2.7).
    const records = decodeWorkspaceRecords(
      migrateV9ToV10(
        migrateV8ToV9({
          departments: [],
          employees: [],
          projects: [],
          tasks: [],
          meetings: [],
          activity: [],
          notifications: [],
          accessProfiles: [],
          approvals: [],
          executions: [],
          agentConfigs: [old],
          messages: [],
          settings: { approvalExpiryMinutes: 15 },
        }),
      ),
    );
    expect(records.ok && records.value.agentConfigs[0]).toMatchObject({
      maxOpenAssignments: 3,
      objective: '',
      responsibilities: [],
      workingStyle: '',
      maxIterations: 8,
    });
  });
});

/** A copy without some keys: a record as written before those fields existed. */
function without(value: object, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}
