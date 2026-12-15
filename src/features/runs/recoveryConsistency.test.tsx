// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appRoutes } from '@/app/routes';
import { commands, gatewayFor, runRecorder } from '@/commands';
import type { EmployeeId, ExecutionId } from '@/domain/ids';
import { defaultGrants } from '@/domain/rules/access';
import { USER_ACTOR, type Run } from '@/domain/types';
import type { ModelResponse } from '@/runtime/provider';
import { useToastStore } from '@/components/toast/toastStore';
import { getRuns } from '@/stores/runs';
import { useUiStore } from '@/stores/uiStore';
import { getWorkspace } from '@/stores/workspace';
import { EMP } from '@/test/factories';
import { present, unwrap } from '@/test/harness';
import { freshWorkspace } from '@/test/render';

/*
 * R7.7: Continue and Retry are offered in the same situations on every screen, and only
 * when the command would accept them in that situation. Real pages, stores, commands,
 * gateway and runtime; only the model is a scripted test double.
 */

const script = vi.hoisted(() => ({ steps: [] as (() => unknown)[] }));

vi.mock('@/app/agentRuntime', async () => {
  const { gatewayFor, readerFor, runRecorder } = await import('@/commands');
  const { createAgentRuntime } = await import('@/runtime/runtime');
  const { createMutableProviderRegistry } = await import('@/runtime/provider');
  const { getWorkspace: read, subscribeWorkspace } = await import('@/stores/workspace');
  const providers = createMutableProviderRegistry([
    {
      id: 'gemini',
      label: 'Test double',
      reportsCost: false,
      checkReady: () => Promise.resolve({ ok: true }),
      complete: () => {
        const next = script.steps.shift();
        return Promise.resolve(
          (next
            ? next()
            : {
                text: 'Done.',
                calls: [],
                usage: { inputTokens: 1, outputTokens: 1 },
                stopReason: 'end',
                raw: null,
              }) as ModelResponse,
        );
      },
    },
  ]);
  const agentRuntime = createAgentRuntime({
    gatewayFor,
    readerFor,
    configFor: (id) => read().agentConfigs[id],
    providers,
    runs: runRecorder,
    onWorkspaceChange: (listener) =>
      subscribeWorkspace(() => {
        listener();
      }),
    clock: { now: () => new Date().toISOString() },
    canPersist: () => true,
  });
  const { toolForAction } = await import('@/runtime/tools');
  return {
    agentRuntime,
    providers,
    toolForAction,
    refreshProviders: () => Promise.resolve(),
    startAgentServices: () => () => undefined,
  };
});

vi.mock('@/game/createGame', () => ({
  createGame: () => ({
    setViewModel: vi.fn(),
    zoomBy: vi.fn(),
    setVirtualDirection: vi.fn(),
    setPaused: vi.fn(),
    setViewportInset: vi.fn(),
    trackMarkers: vi.fn(),
    focusEmployee: vi.fn(() => true),
    recenter: vi.fn(),
    setBackdrop: vi.fn(),
    select: vi.fn(),
    destroy: vi.fn(),
  }),
}));

const say = (text: string): ModelResponse => ({
  text,
  calls: [],
  usage: { inputTokens: 1, outputTokens: 1 },
  stopReason: 'end',
  raw: null,
});

beforeEach(async () => {
  script.steps.length = 0;
  localStorage.clear();
  useUiStore.getState().reset();
  useToastStore.setState({ toasts: [] });
  await freshWorkspace();
});

const setAccess = (employeeId: EmployeeId, status: 'active' | 'suspended') => {
  unwrap(
    commands.updateAccessProfile(USER_ACTOR, {
      employeeId,
      status,
      grants: defaultGrants({
        departmentId: present(getWorkspace().employees[employeeId]).departmentId,
      }),
    }),
  );
};
const enable = (employeeId: EmployeeId) => {
  setAccess(employeeId, 'active');
  unwrap(
    commands.updateAgentConfig(USER_ACTOR, {
      employeeId,
      patch: { provider: 'gemini', model: 'model-a' },
    }),
  );
};

