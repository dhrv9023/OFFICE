// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appRoutes } from '@/app/routes';
import { commands } from '@/commands';
import { defaultGrants } from '@/domain/rules/access';
import { USER_ACTOR, type ModelCall } from '@/domain/types';
import type { CreateGameOptions } from '@/game/createGame';
import { ProviderError, type ModelResponse } from '@/runtime/provider';
import { getRuns } from '@/stores/runs';
import { useUiStore } from '@/stores/uiStore';
import { getWorkspace } from '@/stores/workspace';
import { DEPT, EMP } from '@/test/factories';
import { present, unwrap } from '@/test/harness';
import { freshWorkspace } from '@/test/render';

/*
 * Phase 2.6 founder flows against the real stores, runtime, gateway and
 * approvals; the model is a SCRIPTED TEST DOUBLE. An assignment waits for
 * approval (office and approvals show it), the provider then times out after
 * the approved change, the run explains why it stopped, and continuing it
 * never repeats the change.
 */

const script = vi.hoisted(() => ({ steps: [] as (() => unknown)[] }));
const service = vi.hoisted(() => ({ configured: true, saved: [] as string[] }));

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

vi.mock('@/services/providerService', () => ({
  providerService: {
    status: () =>
      Promise.resolve({
        ok: true,
        value: { configured: service.configured, source: service.configured ? 'file' : null },
      }),
    saveCredential: (key: string) => {
      service.saved.push(key);
      service.configured = true;
      return Promise.resolve({ ok: true, value: { configured: true, source: 'file' } });
    },
    removeCredential: () =>
      Promise.resolve({ ok: true, value: { configured: false, source: null } }),
    testConnection: () => Promise.resolve({ ok: true, value: true }),
    listModels: () => Promise.resolve({ ok: true, value: [{ id: 'model-a', label: 'Model A' }] }),
    listProviderModels: () =>
      Promise.resolve({ ok: true, value: [{ id: 'model-a', label: 'Model A' }] }),
    testProvider: () => Promise.resolve({ ok: true, value: true }),
    overview: () =>
      Promise.resolve({
        ok: true,
        value: { gemini: { configured: service.configured, source: null }, connections: [] },
      }),
    saveConnection: () => Promise.resolve({ ok: true, value: [] }),
    removeConnection: () => Promise.resolve({ ok: true, value: [] }),
  },
}));

const games: CreateGameOptions[] = [];
vi.mock('@/game/createGame', () => ({
  createGame: (options: CreateGameOptions) => {
    games.push(options);
    return {
      setViewModel: vi.fn(),
      zoomBy: vi.fn(),
      setVirtualDirection: vi.fn(),
      setPaused: vi.fn(),
      setViewportInset: vi.fn(),
      focusEmployee: vi.fn(() => true),
      recenter: vi.fn(),
      setBackdrop: vi.fn(),
      select: vi.fn(),
      destroy: vi.fn(),
    };
  },
}));

let callId = 0;
const respond = (calls: ModelCall[], text = ''): ModelResponse => ({
  text,
  calls,
  usage: { inputTokens: 50, outputTokens: 20 },
  stopReason: calls.length > 0 ? 'tool_calls' : 'end',
  raw: null,
});
const call = (name: string, args: Record<string, unknown> = {}): ModelCall => ({
  id: `c${String(++callId)}`,
  name,
  args,
});

beforeEach(async () => {
  games.length = 0;
  script.steps.length = 0;
  localStorage.clear();
  useUiStore.getState().reset();
  await freshWorkspace();
});

function enableAlex() {
  const project = unwrap(commands.createProject(USER_ACTOR, { name: 'Website relaunch' }));
  unwrap(
    commands.updateProject(USER_ACTOR, { projectId: project.id, patch: { status: 'active' } }),
  );
  unwrap(
    commands.updateAccessProfile(USER_ACTOR, {
      employeeId: EMP.alex,
      status: 'active',
      grants: defaultGrants({ departmentId: DEPT.management }),
    }),
  );
  unwrap(
    commands.updateAgentConfig(USER_ACTOR, {
      employeeId: EMP.alex,
      patch: { provider: 'gemini', model: 'model-a' },
    }),
  );
  return project;
}

const renderAt = (path: string) => {
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
};

const launchTask = (projectId: string, title = 'Write launch checklist') =>
  call('propose_create_task', {
    projectId,
    departmentId: DEPT.management,
    title,
    assigneeId: EMP.alex,
    explanation: 'The launch needs a checklist.',
  });
const plan = () => [
  call('submit_plan', {
    objective: 'Add the checklist.',
    steps: [{ id: 's1', title: 'Create the checklist task', tools: ['propose_create_task'] }],
  }),
  call('begin_step', { step_id: 's1' }),
];

