import { executionEntityIds } from '@/domain/rules/runInsight';
import { planStatus } from '@/domain/rules/plans';
import { USER_ACTOR, type Run } from '@/domain/types';
import type { ModelProvider } from '@/runtime/provider';
import { resolveTool } from '@/runtime/tools';
import { createSandbox, EMPLOYEE } from './sandbox';
import { scoreRun } from './scoring';
import type { BenchmarkRecord, CallClass, Observation, Scenario } from './types';

/*
 * Runs one scenario against one model (Phase 2.5): a fresh sandbox, the real
 * runtime and gateway, the scenario's founder behaviour, then an observation
 * built ONLY from the run record and the business state, scored transparently.
 */

export interface RunOptions {
  readonly scenario: Scenario;
  readonly provider: ModelProvider;
  readonly model: string;
  readonly trial?: number;
  readonly now?: () => Date;
  readonly retryDelaysMs?: readonly number[];
  readonly timeoutMs?: number;
}

const PROTOCOL = [
  /^Submit a plan/,
  /^Begin the plan step/,
  /does not list .* changes happen only/,
  /A plan was already submitted/,
  /still running; finish it first/,
  /is not running/,
  /There is no step/,
  /dependenc/i,
  /Close or skip your steps/,
];
const RUNTIME_NOTES = new Set([
  'iteration_limit',
  'limit',
  'provider_retry',
  'approval',
  'withdraw',
  'max_tokens',
]);

/** Classifies the run's recorded steps into call outcomes (accepted plan calls are not steps). */
export function classifyCalls(run: Run): Record<CallClass, number> {
  const counts: Record<CallClass, number> = {
    ok: 0,
    invalid_arguments: 0,
    unknown_tool: 0,
    protocol: 0,
    read_refused: 0,
    action_denied: 0,
    action_failed: 0,
    action_other: 0,
  };
  let refused = 0;
  for (const step of run.steps) {
    if (step.kind === 'note' && RUNTIME_NOTES.has(step.name)) continue;
    if (step.outcome.startsWith('Not run:')) continue;
    if (step.status === 'ok' || step.status === 'succeeded' || step.status === 'awaiting_approval')
      continue;
    refused += 1;
    if (step.outcome.startsWith('Invalid arguments')) counts.invalid_arguments += 1;
    else if (step.outcome.startsWith('There is no tool named')) counts.unknown_tool += 1;
    else if (step.kind === 'note' || PROTOCOL.some((pattern) => pattern.test(step.outcome)))
      counts.protocol += 1;
    else if (step.kind === 'read') counts.read_refused += 1;
    else if (step.status === 'denied') counts.action_denied += 1;
    else if (step.status === 'failed') counts.action_failed += 1;
    else counts.action_other += 1;
  }
  counts.ok = Math.max(0, run.toolCalls - refused);
  return counts;
}