/** A real, validated run record, written by the recorder the runtime uses. */
const recordRun = (fields: Partial<Run> = {}, during?: (run: Run) => Partial<Run>): Run => {
  const now = new Date().toISOString();
  const started: Run = {
    id: runRecorder.newId(),
    employeeId: EMP.sarah,
    origin: 'instruction',
    instruction: 'Write the launch copy.',
    messageId: null,
    retryOf: null,
    continuesRunId: null,
    link: null,
    status: 'preparing',
    providerId: 'gemini',
    model: 'model-a',
    startedAt: now,
    updatedAt: now,
    endedAt: null,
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
  };
  const { origin, instruction, employeeId, link, retryOf, ...rest } = { ...started, ...fields };
  const first = { ...started, origin, instruction, employeeId, link, retryOf };
  unwrap(runRecorder.record(first));
  return unwrap(
    runRecorder.record({
      ...first,
      ...rest,
      id: first.id,
      status: fields.status ?? 'failed',
      endedAt: now,
      error:
        fields.error === undefined
          ? { code: 'rate_limited', message: 'Too many requests.' }
          : fields.error,
      ...during?.(first),
    }),
  );
};

/** A launched two-part plan in a project, and Sarah's failed run for its first part. */
function launched() {
  const project = unwrap(commands.createProject(USER_ACTOR, { name: 'Website relaunch' }));
  const draft = unwrap(
    commands.createPlan(USER_ACTOR, {
      objective: 'Launch the new website',
      projectId: project.id,
      assignments: [
        { id: 'a1', title: 'Write the copy', employeeId: EMP.sarah },
        { id: 'a2', title: 'Build the page', employeeId: EMP.ryan, dependsOn: ['a1'] },
      ],
    }),
  );
  const plan = unwrap(commands.launchPlan(USER_ACTOR, { planId: draft.id }));
  const taskId = present(plan.assignments[0]?.taskId ?? undefined);
  const run = recordRun({
    link: { kind: 'assignment', planId: plan.id, assignmentId: 'a1' },
  });
  return { project, plan, taskId, run };
}

const show = (path: string) => {
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  const view = render(<RouterProvider router={router} />);
  return { router, ...view };
};
type Work = ReturnType<typeof launched>;

/** Whether each screen offers Continue for the run, right now. */
async function continueOffered({ run, plan }: Work) {
  const onRun = show(`/runs/${run.id}`);
  await screen.findByRole('region', { name: 'What you can do' });
  const runPage = screen.queryByRole('button', { name: /^Continue/ }) !== null;
  onRun.unmount();
  const onPlan = show(`/workforce/plans/${plan.id}`);
  await screen.findByRole('heading', { name: 'Consolidated report' });
  const planPage = screen.queryByRole('button', { name: /^Continue/ }) !== null;
  onPlan.unmount();
  return { runPage, planPage };
}
const otherRunOf = (employeeId: EmployeeId) => {
  const now = new Date().toISOString();
  const run = present(getRuns().at(-1));
  unwrap(
    runRecorder.record({
      ...run,
      id: runRecorder.newId(),
      employeeId,
      instruction: 'Something else.',
      link: null,
      status: 'preparing',
      startedAt: now,
      endedAt: null,
      error: null,
    }),
  );
};

/** Each situation, what is done to the records, and whether Continue makes sense then. */
const SITUATIONS: readonly (readonly [string, (work: Work) => void, boolean])[] = [
  ['an unresolved failure', () => undefined, true],
  [
    'its task is done',
    ({ taskId }) => {
      for (const status of ['in_progress', 'in_review', 'done'] as const)
        unwrap(commands.changeTaskStatus(USER_ACTOR, { taskId, status }));
    },
    false,
  ],
  [
    'its task was cancelled',
    ({ taskId }) => {
      unwrap(commands.changeTaskStatus(USER_ACTOR, { taskId, status: 'cancelled' }));
    },
    false,
  ],
  [
    'its task was given to someone else',
    ({ taskId }) => {
      unwrap(
        commands.assignTask(USER_ACTOR, {
          taskId,
          assigneeId: EMP.ryan,
          allowCrossDepartment: true,
        }),
      );
    },
    false,
  ],
  [
    'its task was deleted',
    ({ taskId }) => {
      unwrap(commands.deleteTask(USER_ACTOR, { taskId }));
    },
    true,
  ],
  [
    'its plan was closed',
    ({ plan }) => {
      unwrap(commands.closePlan(USER_ACTOR, { planId: plan.id }));
    },
    false,
  ],
  [
    'its plan was cancelled',
    ({ plan }) => {
      unwrap(commands.cancelPlan(USER_ACTOR, { planId: plan.id }));
    },
    false,
  ],
  [
    'the employee’s access is suspended',
    () => {
      setAccess(EMP.sarah, 'suspended');
    },
    false,
  ],
  [
    'the employee works on something else',
    () => {
      otherRunOf(EMP.sarah);
    },
    false,
  ],
];

