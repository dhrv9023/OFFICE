// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { commands } from '@/commands';
import type { EmployeeId, ProjectId } from '@/domain/ids';
import { USER_ACTOR } from '@/domain/types';
import { getWorkspace } from '@/stores/workspace';
import { EMP } from '@/test/factories';
import { unwrap } from '@/test/harness';
import { freshWorkspace, renderApp } from '@/test/render';
import type * as Workforce from '@/app/workforce';

type WorkforceModule = typeof Workforce;

/*
 * R6 "New work" through the real shell, stores and commands. The coordinator's
 * model is a TEST DOUBLE: draftWithCoordinator is replaced by a function that
 * saves a coordinator-authored draft the way the real one does, or fails.
 */

const coordinator = vi.hoisted(() => ({
  calls: 0,
  mode: 'ok',
  release: null as null | (() => void),
}));

vi.mock('@/app/workforce', async (importOriginal) => {
  const actual = await importOriginal<WorkforceModule>();
  const { commands: real } = await import('@/commands');
  const { USER_ACTOR: founder } = await import('@/domain/types');
  return {
    ...actual,
    draftWithCoordinator: async (input: {
      objective: string;
      instructions: string;
      projectId: ProjectId | null;
      coordinatorId: EmployeeId;
      candidateIds: EmployeeId[];
    }) => {
      coordinator.calls++;
      if (coordinator.mode === 'hold')
        await new Promise<void>((resolve) => {
          coordinator.release = resolve;
        });
      if (coordinator.mode === 'fail')
        return { ok: false, reason: 'The model did not answer in time.' };
      const [first, second] = input.candidateIds;
      const EMP_FALLBACK = input.coordinatorId;
      const saved = real.createPlan(founder, {
        objective: input.objective,
        instructions: input.instructions,
        projectId: input.projectId,
        assignments: [
          { id: 'a1', title: 'Draft the copy', employeeId: first ?? EMP_FALLBACK },
          {
            id: 'a2',
            title: 'Lay out the page',
            employeeId: second ?? first ?? EMP_FALLBACK,
            dependsOn: ['a1'],
          },
        ],
        author: {
          kind: 'coordinator',
          employeeId: input.coordinatorId,
          providerId: 'gemini',
          model: 'model-a',
        },
      });
      if (!saved.ok) return { ok: false, reason: saved.error.message };
      return { ok: true, plan: saved.value, rationale: 'Copy first, then layout.' };
    },
  };
});

vi.mock('@/game/createGame', () => ({
  createGame: () => ({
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
  }),
}));

beforeEach(async () => {
  coordinator.calls = 0;
  coordinator.mode = 'ok';
  coordinator.release = null;
  localStorage.clear();
  await freshWorkspace();
});

const counts = () => {
  const state = getWorkspace();
  return {
    projects: Object.keys(state.projects).length,
    tasks: Object.keys(state.tasks).length,
    plans: state.plans.length,
  };
};
const must = <T,>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error('missing');
  return value;
};
const sheet = () => must(document.querySelector<HTMLElement>('[data-new-work]'));
const step = () => sheet().getAttribute('data-new-work');
const next = () => {
  fireEvent.click(within(sheet()).getByRole('button', { name: /^Next:/ }));
};

async function describeAndContext(name = 'Pricing launch') {
  fireEvent.change(await screen.findByLabelText('What do you want done?'), {
    target: { value: 'Prepare the pricing page launch' },
  });
  next();
  await waitFor(() => {
    expect(step()).toBe('context');
  });
  fireEvent.click(screen.getByRole('radio', { name: /new project/i }));
  fireEvent.change(screen.getByLabelText('Name of the new project'), {
    target: { value: name },
  });
}

