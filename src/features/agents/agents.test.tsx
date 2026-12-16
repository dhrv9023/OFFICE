// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { commands } from '@/commands';
import type { CreateGameOptions } from '@/game/createGame';
import { defaultGrants } from '@/domain/rules/access';
import { USER_ACTOR, type ModelCall } from '@/domain/types';
import type { ModelResponse } from '@/runtime/provider';
import { useUiStore } from '@/stores/uiStore';
import { getWorkspace } from '@/stores/workspace';
import { DEPT, EMP } from '@/test/factories';
import { present, unwrap } from '@/test/harness';
import { freshWorkspace } from '@/test/render';
import { EmployeeProfilePage } from '@/features/employees/EmployeeProfilePage';
import { ApprovalsPage } from '@/features/approvals/ApprovalsPage';
import { getRuns } from '@/stores/runs';

/*
 * The founder's AI screens (Phase 2.1) against the real store and commands. The
 * model provider is a SCRIPTED TEST DOUBLE swapped in for the app's Gemini
 * adapter (the runtime, gateway, approvals and persistence are the real ones).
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
  service.configured = true;
  service.saved.length = 0;
  localStorage.clear();
  useUiStore.getState().reset();
  await freshWorkspace();
});

/**
 * R5: Alex's profile on one of its tabs (Instruct is in Work, the conversation in
 * Talk, AI configuration in Settings). Before R5 these were panels of the office
 * inspector; the screens and commands are the same.
 */
function openAlex(tab: 'work' | 'talk' | 'settings' = 'work') {
  const router = createMemoryRouter(
    [{ path: '/employees/:employeeId', element: <EmployeeProfilePage /> }],
    { initialEntries: [`/employees/${EMP.alex}?tab=${tab}`] },
  );
  render(<RouterProvider router={router} />);
}