describe('operating AI employees (Phase 2.6)', () => {
  it('shows waiting work, explains a stop, and continues without repeating anything', async () => {
    const project = enableAlex();
    const { agentRuntime } = await import('@/app/agentRuntime');
    script.steps.push(() => respond([...plan(), launchTask(project.id)]));
    const started = await agentRuntime.start(EMP.alex, 'Add a launch checklist task.');
    expect(started.ok && started.run.status).toBe('waiting_for_approval');

    // The Runs page: active now, with what it is waiting for and its budget.
    const router = renderAt('/runs');
    const active = await screen.findByRole('region', { name: 'Current activity' });
    expect(within(active).getByText('Waiting for your approval')).toBeTruthy();
    expect(within(active).getByText(/1 proposed change waiting for your decision/)).toBeTruthy();
    expect(within(active).getByText(/of 24 · /)).toBeTruthy();

    // Approvals: the preview says approving would apply, and why.
    await act(() => router.navigate('/approvals'));
    const before = await screen.findByLabelText('Before you decide');
    expect(within(before).getByText(/It applies: unchanged since the request/)).toBeTruthy();

    // Approve; the model then times out (after the change succeeded).
    script.steps.push(() => {
      throw new ProviderError('timeout', 'The model took too long.');
    });
    const approval = present(getWorkspace().approvals.find((item) => item.status === 'pending'));
    unwrap(commands.approveRequest(USER_ACTOR, { approvalId: approval.id }));
    await agentRuntime.settled();
    const failed = present(getRuns().at(-1));
    expect(failed).toMatchObject({ status: 'failed', error: { code: 'provider_timeout' } });
    const tasksNamed = () =>
      Object.values(getWorkspace().tasks).filter((task) => task.title === 'Write launch checklist');
    expect(tasksNamed()).toHaveLength(1);

    // The run explains itself, separating words from records.
    await act(() => router.navigate(`/runs/${failed.id}`));
    const why = await screen.findByRole('region', { name: 'Why it stopped' });
    expect(within(why).getByText('Provider timed out')).toBeTruthy();
    expect(within(why).getByText(/The model took too long/)).toBeTruthy();
    const createdId = present(tasksNamed()[0]).id;
    expect(within(why).getAllByText(createdId).length).toBeGreaterThan(0);
    expect(screen.getByText('What the employee said')).toBeTruthy();
    const executed = screen.getByText('What the system executed').closest('div');
    expect(present(executed).textContent).toContain(createdId);

    // Continue: the model proposes the same task again; the runtime refuses it.
    script.steps.push(
      () => respond([...plan(), launchTask(project.id)]),
      () => respond([], 'The checklist already exists.'),
    );
    fireEvent.click(within(why).getByRole('button', { name: 'Continue assignment' }));
    await waitFor(() => {
      expect(getRuns().some((run) => run.continuesRunId === failed.id)).toBe(true);
    });
    await agentRuntime.settled();
    const next = present(getRuns().find((run) => run.continuesRunId === failed.id));
    expect(
      next.steps.some((step) => step.outcome.includes('Already done in the earlier attempt')),
    ).toBe(true);
    expect(tasksNamed()).toHaveLength(1);
    expect(getWorkspace().approvals.filter((item) => item.status === 'pending')).toHaveLength(0);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/runs/${next.id}`);
    });
  });

  it('flags a report that claims a change no record backs', async () => {
    enableAlex();
    const { agentRuntime } = await import('@/app/agentRuntime');
    script.steps.push(() =>
      respond([call('submit_report', { summary: 'I created the launch checklist task for you.' })]),
    );
    const result = await agentRuntime.start(EMP.alex, 'Add a launch checklist task.');
    const run = result.ok ? result.run : present(getRuns().at(-1));
    renderAt(`/runs/${run.id}`);
    const said = await screen.findByText('What the employee said');
    const card = present(said.closest('div'));
    expect(within(card).getByText('Not verified')).toBeTruthy();
    expect(within(card).getAllByText(/I created the launch checklist task/)).toHaveLength(2);
  });

  it('filters run history by employee, status and search', async () => {
    enableAlex();
    const { agentRuntime } = await import('@/app/agentRuntime');
    script.steps.push(() => respond([], 'Nothing to do.'));
    await agentRuntime.start(EMP.alex, 'Review the roadmap.');
    script.steps.push(() => {
      throw new ProviderError('unavailable', 'Down.');
    });
    await agentRuntime.start(EMP.alex, 'Summarise the budget.');
    renderAt('/runs');
    await screen.findByText('Review the roadmap.');
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'budget' } });
    expect(screen.queryByText('Review the roadmap.')).toBeNull();
    expect(screen.getByText('Summarise the budget.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'failed' } });
    expect(screen.queryByText('Review the roadmap.')).toBeNull();
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'all' } });
    fireEvent.change(screen.getByLabelText('Employee'), { target: { value: EMP.sarah } });
    expect(screen.getByText('No runs match these filters.')).toBeTruthy();
  });

  it('keeps the old runs link working', async () => {
    const router = renderAt('/approvals?tab=runs');
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/runs');
    });
  });

  it('shows the office the employee as waiting, from the run, in the employee panel too', async () => {
    const project = enableAlex();
    const { agentRuntime } = await import('@/app/agentRuntime');
    script.steps.push(() => respond([...plan(), launchTask(project.id)]));
    await agentRuntime.start(EMP.alex, 'Add a launch checklist task.');
    renderAt('/office');
    await waitFor(() => {
      expect(games.length).toBeGreaterThan(0);
    });
    const game = present(games.at(-1));
    act(() => {
      game.bus.emit('scene.ready', { sceneKey: 'OfficeScene' });
      game.bus.emit('interaction.activate', {
        target: { kind: 'employee', employeeId: EMP.alex },
        label: 'Alex Morgan',
        source: 'keyboard',
      });
    });
    // R5: the employee card says so from the run and the approval records.
    const card = await waitFor(() =>
      present(document.querySelector<HTMLElement>('[data-employee-card]')),
    );
    expect(card.querySelector('[data-employee-now]')).toHaveAttribute(
      'data-employee-now',
      'waiting_for_approval',
    );
    expect(within(card).getByText('Waiting for your approval')).toBeTruthy();
    expect(within(card).getByRole('status')).toHaveTextContent(/^Needs you: /);
    const review = within(card).getByRole('link', { name: 'Review request' });
    expect(review.getAttribute('href')).toContain('/approvals?request=apr_');
  });
});