describe('Continue, on the run page and the plan page', () => {
  it.each(SITUATIONS)(
    '%s: both screens agree, and the command accepts what is offered',
    async (_name, change, offered) => {
      const work = launched();
      enable(EMP.sarah);
      change(work);
      const shown = await continueOffered(work);
      expect(shown).toEqual({ runPage: offered, planPage: offered });
      if (!offered) return;
      const { agentRuntime } = await import('@/app/agentRuntime');
      script.steps.push(() => say('Done.'));
      expect(await agentRuntime.continueRun(work.run.id)).toMatchObject({ ok: true });
    },
  );

  it('already continued: neither screen offers it again, and the failed run is untouched', async () => {
    const work = launched();
    enable(EMP.sarah);
    const { agentRuntime } = await import('@/app/agentRuntime');
    script.steps.push(() => say('Done.'));
    await agentRuntime.continueRun(work.run.id);
    await agentRuntime.settled();
    expect(await continueOffered(work)).toEqual({ runPage: false, planPage: false });
    expect(getRuns().find((item) => item.id === work.run.id)).toBe(work.run);
  });

  it('pressed many times on the plan page it starts one run, and stays on the plan', async () => {
    const work = launched();
    enable(EMP.sarah);
    script.steps.push(() => say('Done.'));
    const { router } = show(`/workforce/plans/${work.plan.id}`);
    const button = await screen.findByRole('button', { name: 'Continue assignment' });
    act(() => {
      for (let i = 0; i < 5; i++) button.click();
    });
    const { agentRuntime } = await import('@/app/agentRuntime');
    await waitFor(() => {
      expect(getRuns().some((item) => item.continuesRunId === work.run.id)).toBe(true);
    });
    await agentRuntime.settled();
    expect(getRuns().filter((item) => item.continuesRunId === work.run.id)).toHaveLength(1);
    expect(router.state.location.pathname).toBe(`/workforce/plans/${work.plan.id}`);
  });

  it('while the page is open: the button goes as soon as the work is settled elsewhere', async () => {
    const work = launched();
    enable(EMP.sarah);
    show(`/workforce/plans/${work.plan.id}`);
    await screen.findByRole('button', { name: 'Continue assignment' });
    act(() => {
      unwrap(commands.changeTaskStatus(USER_ACTOR, { taskId: work.taskId, status: 'cancelled' }));
    });
    expect(screen.queryByRole('button', { name: 'Continue assignment' })).toBeNull();
  });

  it('when it is not possible the plan page says why, in the run page’s words', async () => {
    const work = launched();
    setAccess(EMP.sarah, 'suspended');
    show(`/workforce/plans/${work.plan.id}`);
    const note = await screen.findByText(/^Continuing is not available\./);
    expect(note).toHaveTextContent('AI access is suspended.');
  });
});

/* ───────── Retry of one action: run page and run cards ───────── */

/** Sarah's run whose one action the workflow refused (to do → in review), as recorded. */
function failedAction(link: Run['link'], taskId: string, status: Run['status'] = 'failed') {
  let executionId = null as ExecutionId | null;
  const run = recordRun(
    { link, status, ...(status === 'completed' ? { error: null } : {}) },
    (first) => {
      const { execution } = unwrap(
        gatewayFor(EMP.sarah).request(
          { type: 'changeTaskStatus', input: { taskId: taskId as never, status: 'in_review' } },
          { requestId: `${first.id}:1` },
        ),
      );
      expect(execution.status).toBe('failed');
      executionId = execution.id;
      return {
        steps: [
          {
            at: first.startedAt,
            kind: 'action',
            name: 'changeTaskStatus',
            input: execution.summary,
            outcome: execution.error?.message ?? '',
            status: execution.status,
            executionId: execution.id,
          },
        ],
      };
    },
  );
  return { run, executionId: present(executionId ?? undefined) };
}
async function retryOffered(run: Run) {
  const onRun = show(`/runs/${run.id}`);
  await screen.findByRole('region', { name: 'What you can do' });
  const runPage = screen.queryByRole('button', { name: /^Retry this action/ }) !== null;
  onRun.unmount();
  const list = show('/runs');
  const card = await screen.findByRole('article', { name: /Run: Write the launch copy/ });
  act(() => {
    within(card)
      .getByRole('button', { name: /^Show 1 step/ })
      .click();
  });
  const runCard = within(card).queryByRole('button', { name: 'Retry' }) !== null;
  list.unmount();
  return { runPage, runCard };
}