async function manualPlan() {
  await describeAndContext();
  next();
  await waitFor(() => {
    expect(step()).toBe('plan');
  });
  fireEvent.click(screen.getByRole('button', { name: /add an assignment/i }));
  const first = screen.getByRole('group', { name: 'Assignment 1' });
  fireEvent.change(within(first).getByLabelText('Who'), { target: { value: EMP.sarah } });
  fireEvent.change(within(first).getByLabelText('What they should do'), {
    target: { value: 'Design the page' },
  });
  fireEvent.click(screen.getByRole('button', { name: /add an assignment/i }));
  const second = screen.getByRole('group', { name: 'Assignment 2' });
  fireEvent.change(within(second).getByLabelText('Who'), { target: { value: EMP.ryan } });
  fireEvent.change(within(second).getByLabelText('What they should do'), {
    target: { value: 'Build the page' },
  });
  fireEvent.click(within(second).getByRole('checkbox', { name: /Design the page/ }));
}

describe('New work: opening, steps and closing (R6)', () => {
  it('opens from the Work menu beside the office', async () => {
    const { router } = renderApp('/');
    fireEvent.click(await screen.findByRole('button', { name: /^Work/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /New work/ }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/work/new');
    });
    expect(await screen.findByRole('heading', { name: 'What should get done?' })).toBeTruthy();
  });

  it('opens from an employee profile with that person chosen', async () => {
    const { router } = renderApp(`/employees/${EMP.sarah}?tab=work`);
    fireEvent.click(await screen.findByRole('link', { name: /Plan new work with/ }));
    await waitFor(() => {
      expect(router.state.location.search).toBe(`?people=${EMP.sarah}`);
    });
    fireEvent.change(await screen.findByLabelText('What do you want done?'), {
      target: { value: 'Refresh the logo' },
    });
    next();
    await waitFor(() => {
      expect(step()).toBe('context');
    });
    expect(screen.getByText(/1 of \d+ chosen/)).toBeTruthy();
  });

  it('will not move past a step with a problem, and says what it is in place', async () => {
    renderApp('/work/new');
    await screen.findByLabelText('What do you want done?');
    next();
    expect(step()).toBe('describe');
    const field = screen.getByLabelText('What do you want done?');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    // The error is associated with the field.
    const describedBy = field.getAttribute('aria-describedby') ?? '';
    expect(describedBy).not.toBe('');
    expect(
      describedBy
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' '),
    ).toMatch(/\S/);
  });

  it('an address cannot skip ahead past an unfinished step', async () => {
    renderApp('/work/new?step=launch');
    await screen.findByLabelText('What do you want done?');
    expect(step()).toBe('describe');
  });

  it('Back and Forward move between steps with the draft intact', async () => {
    const { router } = renderApp('/work/new');
    await describeAndContext();
    await act(async () => {
      await router.navigate(-1);
    });
    await waitFor(() => {
      expect(step()).toBe('describe');
    });
    expect(screen.getByLabelText<HTMLTextAreaElement>('What do you want done?').value).toBe(
      'Prepare the pricing page launch',
    );
    await act(async () => {
      await router.navigate(1);
    });
    await waitFor(() => {
      expect(step()).toBe('context');
    });
    expect(screen.getByLabelText<HTMLInputElement>('Name of the new project').value).toBe(
      'Pricing launch',
    );
  });

  it('moves the focus to each step heading', async () => {
    renderApp('/work/new');
    await describeAndContext();
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe(
        'Where does it belong, and who could do it?',
      );
    });
  });

  it('closing an untouched sheet asks nothing and creates nothing', async () => {
    const before = counts();
    const { router } = renderApp('/work/new');
    await screen.findByLabelText('What do you want done?');
    await act(async () => {
      await router.navigate('/');
    });
    expect(router.state.location.pathname).toBe('/');
    expect(screen.queryByRole('dialog', { name: 'Leave New work?' })).toBeNull();
    expect(counts()).toEqual(before);
  });

  it('closing a started draft asks; Keep editing stays, Discard leaves and creates nothing', async () => {
    const before = counts();
    const { router } = renderApp('/work/new');
    await manualPlan();
    await act(async () => {
      await router.navigate('/');
    });
    const dialog = await screen.findByRole('dialog', { name: 'Leave New work?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Leave New work?' })).toBeNull();
    });
    expect(router.state.location.pathname).toBe('/work/new');
    expect(step()).toBe('plan');

    await act(async () => {
      await router.navigate('/');
    });
    fireEvent.click(
      within(await screen.findByRole('dialog', { name: 'Leave New work?' })).getByRole('button', {
        name: 'Discard',
      }),
    );
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/');
    });
    expect(counts()).toEqual(before);
  });

  it('Save as draft keeps a draft objective only: no project, no tasks', async () => {
    const before = counts();
    const { router } = renderApp('/work/new');
    await manualPlan();
    await act(async () => {
      await router.navigate('/');
    });
    fireEvent.click(
      within(await screen.findByRole('dialog', { name: 'Leave New work?' })).getByRole('button', {
        name: 'Save as draft',
      }),
    );
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/');
    });
    expect(counts()).toEqual({ ...before, plans: before.plans + 1 });
    expect(getWorkspace().plans.at(-1)?.status).toBe('draft');
  });
});

