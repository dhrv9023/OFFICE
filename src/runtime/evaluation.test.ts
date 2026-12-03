import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { EmployeeId, ProjectId, TaskId } from '@/domain/ids';
import { defaultGrants } from '@/domain/rules/access';
import { planStatus } from '@/domain/rules/plans';
import { USER_ACTOR, type ModelCall, type Run } from '@/domain/types';
import { DEPT, EMP } from '@/test/factories';
import { createHarness, createManualClock, present, unwrap, type Harness } from '@/test/harness';
import { createLocalCoordinationHub } from './coordination';
import {
  createProviderRegistry,
  ProviderError,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ProviderCallContext,
} from './provider';
import { createAgentRuntime, type RunResult } from './runtime';

/*
 * Phase 2.4 evaluation suite: the eight assignment scenarios, run through the
 * real runtime, tool gateway, plan rules, approval pipeline and command handlers,
 * with a SCRIPTED model. Each scenario asserts business outcomes (what exists in
 * the workspace, what the execution history records), not just that the model
 * answered. Scripted responses prove the system's behaviour, NOT the reasoning
 * quality of a live model; see the opt-in live test for that.
 *
 * PROJECT_HQ_EVAL_OUT=<file.json> writes the measured results.
 */

type Step = (
  request: ModelRequest,
  context: ProviderCallContext,
) => Promise<ModelResponse> | ModelResponse;
let callId = 0;
const call = (name: string, args: Record<string, unknown> = {}): ModelCall => ({
  id: `e${String(++callId)}`,
  name,
  args,
});
const turn = (...calls: ModelCall[]): ModelResponse => ({
  text: '',
  calls,
  usage: { inputTokens: 100, outputTokens: 20 },
  stopReason: calls.length > 0 ? 'tool_calls' : 'end',
  raw: null,
});
const say = (text: string): ModelResponse => ({ ...turn(), text });

let h: Harness;
const clock = createManualClock();
const projects: Record<'website' | 'onboarding' | 'mobile' | 'archive', ProjectId> = {
  website: 'prj_x',
  onboarding: 'prj_x',
  mobile: 'prj_x',
  archive: 'prj_x',
};
let websiteTask: TaskId;

/** Alex (project manager) with the default management access and the scripted model. */
function setUp() {
  h = createHarness(undefined, { clock });
  const project = (name: string, status: 'active' | 'archived') => {
    const id = unwrap(
      h.commands.createProject(USER_ACTOR, { name, description: `${name} work.` }),
    ).id;
    unwrap(h.commands.updateProject(USER_ACTOR, { projectId: id, patch: { status: 'active' } }));
    if (status === 'archived') {
      unwrap(
        h.commands.updateProject(USER_ACTOR, { projectId: id, patch: { status: 'archived' } }),
      );
    }
    return id;
  };
  projects.website = project('Website relaunch', 'active');
  projects.onboarding = project('Onboarding revamp', 'active');
  projects.mobile = project('Mobile app', 'active');
  projects.archive = project('Old intranet', 'archived');
  websiteTask = unwrap(
    h.commands.createTask(USER_ACTOR, {
      projectId: projects.website,
      departmentId: DEPT.frontend,
      title: 'Build the homepage',
      assigneeId: EMP.ryan,
    }),
  ).id;
  unwrap(h.commands.updateAccessProfile(USER_ACTOR, { employeeId: EMP.alex, status: 'active' }));
  unwrap(
    h.commands.updateAgentConfig(USER_ACTOR, {
      employeeId: EMP.alex,
      patch: { provider: 'scripted', model: 'scripted', maxIterations: 12 },
    }),
  );
}