function enableAlex(askFirst = false) {
  const project = unwrap(commands.createProject(USER_ACTOR, { name: 'Website relaunch' }));
  unwrap(
    commands.updateProject(USER_ACTOR, { projectId: project.id, patch: { status: 'active' } }),
  );
  unwrap(
    commands.createTask(USER_ACTOR, {
      projectId: project.id,
      departmentId: DEPT.design,
      title: 'Design homepage',
      assigneeId: EMP.sarah,
    }),
  );
  unwrap(
    commands.updateAccessProfile(USER_ACTOR, {
      employeeId: EMP.alex,
      status: 'active',
      grants: defaultGrants({ departmentId: DEPT.management }).map((grant) =>
        askFirst && grant.permission === 'task.create'
          ? { ...grant, requiresApproval: true }
          : grant,
      ),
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

describe('AI employee screens', () => {
  it('explains plainly why a disabled, unconfigured employee cannot run', async () => {
    openAlex();
    await screen.findByText('Alex Morgan cannot run yet');
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    // R5: the reasons are given once, in the profile's readiness block, each with its action.
    fireEvent.click(screen.getByRole('button', { name: 'See what is missing' }));
    const readiness = screen.getByRole('region', { name: 'Readiness' });
    expect(readiness).toHaveTextContent('Cannot receive AI work yet');
    expect(readiness).toHaveTextContent('AI access is disabled.');
    expect(readiness).toHaveTextContent('No AI provider and model are configured.');
    expect(within(readiness).getByRole('button', { name: 'Manage AI access' })).toBeTruthy();
    expect(within(readiness).getByRole('button', { name: 'Configure AI' })).toBeTruthy();
  });

  it('runs an instruction for real: reads, proposes, waits for approval, resumes and reports', async () => {
    const project = enableAlex(true);
    script.steps.push(
      () =>
        respond([call('list_projects'), call('list_project_tasks', { project_id: project.id })]),
      () =>
        respond([
          // Phase 2.4: an assignment plans before it changes anything.
          call('submit_plan', {
            objective: 'Add the next task for the active project.',
            steps: [{ id: 's1', title: 'Create the next task', tools: ['propose_create_task'] }],
          }),
          call('begin_step', { step_id: 's1' }),
          call('propose_create_task', {
            projectId: project.id,
            departmentId: DEPT.frontend,
            title: 'Build the homepage from the new design',
            explanation: 'Design is underway; frontend work is the next concrete step.',
          }),
        ]),
      () => respond([], 'I created the frontend task after your approval.'),
    );
    openAlex();
    fireEvent.change(await screen.findByRole('textbox', { name: 'What should Alex Morgan do?' }), {
      target: { value: 'Review the active project and create the next task.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    const now = await screen.findByRole('article', { name: /Run: Review the active project/ });
    await within(now).findByText('Waiting for your approval');
    expect(within(now).getByText('Projects')).toBeInTheDocument();
    expect(within(now).getByText('A project’s tasks')).toBeInTheDocument();
    expect(
      within(within(now).getByRole('list', { name: 'Steps' })).getByText('Waiting for you'),
    ).toBeInTheDocument();
    // Phase 2.4: the plan shows the step waiting for the founder.
    expect(within(now).getByRole('region', { name: 'Plan' })).toHaveTextContent(
      'Create the next task',
    );
    expect(Object.values(getWorkspace().tasks)).toHaveLength(1); // nothing created yet

    // The Approvals page shows where the request came from (Phase 2.4). Rendered
    // with the run present: a selector returning a fresh object here once made
    // it re-render forever.
    const approvals = render(
      <RouterProvider
        router={createMemoryRouter([{ path: '/approvals', element: <ApprovalsPage /> }], {
          initialEntries: ['/approvals'],
        })}
      />,
    );
    const card = await within(approvals.container).findByText(/step “Create the next task”/);
    expect(card).toHaveTextContent('Assignment: “Review the active project');
    expect(within(approvals.container).getByText('Tool: Create a task')).toBeInTheDocument();
    approvals.unmount();

    const approval = present(getWorkspace().approvals.find((item) => item.status === 'pending'));
    act(() => {
      unwrap(commands.approveRequest(USER_ACTOR, { approvalId: approval.id }));
    });
    await waitFor(() => {
      expect(getRuns().at(-1)?.status).toBe('completed');
    });
    expect(Object.values(getWorkspace().tasks).map((task) => task.title)).toContain(
      'Build the homepage from the new design',
    );
    const history = await screen.findByRole('article', { name: /Run: Review the active project/ });
    // The plan text in the card also says "Completed"; the run's own badge is first.
    expect(within(history).getAllByText('Completed')[0]).toBeInTheDocument();
    expect(within(history).getByText(/I created the frontend task/)).toBeInTheDocument();
    // An approved action counts as confirmed (by its latest recorded outcome).
    expect(history).toHaveTextContent('1 of 1 confirmed');
    // Phase 2.4: the deliverable's evidence lists the action and the task it created.
    const deliverable = within(history).getByRole('region', { name: 'Deliverable' });
    expect(deliverable).toHaveTextContent('Build the homepage from the new design');
  });

  it('talks for real: the message is stored, the reply arrives through the gateway', async () => {
    enableAlex();
    script.steps.push(
      () => respond([call('read_messages')]),
      () => respond([], 'One project is active: Website relaunch.'),
    );
    openAlex('talk');
    const box = await screen.findByRole('textbox', { name: 'Message to Alex Morgan' });
    await waitFor(() => {
      expect(box).toBeEnabled();
    });
    fireEvent.change(box, { target: { value: 'What is active right now?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    const conversation = await screen.findByRole('list', { name: 'Conversation with Alex Morgan' });
    expect(
      await within(conversation).findByText('One project is active: Website relaunch.'),
    ).toBeInTheDocument();
    expect(getWorkspace().messages.map((message) => message.from)).toEqual(['user', EMP.alex]);
  });

  it('saves the AI configuration through the founder-only command, with its validation', async () => {
    unwrap(commands.updateAccessProfile(USER_ACTOR, { employeeId: EMP.alex, status: 'active' }));
    openAlex('settings');
    fireEvent.click(screen.getByRole('button', { name: 'Configure AI' }));
    const dialog = await screen.findByRole('dialog', { name: 'AI configuration for Alex Morgan' });
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Provider' }), {
      target: { value: 'gemini' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save configuration' }));
    expect(await within(dialog).findByText('Choose a model for the provider.')).toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Model' }), {
      target: { value: 'model-a' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save configuration' }));
    await waitFor(() => {
      expect(getWorkspace().agentConfigs[EMP.alex]).toMatchObject({
        provider: 'gemini',
        model: 'model-a',
      });
    });
  });
});

describe('provider settings', () => {
  it('sends the key once, clears the field, and never shows or stores it', async () => {
    service.configured = false;
    const { ProviderSettings } = await import('./ProviderSettings');
    const router = createMemoryRouter([{ path: '/', element: <ProviderSettings /> }]);
    render(<RouterProvider router={router} />);
    const field = await screen.findByLabelText('API key');
    fireEvent.change(field, { target: { value: 'AIzaSECRET-value-for-test-123456' } });
    // The button appears once the key status has loaded (the field can render first).
    fireEvent.click(await screen.findByRole('button', { name: 'Save key' }));
    await screen.findByText('Configured');
    expect(service.saved).toEqual(['AIzaSECRET-value-for-test-123456']);
    expect(document.body.innerHTML).not.toContain('AIzaSECRET');
    expect(JSON.stringify(getWorkspace())).not.toContain('AIzaSECRET');
    const stored = Array.from({ length: localStorage.length }, (_, index) => {
      const key = localStorage.key(index) ?? '';
      return `${key}=${localStorage.getItem(key) ?? ''}`;
    });
    expect(stored.join(' ')).not.toContain('AIzaSECRET');
    expect(sessionStorage.length).toBe(0);
  });
});
