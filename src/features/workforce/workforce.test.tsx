// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appRoutes } from '@/app/routes';
import { commands } from '@/commands';
import { defaultGrants } from '@/domain/rules/access';
import { USER_ACTOR, type ModelCall } from '@/domain/types';
import type { CreateGameOptions } from '@/game/createGame';
import type { ModelResponse } from '@/runtime/provider';
import { getRuns } from '@/stores/runs';
import { useUiStore } from '@/stores/uiStore';
import { getWorkspace } from '@/stores/workspace';
import { DEPT, EMP } from '@/test/factories';
import { present, unwrap } from '@/test/harness';
import { freshWorkspace } from '@/test/render';

/*
 * Phase 2.7 founder flow through the real screens, stores, commands, runtime
 * and driver; the model is a SCRIPTED TEST DOUBLE (shared queue, in order).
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
const works =
  (summary: string, extra: Record<string, unknown> = {}) =>
  () =>
    respond([
      call('submit_plan', {
        objective: 'Do it.',
        steps: [{ id: 's1', title: 'Work', tools: ['list_projects'] }],
      }),
      call('begin_step', { step_id: 's1' }),
      call('list_projects'),
      call('complete_step', { step_id: 's1', outcome: 'Done.' }),
      call('submit_report', { summary, ...extra }),
    ]);

beforeEach(async () => {
  games.length = 0;
  script.steps.length = 0;
  localStorage.clear();
  useUiStore.getState().reset();
  await freshWorkspace();
});

function setup() {
  const project = unwrap(commands.createProject(USER_ACTOR, { name: 'Product launch' }));
  unwrap(
    commands.updateProject(USER_ACTOR, { projectId: project.id, patch: { status: 'active' } }),
  );
  for (const [employeeId, departmentId] of [
    [EMP.alex, DEPT.management],
    [EMP.sarah, DEPT.design],
  ] as const) {
    unwrap(
      commands.updateAccessProfile(USER_ACTOR, {
        employeeId,
        status: 'active',
        grants: defaultGrants({ departmentId }),
      }),
    );
    unwrap(
      commands.updateAgentConfig(USER_ACTOR, {
        employeeId,
        patch: { provider: 'gemini', model: 'model-a' },
      }),
    );
  }
  return project;
}

const renderAt = (path: string) => {
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
};

describe('coordinated work, as the founder uses it (Phase 2.7)', () => {
  it('defines an objective, delegates to two people with a dependency, launches, tracks and reports', async () => {
    const project = setup();
    const router = renderAt('/workforce/plans/new');
    fireEvent.change(await screen.findByLabelText('Objective'), {
      target: { value: 'Prepare the product launch strategy' },
    });
    fireEvent.change(screen.getByLabelText(/^Project/), { target: { value: project.id } });
    fireEvent.click(screen.getByRole('button', { name: 'Add assignment' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add assignment' }));
    const titles = screen.getAllByLabelText('Assignment');
    fireEvent.change(present(titles[0]), { target: { value: 'Competitor analysis' } });
    fireEvent.change(present(titles[1]), { target: { value: 'Positioning' } });
    const owners = screen.getAllByLabelText('Owner');
    fireEvent.change(present(owners[0]), { target: { value: EMP.alex } });
    fireEvent.change(present(owners[1]), { target: { value: EMP.sarah } });
    fireEvent.click(screen.getByLabelText(/^a1 · Competitor analysis/));
    expect(screen.getByLabelText('Review before launch').textContent).toMatch(/The plan is valid/);

    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toMatch(/^\/workforce\/plans\/cpl_/);
    });
    const plan = present(getWorkspace().plans.at(-1));
    expect(plan.status).toBe('draft');
    // Nothing is assigned before launch.
    expect(Object.values(getWorkspace().tasks).some((task) => task.title === 'Positioning')).toBe(
      false,
    );

    fireEvent.click(await screen.findByRole('button', { name: /Review and launch/ }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Launch 2 assignments' }));
    await screen.findByRole('heading', { name: 'Consolidated report' });
    const launched = present(getWorkspace().plans.find((item) => item.id === plan.id));
    expect(launched.status).toBe('launched');
    const a2Task = present(getWorkspace().tasks[present(launched.assignments[1]?.taskId)]);
    expect(a2Task.dependencies).toEqual([launched.assignments[0]?.taskId]);
    expect(screen.getByLabelText('Assignment a2').textContent).toMatch(/Waiting on earlier work/);

    // Execution through the real runtime, in dependency order.
    const { workforceDriver } = await import('@/app/workforce');
    const { agentRuntime } = await import('@/app/agentRuntime');
    script.steps.push(
      works('Three competitors found.', {
        findings: ['Rival A is cheaper.'],
        recommendations: ['Prioritize competitor pricing analysis.'],
      }),
    );
    await act(async () => {
      await workforceDriver.drive();
      await agentRuntime.settled();
    });
    script.steps.push(works('Positioning drafted.'));
    await act(async () => {
      await workforceDriver.drive();
      await agentRuntime.settled();
    });
    expect(getRuns().filter((run) => run.link?.kind === 'assignment')).toHaveLength(2);
    await waitFor(() => {
      expect(screen.getByLabelText('Assignment a2').textContent).toMatch(/Completed/);
    });
    const verified = screen.getByLabelText('Verified facts');
    expect(verified.textContent).toMatch(/2 assignment task\(s\) exist/);
    expect(screen.getByText(/Rival A is cheaper/)).toBeTruthy();
    expect(screen.getByText('Prioritize competitor pricing analysis.')).toBeTruthy();
    expect(screen.getByText(/None of these has been done/)).toBeTruthy();

    // The workforce and the department see the same records.
    await act(() => router.navigate('/workforce'));
    expect(
      await screen.findByRole('link', { name: 'Prepare the product launch strategy' }),
    ).toBeTruthy();
    expect(screen.getByText(/2 of 2 completed/)).toBeTruthy();
    await act(() => router.navigate(`/workforce/departments/${DEPT.design}`));
    expect(await screen.findByRole('link', { name: 'Positioning' })).toBeTruthy();
  });

  it('drafts with the coordinator, saved only as a draft the founder can edit', async () => {
    const project = setup();
    script.steps.push(() =>
      respond([
        call('propose_assignments', {
          rationale: 'Research first, then positioning.',
          assignments: [
            {
              id: 'a1',
              title: 'Competitor analysis',
              instructions: 'Map rivals.',
              employee_id: EMP.alex,
            },
            {
              id: 'a2',
              title: 'Positioning',
              instructions: 'Draft positioning.',
              employee_id: EMP.sarah,
              depends_on: ['a1'],
            },
          ],
        }),
      ]),
    );
    const router = renderAt('/workforce/plans/new');
    fireEvent.change(await screen.findByLabelText('Objective'), {
      target: { value: 'Prepare a market-entry plan' },
    });
    fireEvent.change(screen.getByLabelText(/^Project/), { target: { value: project.id } });
    fireEvent.click(screen.getByRole('button', { name: 'Draft with coordinator' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toMatch(/^\/workforce\/plans\/cpl_/);
    });
    expect(await screen.findByText(/Drafted by the coordinator/)).toBeTruthy();
    expect(screen.getByText(/Research first, then positioning/)).toBeTruthy();
    const plan = present(getWorkspace().plans.at(-1));
    expect(plan).toMatchObject({ status: 'draft', author: { kind: 'coordinator' } });
    expect(plan.assignments.map((item) => [item.employeeId, item.dependsOn])).toEqual([
      [EMP.alex, []],
      [EMP.sarah, ['a1']],
    ]);
    expect(getRuns()).toHaveLength(0);
  });
});