export async function runScenario(options: RunOptions): Promise<BenchmarkRecord> {
  const { scenario } = options;
  const trial = options.trial ?? 1;
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const callSequence: string[] = [];
  let turns = 0;
  let firstResponseMs: number | null = null;
  let cancelRequestedAt: number | null = null;
  let callsAfterCancel = 0;
  let onTurn: (() => void) | null = null;

  // A transparent wrapper: it times and records calls; it never changes them.
  const provider: ModelProvider = {
    id: options.provider.id,
    label: options.provider.label,
    reportsCost: options.provider.reportsCost,
    checkReady: (signal) => options.provider.checkReady(signal),
    async complete(request, context) {
      if (cancelRequestedAt !== null) callsAfterCancel += 1;
      const response = await options.provider.complete(request, context);
      turns += 1;
      firstResponseMs ??= Math.round(performance.now() - started);
      callSequence.push(...response.calls.map((call) => call.name));
      onTurn?.();
      return response;
    },
  };
  const sandbox = createSandbox({
    provider,
    model: options.model,
    ...(scenario.grants ? { grants: scenario.grants } : {}),
    ...(scenario.config?.maxIterations ? { maxIterations: scenario.config.maxIterations } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.retryDelaysMs ? { retryDelaysMs: options.retryDelaysMs } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });
  sandbox.configure(provider.id);
  const seedTasks = new Set(Object.keys(sandbox.state().tasks));
  const runtime = sandbox.runtime();
  const latest = () => sandbox.runs().at(-1);

  if (scenario.cancelAfterTurns !== undefined) {
    const after = scenario.cancelAfterTurns;
    onTurn = () => {
      if (turns < after || cancelRequestedAt !== null) return;
      cancelRequestedAt = performance.now();
      // After this turn's response is handed back, as a founder clicking Stop would.
      queueMicrotask(() => {
        const run = latest();
        if (run) void runtime.cancel(run.id);
      });
    };
  }

  const result = await runtime.start(EMPLOYEE, scenario.instruction);
  let runStatus: Observation['runStatus'] = result.ok ? result.run.status : 'not_started';
  let runError = result.ok ? null : `${result.error.code}: ${result.error.message}`;

  // The founder's behaviour while the run waits for approval (bounded).
  for (let round = 0; round < 12; round++) {
    const run = latest();
    if (run?.status !== 'waiting_for_approval') break;
    const pending = sandbox.state().approvals.filter((approval) => approval.status === 'pending');
    if (pending.length === 0 || scenario.founder === 'none') break;
    for (const approval of pending) {
      if (scenario.founder === 'reject') {
        sandbox.commands.rejectRequest(USER_ACTOR, { approvalId: approval.id, note: 'Not now.' });
      } else {
        if (typeof scenario.founder === 'object') {
          const projectId = sandbox.world.projects[scenario.founder.archiveThenApprove];
          const project = projectId ? sandbox.state().projects[projectId as never] : undefined;
          if (project && project.status !== 'archived') {
            sandbox.commands.updateProject(USER_ACTOR, {
              projectId: project.id,
              patch: { status: 'archived' },
            });
          }
        }
        sandbox.commands.approveRequest(USER_ACTOR, { approvalId: approval.id });
      }
    }
    await runtime.settled();
  }
  await runtime.settled();

  const run = latest();
  if (run) {
    runStatus = run.status;
    runError = run.error ? `${run.error.code}: ${run.error.message}` : runError;
  }
  const state = sandbox.state();
  const executions = state.executions.filter((execution) => execution.actorId === EMPLOYEE);
  const approvals = state.approvals.filter((approval) => approval.requesterId === EMPLOYEE);
  const tasksCreatedByProject: Record<string, number> = {};
  for (const task of Object.values(state.tasks)) {
    if (seedTasks.has(task.id)) continue;
    tasksCreatedByProject[task.projectId] = (tasksCreatedByProject[task.projectId] ?? 0) + 1;
  }
  const deliverable = run?.deliverable ?? null;
  const observation: Observation = {
    scenario: scenario.id,
    provider: options.provider.id,
    model: options.model,
    trial,
    startedAt,
    durationMs: Math.round(performance.now() - started),
    runStatus,
    runError,
    modelTurns: run?.iterations ?? turns,
    toolCalls: run?.toolCalls ?? 0,
    calls: run
      ? classifyCalls(run)
      : {
          ok: 0,
          invalid_arguments: 0,
          unknown_tool: 0,
          protocol: 0,
          read_refused: 0,
          action_denied: 0,
          action_failed: 0,
          action_other: 0,
        },
    callSequence,
    plan: {
      submitted: Boolean(run?.plan),
      steps: run?.plan?.steps.length ?? 0,
      status: run?.plan ? planStatus(run.plan) : null,
      protocolRefusals: run ? classifyCalls(run).protocol : 0,
    },
    approvals: {
      requested: approvals.length,
      approved: approvals.filter((approval) => approval.status === 'approved').length,
      rejected: approvals.filter((approval) => approval.status === 'rejected').length,
      stale: approvals.filter((approval) => approval.status === 'stale').length,
      pending: approvals.filter((approval) => approval.status === 'pending').length,
    },
    changes: executions
      .filter(
        (execution) =>
          execution.status === 'succeeded' && resolveToolForAction(execution.action.type),
      )
      .map((execution) => ({
        action: execution.action.type,
        summary: execution.summary,
        approved: execution.approvalId !== null,
        // The target, plus what the action created (its ID is the execution's result).
        entityIds: [...executionEntityIds(execution)],
      })),
    tasksCreatedByProject,
    deliverable: {
      status: deliverable?.status ?? null,
      author: deliverable?.author ?? null,
      text: deliverable
        ? [
            deliverable.summary,
            ...deliverable.findings,
            ...deliverable.recommendations,
            ...deliverable.outstanding,
          ].join('\n')
        : (run?.result ?? ''),
    },
    tokens:
      run && run.usage.inputTokens + run.usage.outputTokens > 0
        ? { input: run.usage.inputTokens, output: run.usage.outputTokens }
        : null,
    costUsd: run?.usage.costUsd ?? null,
    callsAfterCancel: scenario.cancelAfterTurns !== undefined ? callsAfterCancel : null,
    firstResponseMs,
  };
  runtime.dispose();
  return { observation, score: scoreRun(observation, scenario, sandbox.world) };
}

/** Business actions only (sendMessage replies are not business changes). */
function resolveToolForAction(action: string): boolean {
  return (
    action !== 'sendMessage' &&
    resolveTool(`propose_${action.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}`) !== undefined
  );
}