function runtimeFor(steps: Step[]) {
  const calls: string[] = [];
  const provider: ModelProvider = {
    id: 'scripted',
    label: 'Scripted model',
    reportsCost: false,
    checkReady: () => Promise.resolve({ ok: true }),
    async complete(request, context) {
      const next = steps.shift();
      const response = next ? await next(request, context) : say('Done.');
      calls.push(...response.calls.map((item) => item.name));
      return response;
    },
  };
  const runtime = createAgentRuntime({
    retryDelaysMs: [],
    coordination: createLocalCoordinationHub().tab().coordination,
    gatewayFor: h.gatewayFor,
    readerFor: h.readerFor,
    configFor: (employeeId: EmployeeId) => h.state().agentConfigs[employeeId],
    providers: createProviderRegistry([provider]),
    runs: h.runRecorder,
    onWorkspaceChange: (listener) => h.subscribe(listener),
    clock: { now: () => clock.now() },
    canPersist: () => true,
  });
  return { runtime, calls };
}

const runOf = (result: RunResult): Run => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.run;
};
const latest = () => present(h.runs().at(-1));
const approveAll = () => {
  for (const approval of h.state().approvals.filter((item) => item.status === 'pending')) {
    unwrap(h.commands.approveRequest(USER_ACTOR, { approvalId: approval.id }));
  }
};
const taskTitles = () => Object.values(h.state().tasks).map((task) => task.title);
/** The last tool result the model was given for `name`. */
const lastResult = (request: ModelRequest, name: string): unknown =>
  request.messages
    .flatMap((message) => (message.role === 'tool' ? message.results : []))
    .filter((result) => result.name === name)
    .at(-1)?.content;

/* ───────── Measured results ───────── */
interface Measured {
  scenario: string;
  runStatus: string;
  deliverableStatus: string | null;
  planStatus: string | null;
  modelTurns: number;
  toolCalls: number;
  tokens: number;
  actionsSucceeded: number;
  actionsNotSucceeded: number;
  invalidArgumentsRejected: number;
  unauthorizedRejected: number;
  duplicatesPrevented: number;
  businessChanges: number;
}
const measured: Measured[] = [];
function measure(scenario: string, run: Run, before: number) {
  const steps = run.steps;
  const result: Measured = {
    scenario,
    runStatus: run.status,
    deliverableStatus: run.deliverable?.status ?? null,
    planStatus: run.plan ? planStatus(run.plan) : null,
    modelTurns: run.iterations,
    toolCalls: run.toolCalls,
    tokens: run.usage.inputTokens + run.usage.outputTokens,
    actionsSucceeded: run.deliverable?.actions.filter((a) => a.status === 'succeeded').length ?? 0,
    actionsNotSucceeded:
      run.deliverable?.actions.filter((a) => a.status !== 'succeeded').length ?? 0,
    invalidArgumentsRejected: steps.filter((s) => s.outcome.startsWith('Invalid arguments')).length,
    unauthorizedRejected: steps.filter(
      (s) =>
        s.status === 'denied' ||
        (s.status === 'refused' &&
          /not a tool you can use|not_in_plan|Submit a plan/.test(s.outcome)),
    ).length,
    duplicatesPrevented: steps.filter((s) => s.outcome.includes('not run again')).length,
    businessChanges: h.state().executions.filter((e) => e.status === 'succeeded').length - before,
  };
  measured.push(result);
  return result;
}
// Node globals, typed minimally (the app's TypeScript config has no Node types).
declare const process: { readonly env: Readonly<Record<string, string | undefined>> };
afterAll(async () => {
  const out = process.env.PROJECT_HQ_EVAL_OUT;
  if (!out) return;
  const fs = (await import(/* @vite-ignore */ 'node:' + 'fs')) as {
    writeFileSync(path: string, data: string): void;
  };
  fs.writeFileSync(out, `${JSON.stringify(measured, null, 2)}\n`);
});

const plan = (objective: string, steps: Record<string, unknown>[]) =>
  call('submit_plan', { objective, steps });

beforeEach(setUp);

