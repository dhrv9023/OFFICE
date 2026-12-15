// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appRoutes } from '@/app/routes';
import { commands, gatewayFor, runRecorder } from '@/commands';
import { defaultGrants } from '@/domain/rules/access';
import { USER_ACTOR, type Deliverable, type Run } from '@/domain/types';
import { useUiStore } from '@/stores/uiStore';
import { getWorkspace } from '@/stores/workspace';
import { DEPT, EMP } from '@/test/factories';
import { present, unwrap } from '@/test/harness';
import { freshWorkspace } from '@/test/render';

/*
 * R7.6: one view of a report beside what was done, reached from the task, the Work tab
 * and the plan. Real stores, commands, gateway and run recorder; no model is involved.
 */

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

beforeEach(async () => {
  localStorage.clear();
  useUiStore.getState().reset();
  Element.prototype.scrollIntoView = vi.fn();
  await freshWorkspace();
  unwrap(
    commands.updateAccessProfile(USER_ACTOR, {
      employeeId: EMP.sarah,
      status: 'active',
      grants: defaultGrants({ departmentId: DEPT.design }),
    }),
  );
});

const report = (fields: Partial<Deliverable> = {}): Deliverable => ({
  objective: 'Write the copy.',
  summary: 'The copy has three parts.',
  findings: ['The old page has no headline.'],
  recommendations: ['Shorten the intro.'],
  outstanding: [],
  completedSteps: [],
  failedSteps: [],
  actions: [],
  entityIds: [],
  status: 'completed',
  author: 'employee',
  createdAt: new Date().toISOString(),
  ...fields,
});

/** A finished run, written by the recorder the runtime uses. */
const recordRun = (fields: Partial<Run> = {}, during?: (run: Run) => Partial<Run>): Run => {
  const now = new Date().toISOString();
  const first: Run = {
    id: runRecorder.newId(),
    employeeId: EMP.sarah,
    origin: fields.origin ?? 'instruction',
    instruction: 'Write the launch copy.',
    messageId: null,
    retryOf: fields.retryOf ?? null,
    continuesRunId: null,
    link: fields.link ?? null,
    status: 'preparing',
    providerId: 'gemini',
    model: 'model-a',
    startedAt: now,
    updatedAt: now,
    endedAt: null,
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
  };
  unwrap(runRecorder.record(first));
  unwrap(runRecorder.record({ ...first, status: 'running' }));
  return unwrap(
    runRecorder.record({
      ...first,
      status: 'completed',
      endedAt: now,
      ...fields,
      ...during?.(first),
    }),
  );
};

/** A launched plan with Sarah's finished run; the run really blocked its own task. */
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
  const nextTaskId = present(plan.assignments[1]?.taskId ?? undefined);
  const run = recordRun(
    {
      link: { kind: 'assignment', planId: plan.id, assignmentId: 'a1' },
      deliverable: report(),
      result: 'The copy has three parts.',
    },
    (first) => {
      const { execution } = unwrap(
        gatewayFor(EMP.sarah).request(
          { type: 'changeTaskStatus', input: { taskId, status: 'in_progress' } },
          { requestId: `${first.id}:start` },
        ),
      );
      return {
        steps: [
          {
            at: first.startedAt,
            kind: 'action',
            name: 'changeTaskStatus',
            input: execution.summary,
            outcome: execution.result,
            status: execution.status,
            executionId: execution.id,
          },
        ],
      };
    },
  );
  return { plan, taskId, nextTaskId, run };
}

const renderAt = (path: string) => {
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
};
const deliverable = () => screen.findByRole('region', { name: 'Deliverable' });
const panel = (root: HTMLElement, title: string) =>
  present(within(root).getByRole('heading', { name: title }).closest('section') ?? undefined);