describe('Retry, on the run page and in run cards', () => {
  const setup = () => {
    enable(EMP.sarah);
    const project = unwrap(commands.createProject(USER_ACTOR, { name: 'Website relaunch' }));
    const draft = unwrap(
      commands.createPlan(USER_ACTOR, {
        objective: 'Launch the new website',
        projectId: project.id,
        assignments: [{ id: 'a1', title: 'Write the copy', employeeId: EMP.sarah }],
      }),
    );
    const plan = unwrap(commands.launchPlan(USER_ACTOR, { planId: draft.id }));
    const taskId = present(plan.assignments[0]?.taskId ?? undefined);
    return {
      project,
      plan,
      taskId,
      ...failedAction({ kind: 'assignment', planId: plan.id, assignmentId: 'a1' }, taskId),
    };
  };
  it.each(SITUATIONS)(
    '%s: both screens agree, and the command accepts what is offered',
    async (name, change) => {
      const work = setup();
      change(work);
      const { runPage, runCard } = await retryOffered(work.run);
      expect(runCard).toBe(runPage);
      const { agentRuntime } = await import('@/app/agentRuntime');
      if (runPage) {
        expect(await agentRuntime.retryAction(work.run.id, work.executionId)).toMatchObject({
          ok: true,
          run: { retryOf: work.executionId },
        });
      }
      expect(runPage).toBe(name === 'an unresolved failure' || name === 'its task was deleted');
    },
  );

  it('once retried, neither offers it again', async () => {
    const work = setup();
    const { agentRuntime } = await import('@/app/agentRuntime');
    await agentRuntime.retryAction(work.run.id, work.executionId);
    const page = show(`/runs/${work.run.id}`);
    await screen.findByRole('region', { name: 'What you can do' });
    expect(screen.queryByRole('button', { name: /^Retry this action/ })).toBeNull();
    page.unmount();
    expect(getRuns().filter((item) => item.retryOf === work.executionId)).toHaveLength(1);
    expect(getRuns().find((item) => item.id === work.run.id)).toBe(work.run);
  });

  it('pressed many times in a card it runs the action once', async () => {
    const work = setup();
    unwrap(commands.changeTaskStatus(USER_ACTOR, { taskId: work.taskId, status: 'in_progress' }));
    show('/runs');
    const card = await screen.findByRole('article', { name: /Run: Write the launch copy/ });
    act(() => {
      within(card)
        .getByRole('button', { name: /^Show 1 step/ })
        .click();
    });
    const button = within(card).getByRole('button', { name: 'Retry' });
    act(() => {
      for (let i = 0; i < 5; i++) button.click();
    });
    await waitFor(() => {
      expect(getWorkspace().tasks[work.taskId]?.status).toBe('in_review');
    });
    expect(getRuns().filter((item) => item.retryOf === work.executionId)).toHaveLength(1);
    expect(
      getWorkspace().executions.filter((item) => item.retryOf === work.executionId),
    ).toHaveLength(1);
  });
});

describe('Reassign, on the plan page', () => {
  it('is offered only before a start and while the task can still change', async () => {
    const work = launched();
    const view = show(`/workforce/plans/${work.plan.id}`);
    await screen.findByRole('heading', { name: 'Consolidated report' });
    // The first part has a run; the second has not started.
    expect(screen.getAllByLabelText('Owner (not started yet)')).toHaveLength(1);
    const second = present(work.plan.assignments[1]?.taskId ?? undefined);
    act(() => {
      unwrap(commands.changeTaskStatus(USER_ACTOR, { taskId: second, status: 'cancelled' }));
    });
    expect(screen.queryByLabelText('Owner (not started yet)')).toBeNull();
    view.unmount();
    expect(
      commands.reassignAssignment(USER_ACTOR, {
        planId: work.plan.id,
        assignmentId: 'a2',
        employeeId: EMP.alex,
        notStarted: true,
      }),
    ).toMatchObject({ ok: false });
  });
});