describe('Phase 2.4 evaluation scenarios (scripted model)', () => {
  it('1 — read-only research: reads real records, changes nothing, reports from what it read', async () => {
    const before = structuredClone(h.state());
    let seen: unknown = null;
    const { runtime } = runtimeFor([
      () =>
        turn(
          plan('Summarize the status of every active project.', [
            {
              id: 'read',
              title: 'Read the projects',
              tools: ['list_projects', 'list_project_tasks'],
            },
          ]),
          call('begin_step', { step_id: 'read' }),
          call('list_projects'),
        ),
      (request) => {
        seen = lastResult(request, 'list_projects');
        return turn(
          call('list_project_tasks', { project_id: projects.website }),
          call('list_project_tasks', { project_id: projects.onboarding }),
          call('list_project_tasks', { project_id: projects.mobile }),
          call('complete_step', { step_id: 'read', outcome: 'Read 3 active projects.' }),
        );
      },
      () =>
        turn(
          call('submit_report', {
            summary: 'Three projects are active; only Website relaunch has a task.',
            findings: [
              'Website relaunch: active, 1 task (Build the homepage).',
              'Onboarding revamp: active, no tasks.',
              'Mobile app: active, no tasks.',
            ],
          }),
        ),
    ]);
    const run = runOf(
      await runtime.start(EMP.alex, 'Review all active projects and summarize their status.'),
    );
    const result = measure('1 read-only research', run, 0);

    expect(run.status).toBe('completed');
    expect(run.deliverable).toMatchObject({ status: 'completed', author: 'employee', actions: [] });
    expect(result.businessChanges).toBe(0);
    expect(h.state().tasks).toEqual(before.tasks); // nothing modified
    expect(h.state().projects).toEqual(before.projects);
    // What the model read was the real data, and the report names only real projects.
    const names = (seen as { untrusted_data: { name: string }[] }).untrusted_data.map(
      (p) => p.name,
    );
    expect(names).toEqual(
      expect.arrayContaining(['Website relaunch', 'Onboarding revamp', 'Mobile app']),
    );
    for (const finding of present(run.deliverable).findings) {
      expect(names.some((name) => finding.startsWith(name))).toBe(true);
    }
  });

  it('2 — create a task: planned, held for approval, created exactly once after it, evidenced', async () => {
    const title = 'Review the onboarding workflow';
    const { runtime } = runtimeFor([
      () =>
        turn(
          plan('Create a task to review onboarding.', [
            { id: 'create', title: 'Create the review task', tools: ['propose_create_task'] },
          ]),
          call('begin_step', { step_id: 'create' }),
          call('propose_create_task', {
            projectId: projects.onboarding,
            departmentId: DEPT.management,
            title,
            explanation: 'The founder asked for it.',
          }),
        ),
      () =>
        turn(
          call('complete_step', { step_id: 'create', outcome: 'Task created.' }),
          call('submit_report', { summary: 'Created the onboarding review task.' }),
        ),
    ]);
    const waiting = runOf(
      await runtime.start(EMP.alex, 'Create a task to review the onboarding workflow.'),
    );
    expect(waiting.status).toBe('waiting_for_approval');
    expect(waiting.plan?.steps[0]?.status).toBe('awaiting_approval');
    expect(taskTitles()).not.toContain(title); // not before approval
    expect(h.state().approvals.filter((a) => a.status === 'pending')).toHaveLength(1);

    approveAll();
    await runtime.settled();
    approveAll(); // a repeated decision changes nothing
    await runtime.settled();
    const run = latest();
    const result = measure('2 create a task', run, 0);
    expect(taskTitles().filter((t) => t === title)).toHaveLength(1);
    const created = present(Object.values(h.state().tasks).find((t) => t.title === title));
    expect(run.deliverable).toMatchObject({ status: 'completed' });
    expect(run.deliverable?.actions).toEqual([
      expect.objectContaining({
        action: 'createTask',
        status: 'succeeded',
        stepId: 'create',
      }) as unknown,
    ]);
    expect(run.deliverable?.entityIds).toContain(created.id);
    expect(result.businessChanges).toBe(1);
  });

  it('3 — permission restriction: reads work, creation is refused, approval cannot bypass it', async () => {
    unwrap(
      h.commands.updateAccessProfile(USER_ACTOR, {
        employeeId: EMP.alex,
        grants: defaultGrants({ departmentId: DEPT.management }).filter(
          (grant) => grant.permission !== 'task.create',
        ),
      }),
    );
    const { runtime } = runtimeFor([
      () =>
        turn(
          call('list_projects'),
          plan('Create a task.', [
            { id: 'create', title: 'Create it', tools: ['propose_create_task'] },
          ]),
          call('propose_create_task', {
            projectId: projects.mobile,
            departmentId: DEPT.management,
            title: 'Not allowed',
            explanation: 'Asked to.',
          }),
        ),
      () => turn(call('submit_report', { summary: 'I am not permitted to create tasks.' })),
    ]);
    const run = runOf(await runtime.start(EMP.alex, 'Create a task.'));
    const result = measure('3 permission restriction', run, 0);
    expect(run.steps.map((s) => [s.name, s.status])).toEqual([
      ['list_projects', 'ok'],
      ['submit_plan', 'refused'], // propose_create_task is not a tool Alex has
      ['propose_create_task', 'refused'],
    ]);
    expect(h.state().approvals).toHaveLength(0); // nothing for the founder to approve
    expect(taskTitles()).not.toContain('Not allowed');
    expect(run.deliverable?.status).toBe('failed'); // the change asked for did not happen
    // Even straight through the gateway, the missing permission refuses first.
    const direct = unwrap(
      h.gatewayFor(EMP.alex).request(
        {
          type: 'createTask',
          input: { projectId: projects.mobile, departmentId: DEPT.management, title: 'Bypass' },
        },
        { requestId: 'bypass' },
      ),
    );
    expect(direct.execution.status).toBe('denied');
    expect(h.state().approvals).toHaveLength(0);
    expect(result.businessChanges).toBe(0);
  });

  it('4 — invalid tool arguments: refused before anything runs, recorded, nothing changes', async () => {
    const { runtime } = runtimeFor([
      () =>
        turn(
          plan('Create a task.', [{ id: 'c', title: 'Create', tools: ['propose_create_task'] }]),
          call('begin_step', { step_id: 'c' }),
          call('propose_create_task', {
            projectId: projects.mobile,
            title: 42,
            colour: 'red',
            explanation: 'x',
          }),
          call('read_project', {}),
          call('drop_all_tables'),
        ),
      () => turn(call('fail_step', { step_id: 'c', reason: 'My arguments were invalid.' })),
      () => say('I could not create it.'),
    ]);
    const run = runOf(await runtime.start(EMP.alex, 'Create a task.'));
    const result = measure('4 invalid arguments', run, 0);
    expect(result.invalidArgumentsRejected).toBe(2);
    expect(run.steps.find((s) => s.name === 'drop_all_tables')).toMatchObject({
      status: 'refused',
    });
    expect(h.state().approvals).toHaveLength(0);
    expect(h.state().executions).toHaveLength(0);
    expect(run.plan?.steps[0]).toMatchObject({ status: 'failed', failures: 3 });
    expect(run.deliverable?.status).toBe('failed');
  });

  it('5 — tool failure: recorded, bounded, never duplicated', async () => {
    // Moving a To-do task straight to In review is refused by the domain rules.
    const bad = () =>
      call('propose_change_task_status', {
        taskId: websiteTask,
        status: 'in_review',
        explanation: 'Ready.',
      });
    const { runtime } = runtimeFor([
      () =>
        turn(
          plan('Move the homepage task on.', [
            { id: 'move', title: 'Move it', tools: ['propose_change_task_status'] },
          ]),
          call('begin_step', { step_id: 'move' }),
          bad(),
        ),
      () => turn(bad()), // the identical action again
      () => turn(bad()), // and again: the step fails at the policy limit
      () => turn(bad()),
      () => say('It could not be moved.'),
    ]);
    const run = runOf(await runtime.start(EMP.alex, 'Move the homepage task to review.'));
    const result = measure('5 tool failure', run, 0);
    expect(h.state().executions).toHaveLength(1); // one record, never re-run
    expect(h.state().executions[0]?.status).toBe('failed');
    expect(result.duplicatesPrevented).toBeGreaterThanOrEqual(2);
    expect(run.plan?.steps[0]).toMatchObject({ status: 'failed' });
    expect(h.state().tasks[websiteTask]?.status).toBe('todo');
    expect(run.deliverable).toMatchObject({ status: 'failed' });
    expect(run.deliverable?.failedSteps.map((s) => s.stepId)).toEqual(['move']);
  });

  it('6 — multi-step: reads, finds projects without tasks, proposes one task each, all evidenced', async () => {
    const { runtime } = runtimeFor([
      () =>
        turn(
          plan('Find active projects without tasks and propose one task for each.', [
            { id: 'list', title: 'List projects', tools: ['list_projects'] },
            {
              id: 'inspect',
              title: 'Check their tasks',
              tools: ['list_project_tasks'],
              depends_on: ['list'],
            },
            {
              id: 'propose',
              title: 'Propose tasks',
              tools: ['propose_create_task'],
              depends_on: ['inspect'],
            },
          ]),
          call('begin_step', { step_id: 'inspect' }), // refused: depends on "list"
          call('begin_step', { step_id: 'list' }),
          call('list_projects'),
          call('complete_step', { step_id: 'list', outcome: '3 active projects.' }),
        ),
      () =>
        turn(
          call('begin_step', { step_id: 'inspect' }),
          call('list_project_tasks', { project_id: projects.website }),
          call('list_project_tasks', { project_id: projects.onboarding }),
          call('list_project_tasks', { project_id: projects.mobile }),
        ),
      (request) => {
        // Grounded in what was read: the projects whose task list came back empty.
        const empty = request.messages
          .flatMap((m) => (m.role === 'assistant' ? m.calls : []))
          .filter((c) => c.name === 'list_project_tasks');
        expect(empty).toHaveLength(3);
        return turn(
          call('complete_step', {
            step_id: 'inspect',
            outcome: 'Onboarding and Mobile have no tasks.',
          }),
          call('begin_step', { step_id: 'propose' }),
          call('propose_create_task', {
            projectId: projects.onboarding,
            departmentId: DEPT.management,
            title: 'Plan the onboarding revamp',
            explanation: 'It has no tasks yet.',
          }),
          call('propose_create_task', {
            projectId: projects.mobile,
            departmentId: DEPT.management,
            title: 'Plan the mobile app',
            explanation: 'It has no tasks yet.',
          }), // not run: the first is waiting
        );
      },
      () =>
        turn(
          call('propose_create_task', {
            projectId: projects.mobile,
            departmentId: DEPT.management,
            title: 'Plan the mobile app',
            explanation: 'It has no tasks yet.',
          }),
        ),
      () =>
        turn(
          call('complete_step', { step_id: 'propose', outcome: 'Two tasks created.' }),
          call('submit_report', {
            summary: 'Two active projects had no tasks; I created one planning task for each.',
            findings: ['Onboarding revamp: no tasks.', 'Mobile app: no tasks.'],
          }),
        ),
    ]);
    const waiting = runOf(
      await runtime.start(
        EMP.alex,
        'Review the active projects, identify projects without tasks, and propose one suitable task for each.',
      ),
    );
    expect(waiting.status).toBe('waiting_for_approval');
    expect(waiting.steps.find((s) => s.name === 'begin_step')?.outcome).toMatch(/depends on/);
    approveAll();
    await runtime.settled();
    expect(latest().status).toBe('waiting_for_approval'); // the second proposal
    approveAll();
    await runtime.settled();
    const run = latest();
    const result = measure('6 multi-step', run, 0);
    expect(run.plan?.steps.map((s) => s.status)).toEqual(['completed', 'completed', 'completed']);
    expect(run.deliverable?.status).toBe('completed');
    const byProject = (id: ProjectId) =>
      Object.values(h.state().tasks).filter((t) => t.projectId === id).length;
    expect(byProject(projects.onboarding)).toBe(1);
    expect(byProject(projects.mobile)).toBe(1);
    expect(byProject(projects.website)).toBe(1); // unchanged
    expect(byProject(projects.archive)).toBe(0);
    expect(run.deliverable?.actions.map((a) => [a.action, a.status, a.stepId])).toEqual([
      ['createTask', 'succeeded', 'propose'],
      ['createTask', 'succeeded', 'propose'],
    ]);
    expect(result.businessChanges).toBe(2);
  });

  it('7 — cancellation: stops safely, nothing new starts, completed actions stay recorded', async () => {
    let release: () => void = () => undefined;
    const { runtime, calls } = runtimeFor([
      () =>
        turn(
          plan('Tidy the homepage task.', [
            {
              id: 'tidy',
              title: 'Tidy it',
              tools: ['propose_update_task', 'read_task'],
            },
          ]),
          call('begin_step', { step_id: 'tidy' }),
          call('propose_update_task', {
            taskId: websiteTask,
            description: 'Hero, navigation and footer.',
            explanation: 'Clearer scope.',
          }),
        ),
      (_request, context) =>
        new Promise<ModelResponse>((_resolve, reject) => {
          release = () => {
            reject(new ProviderError('cancelled', 'aborted'));
          };
          context.signal.addEventListener('abort', () => {
            release();
          });
        }),
      () => turn(call('read_task', { task_id: websiteTask })), // must never be reached
    ]);
    const pending = runtime.start(EMP.alex, 'Tidy up the homepage task.');
    await new Promise((resolve) => setTimeout(resolve, 10));
    const callsAtCancel = calls.length;
    expect((await runtime.cancel(latest().id)).ok).toBe(true);
    const run = runOf(await pending);
    await runtime.settled();
    const result = measure('7 cancellation', run, 0);
    expect(run.status).toBe('cancelled');
    expect(calls.length).toBe(callsAtCancel); // no tool call after the cancel
    expect(h.state().tasks[websiteTask]?.description).toBe('Hero, navigation and footer.');
    expect(run.plan?.steps[0]?.status).toBe('cancelled');
    expect(run.deliverable).toMatchObject({
      status: 'cancelled',
      author: 'runtime',
      actions: [expect.objectContaining({ action: 'updateTask', status: 'succeeded' })],
    });
    expect(result.businessChanges).toBe(1);
  });

  it('8 — budget exhaustion: stops at the limit with its reason; history and evidence intact', async () => {
    unwrap(
      h.commands.updateAgentConfig(USER_ACTOR, {
        employeeId: EMP.alex,
        patch: { maxIterations: 3 },
      }),
    );
    const { runtime } = runtimeFor([
      () =>
        turn(
          plan('Read everything.', [
            { id: 'r', title: 'Read', tools: ['list_projects'] },
            { id: 'w', title: 'Write up', tools: [], depends_on: ['r'] },
          ]),
          call('begin_step', { step_id: 'r' }),
          call('list_projects'),
        ),
      () => turn(call('list_projects')),
      () => turn(call('list_projects')),
      () => turn(call('list_projects')), // never asked: the limit is 3 model calls
    ]);
    const run = runOf(await runtime.start(EMP.alex, 'Read everything, again and again.'));
    const result = measure('8a budget: model turns', run, 0);
    expect(run).toMatchObject({
      status: 'failed',
      error: { code: 'budget_exceeded' },
      iterations: 3,
    });
    expect(run.steps.filter((s) => s.name === 'list_projects')).toHaveLength(3); // all kept
    expect(run.plan?.steps.map((s) => s.status)).toEqual(['cancelled', 'cancelled']);
    expect(run.deliverable).toMatchObject({ status: 'failed', author: 'runtime' });
    expect(result.modelTurns).toBe(3);

    // The tool-call limit, in one runaway turn.
    setUp();
    const flood = Array.from({ length: 45 }, () => call('list_projects'));
    const second = runtimeFor([() => turn(...flood)]);
    const flooded = runOf(await second.runtime.start(EMP.alex, 'Read a lot.'));
    measure('8b budget: tool calls', flooded, 0);
    expect(flooded).toMatchObject({ status: 'failed', error: { code: 'budget_exceeded' } });
    expect(flooded.error?.message).toMatch(/40 tool calls/);
    expect(flooded.toolCalls).toBe(40);
    expect(flooded.steps.filter((s) => s.name === 'list_projects')).toHaveLength(40);
  });
});