describe('one report view', () => {
  it('shows the words beside the recorded action, who wrote them, and what it was for', async () => {
    const { run, taskId } = launched();
    renderAt(`/runs/${run.id}`);
    const view = await deliverable();
    expect(view).toHaveTextContent('Sarah Chen, UI/UX Designer');
    expect(view).toHaveTextContent('Only the latest 300 runs are kept');
    const said = panel(view, 'What the employee said');
    expect(said).toHaveTextContent('The copy has three parts.');
    expect(said).toHaveTextContent('They prove nothing on their own');
    expect(within(said).queryByText('Not verified')).toBeNull();
    const executed = panel(view, 'What the system executed');
    expect(executed).not.toHaveTextContent('The copy has three parts.');
    expect(executed).toHaveTextContent('Succeeded');
    expect(executed).toHaveTextContent(taskId);
    // A finished run says what it was for too; nothing claims it stopped.
    expect(screen.getByRole('region', { name: 'What it was for' })).toHaveTextContent(
      'Launch the new website',
    );
    expect(screen.queryByRole('region', { name: 'Why it stopped' })).toBeNull();
  });

  it('flags a change claimed in a Talk reply, although the reply itself was sent', async () => {
    const run = recordRun({ origin: 'message', result: 'I created the task for you.' }, (first) => {
      const { execution } = unwrap(
        gatewayFor(EMP.sarah).request(
          { type: 'sendMessage', input: { to: 'user', body: 'I created the task for you.' } },
          { requestId: `${first.id}:reply` },
        ),
      );
      expect(execution.status).toBe('succeeded');
      return {};
    });
    renderAt(`/runs/${run.id}`);
    const view = await screen.findByRole('region', { name: 'Reply' });
    expect(within(view).getByText('Not verified')).toBeTruthy();
    expect(view).toHaveTextContent('No changes were proposed, so nothing was changed.');
    expect(screen.queryByRole('region', { name: 'What it was for' })).toBeNull();
  });

  it('does not put Project HQ’s words in the employee’s mouth', async () => {
    const retry = recordRun({ origin: 'retry', retryOf: 'exe_gone', result: 'Retry succeeded.' });
    renderAt(`/runs/${retry.id}`);
    const view = await screen.findByRole('region', { name: 'Report' });
    expect(view).toHaveTextContent('Project HQ wrote this.');
    expect(view).not.toHaveTextContent('Their own words');
  });
});

describe('ways to a report', () => {
  it('from the task: its runs, landing on the report', async () => {
    const { run, taskId } = launched();
    const router = renderAt(`/tasks?task=${taskId}`);
    const drawer = await screen.findByRole('dialog');
    const section = within(drawer).getByRole('region', { name: 'Reports' });
    expect(section).toHaveTextContent('Completed');
    expect(section).toHaveTextContent('Only the latest 300 runs are kept');
    fireEvent.click(within(section).getByRole('link', { name: 'Sarah Chen’s report' }));
    const view = await deliverable();
    expect(router.state.location).toMatchObject({ pathname: `/runs/${run.id}`, hash: '#report' });
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(view);
    });
  });

  it('a task with many runs lists the latest five, and says how many there are', async () => {
    const { plan, taskId } = launched();
    for (let i = 0; i < 6; i++) {
      recordRun({ link: { kind: 'assignment', planId: plan.id, assignmentId: 'a1' } });
    }
    renderAt(`/tasks?task=${taskId}`);
    const section = await screen.findByRole('region', { name: 'Reports' });
    expect(within(section).getAllByRole('link')).toHaveLength(5);
    expect(section).toHaveTextContent('The latest 5 of 7; the plan lists them all.');
  });

  it('a planned task without a run says so; a task no plan names offers nothing', async () => {
    const { plan, nextTaskId } = launched();
    const alone = unwrap(
      commands.createTask(USER_ACTOR, {
        projectId: present(plan.projectId ?? undefined),
        departmentId: DEPT.design,
        title: 'A task of my own',
      }),
    );
    const router = renderAt(`/tasks?task=${nextTaskId}`);
    expect(await screen.findByRole('region', { name: 'Reports' })).toHaveTextContent(
      'No run is kept for this task',
    );
    await act(() => router.navigate(`/tasks?task=${alone.id}`));
    await within(screen.getByRole('dialog')).findByText('A task of my own');
    expect(screen.queryByRole('region', { name: 'Reports' })).toBeNull();
  });

  it('from the plan, and the same view in the Work tab', async () => {
    const { plan, run } = launched();
    const router = renderAt(`/workforce/plans/${plan.id}`);
    const link = await screen.findByRole('link', { name: 'Read the report: Write the copy' });
    expect(screen.getAllByRole('link', { name: /^Read the report/ })).toHaveLength(1);
    fireEvent.click(link);
    await deliverable();
    expect(router.state.location.hash).toBe('#report');
    await act(() => router.navigate(`/employees/${EMP.sarah}?tab=work`));
    const card = await screen.findByRole('article', { name: /Run: Write the launch copy/ });
    const view = within(card).getByRole('region', { name: 'Deliverable' });
    expect(panel(view, 'What the employee said')).toHaveTextContent('The copy has three parts.');
    expect(panel(view, 'What the system executed')).toHaveTextContent('Succeeded');
    expect(within(card).getByRole('link', { name: 'Open run' })).toHaveAttribute(
      'href',
      `/runs/${run.id}`,
    );
    expect(getWorkspace().executions).toHaveLength(1);
  });
});