describe('New work: the plan (R6)', () => {
  it('shows a circular order in place and does not let it through', async () => {
    renderApp('/work/new');
    await manualPlan();
    const first = screen.getByRole('group', { name: 'Assignment 1' });
    fireEvent.click(within(first).getByRole('checkbox', { name: /Build the page/ }));
    next();
    expect(step()).toBe('plan');
    expect((await screen.findAllByText(/depend on each other in a circle/)).length).toBeGreaterThan(
      0,
    );
  });

  it('holds at most eight assignments and says why', async () => {
    renderApp('/work/new');
    await describeAndContext();
    next();
    await waitFor(() => {
      expect(step()).toBe('plan');
    });
    const add = () => screen.getByRole('button', { name: /add an assignment/i });
    for (let index = 0; index < 8; index++) fireEvent.click(add());
    expect(screen.getAllByRole('group', { name: /^Assignment \d$/ })).toHaveLength(8);
    expect((add() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/8 is the most one plan holds/)).toBeTruthy();
  });

  it('without an AI-configured employee, explains the coordinator is unavailable; manual still works', async () => {
    renderApp('/work/new');
    await manualPlan();
    expect(screen.getByText(/no employee has an AI model/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Suggest a team' })).toBeNull();
    next();
    await waitFor(() => {
      expect(step()).toBe('review');
    });
    expect(coordinator.calls).toBe(0);
  });

  it('asks the coordinator only when pressed, shows its model, and its draft is editable', async () => {
    unwrap(
      commands.updateAgentConfig(USER_ACTOR, {
        employeeId: EMP.alex,
        patch: { provider: 'gemini', model: 'model-a' },
      }),
    );
    renderApp('/work/new');
    await describeAndContext();
    next();
    await waitFor(() => {
      expect(step()).toBe('plan');
    });
    expect(coordinator.calls).toBe(0);
    expect(screen.getByRole('combobox', { name: /Whose AI model drafts it/ })).toBeTruthy();
    expect(screen.getByText(/model-a/)).toBeTruthy();
    coordinator.mode = 'hold';
    fireEvent.click(screen.getByRole('button', { name: 'Suggest a team' }));
    expect(await screen.findByText(/Asking model-a/i)).toBeTruthy();
    coordinator.mode = 'ok';
    await act(async () => {
      coordinator.release?.();
      await Promise.resolve();
    });
    const first = await screen.findByRole('group', { name: 'Assignment 1' });
    expect(coordinator.calls).toBe(1);
    expect(screen.getByText(/Copy first, then layout/)).toBeTruthy();
    // A suggestion is a draft, never launched or approved.
    expect(getWorkspace().plans.at(-1)?.status).toBe('draft');
    expect(counts().tasks).toBe(0);
    fireEvent.change(within(first).getByLabelText('What they should do'), {
      target: { value: 'Write the pricing copy' },
    });
    expect(within(first).getByLabelText<HTMLInputElement>('What they should do').value).toBe(
      'Write the pricing copy',
    );
  });

  it('reports a coordinator failure honestly and keeps the draft', async () => {
    unwrap(
      commands.updateAgentConfig(USER_ACTOR, {
        employeeId: EMP.alex,
        patch: { provider: 'gemini', model: 'model-a' },
      }),
    );
    coordinator.mode = 'fail';
    renderApp('/work/new');
    await describeAndContext();
    next();
    await waitFor(() => {
      expect(step()).toBe('plan');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Suggest a team' }));
    expect(await screen.findByText(/No suggestion: The model did not answer in time/)).toBeTruthy();
    expect(getWorkspace().plans).toEqual([]);
  });
});

describe('New work: review and launch (R6)', () => {
  async function toLaunch() {
    await manualPlan();
    next();
    await waitFor(() => {
      expect(step()).toBe('review');
    });
    next();
    await waitFor(() => {
      expect(step()).toBe('launch');
    });
  }

  it('reviews owner, order in words, readiness and approvals before anything exists', async () => {
    const before = counts();
    renderApp('/work/new');
    await manualPlan();
    next();
    await waitFor(() => {
      expect(step()).toBe('review');
    });
    const build = screen.getByRole('article', { name: /Assignment 2: Build the page/ });
    expect(within(build).getByText(/“Design the page” \(Sarah Chen\)/)).toBeTruthy();
    expect(within(build).getByText(/Ryan/)).toBeTruthy();
    expect(within(build).getByText(/no AI run starts until this is fixed/)).toBeTruthy();
    expect(within(build).getAllByText(/always needs the founder/).length).toBeGreaterThan(0);
    expect(counts()).toEqual(before);
  });

  it('Edit from Review returns to that assignment', async () => {
    renderApp('/work/new');
    await manualPlan();
    next();
    await waitFor(() => {
      expect(step()).toBe('review');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Edit assignment 2' }));
    await waitFor(() => {
      expect(step()).toBe('plan');
    });
    await waitFor(() => {
      expect((document.activeElement as HTMLInputElement | null)?.value).toBe('Build the page');
    });
  });

  it('creates nothing until Launch is pressed; then the project, plan and tasks exist once and the office shows them', async () => {
    const before = counts();
    const { router } = renderApp('/work/new');
    await toLaunch();
    expect(screen.getByText(/Nothing starts until you press Launch/)).toBeTruthy();
    expect(counts()).toEqual(before);
    const launch = screen.getByRole('button', { name: 'Launch 2 assignments' });
    fireEvent.click(launch);
    fireEvent.click(launch);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/office');
    });
    expect(counts()).toEqual({
      projects: before.projects + 1,
      tasks: before.tasks + 2,
      plans: before.plans + 1,
    });
    const notice = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-launch-notice]');
      expect(found).not.toBeNull();
      return must(found);
    });
    expect(within(notice).getByRole('link', { name: /Open the objective/ })).toBeTruthy();
    expect(within(notice).getByRole('link', { name: /Design the page/ })).toBeTruthy();
    expect(within(notice).getByRole('link', { name: /Build the page/ })).toBeTruthy();
  });

  it('a failed launch says what exists, and a retry does not duplicate it', async () => {
    const before = counts();
    const launchPlan = vi.spyOn(commands, 'launchPlan').mockReturnValueOnce({
      ok: false,
      error: { code: 'persistence', message: 'The workspace could not be saved.' },
    } as unknown as ReturnType<typeof commands.launchPlan>);
    const { router } = renderApp('/work/new');
    await toLaunch();
    fireEvent.click(screen.getByRole('button', { name: 'Launch 2 assignments' }));
    expect(await screen.findByText(/could not be saved/)).toBeTruthy();
    expect(router.state.location.pathname).toBe('/work/new');
    expect(counts()).toEqual({ ...before, projects: before.projects + 1, plans: before.plans + 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Launch 2 assignments' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/office');
    });
    expect(counts()).toEqual({
      projects: before.projects + 1,
      tasks: before.tasks + 2,
      plans: before.plans + 1,
    });
    launchPlan.mockRestore();
  });
});
