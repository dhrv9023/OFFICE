// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appRoutes } from '@/app/routes';
import { commands, gatewayFor, runRecorder } from '@/commands';
import type { EmployeeId, ExecutionId, TaskId } from '@/domain/ids';
import { defaultGrants } from '@/domain/rules/access';
import { runContext } from '@/domain/rules/runContext';
import { USER_ACTOR, type Run } from '@/domain/types';
import { ProviderError, type ModelResponse } from '@/runtime/provider';
import { useToastStore } from '@/components/toast/toastStore';
import { getRuns } from '@/stores/runs';
import { useUiStore } from '@/stores/uiStore';
import { getWorkspace } from '@/stores/workspace';
import { DEPT, EMP } from '@/test/factories';
import { present, unwrap } from '@/test/harness';
import { freshWorkspace } from '@/test/render';
import { RunContext } from './RunContext';

/*
 * R7.5: inspecting a failed run, through the real page, stores, commands, gateway and
 * runtime; only the model is a scripted test double. Nothing here mocks the rules
 * that decide whether a recovery action is accepted.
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

const renderAt = (path: string) => {
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  const view = render(<RouterProvider router={router} />);
  return { router, ...view };
};
const why = () => screen.findByRole('region', { name: 'Why it stopped' });
const what = () => screen.getByRole('region', { name: 'What it was for' });
const can = () => screen.getByRole('region', { name: 'What you can do' });
const entry = (label: string) =>
  present(what().querySelector<HTMLElement>(`[data-relation="${label}"]`) ?? undefined);
const toasts = () => useToastStore.getState().toasts.map((item) => item.title);

describe('failure inspection: context', () => {
  it('shows the failure, and links the employee, project, plan, assignment and task it names', async () => {
    const { project, plan, taskId, run } = launched();
    const before = JSON.stringify([getRuns(), getWorkspace()]);
    const { router } = renderAt(`/runs/${run.id}`);
    const section = await why();
    expect(within(section).getByText('Failed')).toBeTruthy();
    expect(within(section).getByText('Rate limited')).toBeTruthy();
    expect(within(section).getByText('Too many requests.')).toBeTruthy();
    expect(within(section).getByText('rate_limited')).toBeTruthy();
    expect(section.querySelector('[data-resolution]')).toHaveAttribute(
      'data-resolution',
      'unresolved',
    );

    expect(within(entry('Employee')).getByRole('link', { name: 'Sarah Chen' })).toHaveAttribute(
      'href',
      `/employees/${EMP.sarah}`,
    );
    expect(entry('Employee')).toHaveTextContent('UI/UX Designer');
    expect(entry('Employee')).toHaveAttribute('data-quality', 'direct');
    expect(within(entry('Project')).getByRole('link')).toHaveAttribute(
      'href',
      `/projects/${project.id}`,
    );
    expect(entry('Project')).toHaveAttribute('data-quality', 'derived');
    expect(entry('Project')).toHaveTextContent('The project of its task.');
    // The plan's own state is not the assignment's: one failed run does not fail the plan.
    expect(within(entry('Plan')).getByRole('link')).toHaveAttribute(
      'href',
      `/workforce/plans/${plan.id}`,
    );
    expect(entry('Plan')).toHaveTextContent(/Launch the new websiteLaunched/);
    expect(entry('Plan')).toHaveTextContent(/Write the copyNeeds you/);
    expect(entry('Plan')).toHaveTextContent('Owner now: Sarah Chen');
    expect(entry('Task')).toHaveTextContent(/Write the copyTo do/);

    // Opening it changed and started nothing.
    expect(JSON.stringify([getRuns(), getWorkspace()])).toBe(before);

    // The task opens over the run; closing it is back on the same run.
    fireEvent.click(within(entry('Task')).getByRole('button', { name: 'Write the copy' }));
    expect(router.state.location.pathname + router.state.location.search).toBe(
      `/runs/${run.id}?task=${taskId}`,
    );
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe(`/runs/${run.id}`);
    // So does following a link and going back.
    fireEvent.click(within(entry('Project')).getByRole('link'));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/projects/${project.id}`);
    });
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe(`/runs/${run.id}`);
    expect(await why()).toHaveTextContent('Too many requests.');
  });

  it('a dependent assignment names what it waits for', async () => {
    const { plan } = launched();
    const run = recordRun({
      employeeId: EMP.ryan,
      link: { kind: 'assignment', planId: plan.id, assignmentId: 'a2' },
    });
    renderAt(`/runs/${run.id}`);
    await why();
    expect(entry('Plan')).toHaveTextContent('After: Write the copy (needs you)');
  });

  it('a one-off run says nothing is linked, although its employee has other work', async () => {
    const { project } = launched();
    const run = recordRun({ instruction: `Look at ${project.name} (${project.id}).` });
    renderAt(`/runs/${run.id}`);
    await why();
    expect(entry('Project')).toHaveTextContent('No project is linked to this run.');
    expect(entry('Plan')).toHaveTextContent('No plan is linked to this run.');
    expect(entry('Task')).toHaveTextContent('No task is linked to this run.');
    expect(within(entry('Project')).queryByRole('link')).toBeNull();
  });

  it('missing records are said to be missing, and the failure stays readable', async () => {
    const { run, taskId } = launched();
    unwrap(commands.deleteTask(USER_ACTOR, { taskId }));
    const orphan = recordRun({
      link: { kind: 'assignment', planId: 'cpl_gone', assignmentId: 'a1' },
    });
    const { unmount } = renderAt(`/runs/${run.id}`);
    expect(await why()).toHaveTextContent('Too many requests.');
    expect(entry('Task').textContent).toMatch(/no longer exists|No task is linked/);
    expect(entry('Project')).toHaveTextContent('Website relaunch');
    unmount();
    renderAt(`/runs/${orphan.id}`);
    expect(await why()).toHaveTextContent('Too many requests.');
    expect(entry('Plan')).toHaveTextContent('This record no longer exists. cpl_gone');
    expect(entry('Task')).toHaveTextContent('Unknown');
    expect(entry('Project')).toHaveTextContent('Unknown');
  });

  it('a missing employee or project, and records that disagree, are shown as such', () => {
    const { run, plan, project } = launched();
    const other = unwrap(commands.createProject(USER_ACTOR, { name: 'Another project' }));
    const state = getWorkspace();
    const show = (changed: Partial<typeof state>) =>
      render(
        <MemoryRouter>
          <RunContext run={run} context={runContext(run, { ...state, ...changed }, getRuns())} />
        </MemoryRouter>,
      );
    const first = show({ employees: {}, projects: {} });
    expect(entry('Employee')).toHaveTextContent('This record no longer exists. emp_sarah_chen');
    expect(entry('Project')).toHaveTextContent('This record no longer exists.');
    expect(entry('Plan')).toHaveTextContent('Launch the new website');
    first.unmount();
    show({ plans: [{ ...plan, projectId: other.id }] });
    expect(entry('Project')).toHaveAttribute('data-quality', 'inconsistent');
    expect(entry('Project')).toHaveTextContent('The records disagree');
    expect(
      within(entry('Project'))
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual([project.name, other.name]);
  });

  it('a run that is no longer kept is not rebuilt', async () => {
    renderAt('/runs/run_pruned');
    expect(await screen.findByText('Run not found')).toBeTruthy();
    expect(screen.getByText(/the latest 300 runs are kept/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'What it was for' })).toBeNull();
  });
});

describe('failure inspection: known and unknown causes', () => {
  it.each([
    ['provider_error', 'Scripted failure.'],
    ['constructor', 'Odd.'],
    ['a_future_code', ''],
  ])(
    'an unrecognised error (%s) is an unknown cause, and nothing is suggested',
    async (code, message) => {
      const run = recordRun({ error: { code, message }, instruction: 'Fix the payment provider.' });
      renderAt(`/runs/${run.id}`);
      const section = await why();
      expect(within(section).getByText('Unknown cause')).toBeTruthy();
      expect(section).toHaveTextContent('does not identify a specific cause');
      expect(section).toHaveTextContent(message === '' ? 'No description was recorded.' : message);
      expect(section).toHaveTextContent(code);
    },
  );

  it('a failure without any error says so', async () => {
    const run = recordRun({ error: null });
    renderAt(`/runs/${run.id}`);
    const section = await why();
    expect(within(section).getByText('Unknown cause')).toBeTruthy();
    expect(section).toHaveTextContent('The run is recorded as failed, without an error.');
  });
});

describe('failure inspection: history', () => {
  it.each([
    [
      'task_completed',
      (taskId: TaskId) => {
        unwrap(commands.changeTaskStatus(USER_ACTOR, { taskId, status: 'in_progress' }));
        unwrap(commands.changeTaskStatus(USER_ACTOR, { taskId, status: 'in_review' }));
        unwrap(commands.changeTaskStatus(USER_ACTOR, { taskId, status: 'done' }));
      },
      'Its task is done.',
    ],
    [
      'reassigned',
      (taskId: TaskId) => {
        unwrap(
          commands.assignTask(USER_ACTOR, {
            taskId,
            assigneeId: EMP.emma,
            allowCrossDepartment: true,
          }),
        );
      },
      'The work now belongs to Emma Wilson.',
    ],
  ])(
    '%s later: the failure stays, resolved, and nothing is offered',
    async (kind, later, words) => {
      const { run, taskId } = launched();
      enable(EMP.sarah);
      renderAt(`/runs/${run.id}`);
      const section = await why();
      expect(within(can()).getByRole('button', { name: 'Continue assignment' })).toBeTruthy();
      act(() => {
        later(taskId);
      });
      // Live: the same open page follows the records.
      expect(section.querySelector('[data-resolution]')).toHaveAttribute('data-resolution', kind);
      expect(section).toHaveTextContent(words);
      expect(section).toHaveTextContent('Too many requests.');
      expect(within(section).getByText('Failed')).toBeTruthy();
      expect(within(can()).queryByRole('button')).toBeNull();
      expect(getRuns().find((item) => item.id === run.id)).toBe(run);
    },
  );

  it('a closed plan keeps its context and resolves the failure', async () => {
    const { run, plan } = launched();
    enable(EMP.sarah);
    unwrap(commands.closePlan(USER_ACTOR, { planId: plan.id }));
    renderAt(`/runs/${run.id}`);
    expect(await why()).toHaveTextContent('Its plan was closed.');
    expect(entry('Plan')).toHaveTextContent(/Launch the new websiteClosed/);
    expect(within(can()).queryByRole('button')).toBeNull();
  });
});

describe('failure inspection: existing recovery actions', () => {
  it('continues once, however often it is pressed, and keeps the failed run as it was', async () => {
    const { run } = launched();
    enable(EMP.sarah);
    const { agentRuntime } = await import('@/app/agentRuntime');
    script.steps.push(() => say('Finished the copy.'));
    const { router } = renderAt(`/runs/${run.id}`);
    await why();
    const button = within(can()).getByRole('button', { name: 'Continue assignment' });
    act(() => {
      button.click();
      button.click();
      button.click();
    });
    await waitFor(() => {
      expect(router.state.location.pathname).not.toBe(`/runs/${run.id}`);
    });
    await agentRuntime.settled();
    const next = getRuns().filter((item) => item.continuesRunId === run.id);
    expect(next).toHaveLength(1);
    expect(next[0]?.link).toEqual(run.link);
    expect(router.state.location.pathname).toBe(`/runs/${present(next[0]).id}`);
    expect(getRuns().find((item) => item.id === run.id)).toBe(run);

    await act(() => router.navigate(-1));
    expect(await why()).toHaveTextContent('Continued in');
    expect(await why()).toHaveTextContent('Too many requests.');
    expect(within(can()).queryByRole('button')).toBeNull();
    // Asked again by any other way in, the runtime answers with the same run.
    expect(await agentRuntime.continueRun(run.id)).toMatchObject({ ok: true, repeated: true });
  });

  it('reports a continuation that stops again as that, not as a success', async () => {
    const run = recordRun();
    enable(EMP.sarah);
    script.steps.push(() => {
      throw new ProviderError('timeout', 'The model took too long.');
    });
    renderAt(`/runs/${run.id}`);
    await why();
    fireEvent.click(within(can()).getByRole('button', { name: 'Continue assignment' }));
    await waitFor(() => {
      expect(toasts()).toContain('It stopped again');
    });
    expect(toasts()).not.toContain('Continued');
  });

  it('does not take the founder along after they left the page', async () => {
    const run = recordRun();
    enable(EMP.sarah);
    const { agentRuntime } = await import('@/app/agentRuntime');
    let answer: (response: ModelResponse) => void = () => undefined;
    script.steps.push(
      () =>
        new Promise<ModelResponse>((resolve) => {
          answer = resolve;
        }),
    );
    const { router } = renderAt(`/runs/${run.id}`);
    await why();
    fireEvent.click(within(can()).getByRole('button', { name: 'Continue assignment' }));
    await waitFor(() => {
      expect(getRuns().some((item) => item.continuesRunId === run.id && item.iterations >= 0)).toBe(
        true,
      );
    });
    await act(() => router.navigate('/projects'));
    await waitFor(() => {
      expect(script.steps).toHaveLength(0);
    });
    await act(async () => {
      answer(say('Done.'));
      await agentRuntime.settled();
    });
    expect(router.state.location.pathname).toBe('/projects');
  });

  it('is withdrawn, with the reason, when the employee can no longer run', async () => {
    const run = recordRun();
    enable(EMP.sarah);
    renderAt(`/runs/${run.id}`);
    await why();
    expect(within(can()).getByRole('button', { name: 'Continue assignment' })).toBeTruthy();
    act(() => {
      setAccess(EMP.sarah, 'suspended');
    });
    expect(within(can()).queryByRole('button')).toBeNull();
    expect(can()).toHaveTextContent('Continuing is not available. AI access is suspended.');
  });

  it('is offered once the model connections have loaded (they come after the page)', async () => {
    const run = recordRun();
    enable(EMP.sarah);
    const { providers } = await import('@/app/agentRuntime');
    unwrap(
      commands.updateAgentConfig(USER_ACTOR, {
        employeeId: EMP.sarah,
        patch: { provider: 'oai-late', model: 'model-a' },
      }),
    );
    renderAt(`/runs/${run.id}`);
    await why();
    expect(can()).toHaveTextContent('The provider “oai-late” is not available in this app.');
    const gemini = present(providers.get('gemini'));
    act(() => {
      providers.replace([{ ...gemini, id: 'oai-late' }]);
    });
    expect(within(can()).getByRole('button', { name: 'Continue assignment' })).toBeTruthy();
    act(() => {
      providers.replace([]);
    });
  });

  it('a conversation offers nothing that would be refused, and does not advise it', async () => {
    const run = recordRun({ origin: 'message' });
    enable(EMP.sarah);
    renderAt(`/runs/${run.id}`);
    await why();
    expect(within(can()).queryByRole('button')).toBeNull();
    expect(can()).toHaveTextContent('Only assignments can be continued.');
    expect(can()).not.toHaveTextContent(/then continue|Continue the assignment/);
    const { agentRuntime } = await import('@/app/agentRuntime');
    expect(await agentRuntime.continueRun(run.id)).toMatchObject({ ok: false });
  });

  /** A run whose real request was recorded as failed: a task cannot skip to review. */
  const failedAction = () => {
    const project = unwrap(commands.createProject(USER_ACTOR, { name: 'Website relaunch' }));
    enable(EMP.ryan);
    const task = unwrap(
      commands.createTask(USER_ACTOR, {
        projectId: project.id,
        departmentId: DEPT.frontend,
        title: 'Header',
        assigneeId: EMP.ryan,
      }),
    );
    let executionId: ExecutionId | undefined;
    const run = recordRun({ employeeId: EMP.ryan }, (started) => {
      const outcome = unwrap(
        gatewayFor(EMP.ryan).request(
          { type: 'changeTaskStatus', input: { taskId: task.id, status: 'in_review' } },
          { requestId: `${started.id}:review` },
        ),
      );
      expect(outcome.execution.status).toBe('failed');
      executionId = outcome.execution.id;
      return {
        steps: [
          {
            at: started.startedAt,
            kind: 'action',
            name: 'changeTaskStatus',
            input: outcome.execution.summary,
            outcome: outcome.execution.error?.message ?? '',
            status: 'failed',
            executionId: outcome.execution.id,
          },
        ],
      };
    });
    return { task, run, executionId: present(executionId) };
  };
  const item = (id: ExecutionId) =>
    present(can().querySelector<HTMLElement>(`[data-failed-action="${id}"]`) ?? undefined);

  it('retries a failed action once, through the real pipeline, and keeps the failed run', async () => {
    const { task, run, executionId } = failedAction();
    unwrap(commands.changeTaskStatus(USER_ACTOR, { taskId: task.id, status: 'in_progress' }));
    renderAt(`/runs/${run.id}`);
    await why();
    const button = within(item(executionId)).getByRole('button', { name: /^Retry this action/ });
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => {
      expect(toasts()).toContain('Retried');
    });
    expect(getWorkspace().tasks[task.id]?.status).toBe('in_review');
    expect(getRuns().filter((entry) => entry.retryOf === executionId)).toHaveLength(1);
    expect(
      getWorkspace().executions.filter((execution) => execution.retryOf === executionId),
    ).toHaveLength(1);
    expect(getRuns().find((entry) => entry.id === run.id)).toBe(run);
    expect(getWorkspace().executions.find((x) => x.id === executionId)?.status).toBe('failed');
    expect(item(executionId)).toHaveTextContent('Retried: succeeded');
    expect(within(item(executionId)).queryByRole('button')).toBeNull();
  });

  it('a retry that fails again is reported as not done', async () => {
    const { task, run, executionId } = failedAction();
    renderAt(`/runs/${run.id}`);
    await why();
    fireEvent.click(within(item(executionId)).getByRole('button'));
    await waitFor(() => {
      expect(toasts()).toContain('Retried, but not done');
    });
    expect(getWorkspace().tasks[task.id]?.status).toBe('todo');
    expect(item(executionId)).toHaveTextContent('Retried: failed');
  });

  it('a retry still needs permission: without it the gateway denies and nothing changes', async () => {
    const { task, run, executionId } = failedAction();
    unwrap(commands.changeTaskStatus(USER_ACTOR, { taskId: task.id, status: 'in_progress' }));
    const grants = present(getWorkspace().accessProfiles[EMP.ryan]).grants;
    unwrap(
      commands.updateAccessProfile(USER_ACTOR, {
        employeeId: EMP.ryan,
        status: 'active',
        grants: grants.filter((grant) => grant.permission !== 'task.change_status'),
      }),
    );
    renderAt(`/runs/${run.id}`);
    await why();
    fireEvent.click(within(item(executionId)).getByRole('button'));
    await waitFor(() => {
      expect(item(executionId)).toHaveTextContent('Retried: denied');
    });
    expect(getWorkspace().tasks[task.id]?.status).toBe('in_progress');
  });

  it('a retry that needs approval waits for it and changes nothing until then', async () => {
    const { task, run, executionId } = failedAction();
    unwrap(commands.changeTaskStatus(USER_ACTOR, { taskId: task.id, status: 'in_progress' }));
    const grants = present(getWorkspace().accessProfiles[EMP.ryan]).grants;
    unwrap(
      commands.updateAccessProfile(USER_ACTOR, {
        employeeId: EMP.ryan,
        status: 'active',
        grants: grants.map((grant) =>
          grant.permission === 'task.change_status' ? { ...grant, requiresApproval: true } : grant,
        ),
      }),
    );
    renderAt(`/runs/${run.id}`);
    await why();
    fireEvent.click(within(item(executionId)).getByRole('button'));
    await waitFor(() => {
      expect(item(executionId)).toHaveTextContent('Retried: waiting for you');
    });
    expect(getWorkspace().tasks[task.id]?.status).toBe('in_progress');
    expect(getWorkspace().approvals.filter((x) => x.status === 'pending')).toHaveLength(1);
  });
});
