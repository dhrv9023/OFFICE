// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appRoutes } from '@/app/routes';
import type { CreateGameOptions, GameHandle } from '@/game/createGame';
import { commands, gatewayFor } from '@/commands';
import type { TaskId } from '@/domain/ids';
import { defaultGrants } from '@/domain/rules/access';
import { USER_ACTOR } from '@/domain/types';
import { getWorkspace } from '@/stores/workspace';
import { DEPT, EMP } from '@/test/factories';
import { present, unwrap } from '@/test/harness';
import { freshWorkspace } from '@/test/render';
import { AppShell } from '../AppShell';
import { sheet } from '../sheets';
import { OfficeRoute } from './OfficeRoute';

/*
 * R2: the office is mounted once in the shell; pages open in sheets above it.
 * The Phaser game is a fake that records how the shell drives it.
 */

interface FakeGame {
  options: CreateGameOptions;
  handle: { [K in keyof GameHandle]: ReturnType<typeof vi.fn> };
}
const games: FakeGame[] = [];
let failNextGame = false;

vi.mock('@/game/createGame', () => ({
  createGame: (options: CreateGameOptions) => {
    if (failNextGame) {
      failNextGame = false;
      throw new Error('WebGL is not available.');
    }
    const handle = {
      setViewModel: vi.fn(),
      zoomBy: vi.fn(),
      setVirtualDirection: vi.fn(),
      setPaused: vi.fn(),
      setViewportInset: vi.fn(),
      focusEmployee: vi.fn(() => true),
      recenter: vi.fn(),
      trackMarkers: vi.fn(),
      setBackdrop: vi.fn(),
      select: vi.fn(),
      destroy: vi.fn(),
    };
    games.push({ options, handle });
    return handle;
  },
}));

beforeEach(async () => {
  games.length = 0;
  failNextGame = false;
  localStorage.clear();
  localStorage.setItem('project-hq:office-intro-seen', 'true');
  await freshWorkspace();
});

const renderAt = (path: string, routes = appRoutes) => {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
};
const go = async (router: ReturnType<typeof renderAt>, path: string) => {
  await act(async () => {
    await router.navigate(path);
  });
};
const host = () => present(document.querySelector<HTMLElement>('[data-office-host]'));
const sheetPanel = () => document.querySelector<HTMLElement>('[data-sheet]');
const readyGame = async () => {
  await waitFor(() => {
    expect(games.length).toBeGreaterThan(0);
  });
  const game = present(games.at(-1));
  act(() => {
    game.options.bus.emit('scene.ready', { sceneKey: 'OfficeScene' });
  });
  return game;
};
const pressEscape = (target: Element = document.body) => {
  fireEvent.keyDown(target, { key: 'Escape' });
};
const hud = () => screen.getByRole('navigation', { name: 'Main' });
/** Opens the HUD's Work menu by keyboard and chooses a page. */
const openWork = async (label: string) => {
  fireEvent.keyDown(within(hud()).getByRole('button', { name: 'Work' }), { key: 'ArrowDown' });
  await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(`^${label}`) }));
};

describe('persistent office (R2)', () => {
  it('keeps one game across navigation, paused under a full sheet and resumed after', async () => {
    const router = renderAt('/office');
    const game = await readyGame();
    await go(router, '/projects');
    await screen.findByRole('heading', { level: 1, name: 'Projects' });
    expect(host().dataset.officeHost).toBe('covered');
    expect(host()).toHaveAttribute('inert');
    expect(game.handle.setPaused).toHaveBeenLastCalledWith(true);
    await go(router, '/approvals');
    expect(host().dataset.officeHost).toBe('beside');
    expect(host()).not.toHaveAttribute('inert');
    expect(game.handle.setPaused).toHaveBeenLastCalledWith(false);
    await go(router, '/tasks');
    await go(router, '/office');
    expect(host().dataset.officeHost).toBe('shown');
    expect(game.handle.setPaused).toHaveBeenLastCalledWith(false);
    expect(games).toHaveLength(1);
    expect(game.handle.destroy).not.toHaveBeenCalled();
  });

  it('does not load the office for a deep link to a full sheet until the office is shown', async () => {
    const router = renderAt('/tasks');
    await screen.findByRole('heading', { level: 1, name: 'Tasks' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(games).toHaveLength(0);
    await go(router, '/office');
    await readyGame();
    expect(games).toHaveLength(1);
  });

  it('opens every route in its sheet, with its name, above the office', async () => {
    const cases: [string, 'side' | 'full' | null, string][] = [
      // R4: the office is the home screen; the dashboard moved to /dashboard.
      ['/', null, ''],
      ['/dashboard', 'full', 'Dashboard'],
      ['/office', null, ''],
      ['/workforce', 'full', 'Workforce'],
      ['/workforce/departments/dept_design', 'side', 'Department'],
      ['/workforce/plans/new', 'full', 'Business objective'],
      ['/employees', 'full', 'Employees'],
      ['/approvals', 'side', 'Approvals'],
      ['/runs', 'full', 'Runs'],
      ['/runs/run_missing', 'full', 'Run'],
      ['/projects', 'full', 'Projects'],
      ['/projects/prj_missing', 'full', 'Project'],
      ['/tasks', 'full', 'Tasks'],
      ['/meetings', 'full', 'Meetings'],
      ['/activity', 'full', 'Activity'],
      ['/settings', 'full', 'Settings'],
      ['/no-such-page', 'full', 'Page not found'],
    ];
    const router = renderAt('/office');
    for (const [path, kind, label] of cases) {
      await go(router, path);
      const panel = sheetPanel();
      if (kind === null) {
        expect(panel, path).toBeNull();
        expect(host().dataset.officeHost, path).toBe('shown');
      } else {
        expect(panel?.dataset.sheet, path).toBe(kind);
        expect(panel, path).toHaveAttribute('aria-label', label);
        expect(host().dataset.officeHost, path).toBe(kind === 'side' ? 'beside' : 'covered');
      }
      expect(router.state.location.pathname).toBe(path);
    }
    await readyGame();
    expect(games).toHaveLength(1);
  });

  it('moves focus into a sheet and back to the control that opened it', async () => {
    const router = renderAt('/office');
    await readyGame();
    // R4: pages open from the HUD's Work menu (the sidebar was retired).
    const link = within(hud()).getByRole('button', { name: 'Work' });
    await openWork('Projects');
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/projects');
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(sheetPanel());
    });
    fireEvent.click(screen.getByRole('button', { name: 'Close Projects' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/office');
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(link);
    });
  });

  it('closes a sheet on Escape, but not while typing, and a dialog above it closes first', async () => {
    const router = renderAt('/projects');
    await screen.findByRole('heading', { level: 1, name: 'Projects' });
    // Escape in a form field of the page leaves the page open.
    const search = sheetPanel()?.querySelector('input');
    if (search) {
      pressEscape(search);
      expect(router.state.location.pathname).toBe('/projects');
    }
    // A dialog above the sheet: Escape closes the dialog only.
    fireEvent.click(present(screen.getAllByRole('button', { name: /new project/i })[0]));
    const dialog = await screen.findByRole('dialog', { name: /new project/i });
    expect(document.body.style.overflow).toBe('hidden');
    pressEscape(dialog);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /new project/i })).toBeNull();
    });
    expect(router.state.location.pathname).toBe('/projects');
    expect(document.body.style.overflow).toBe('');
    // Now Escape closes the sheet.
    pressEscape();
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/office');
    });
  });

  it('keeps the HUD working above any sheet', async () => {
    const router = renderAt('/projects');
    await screen.findByRole('heading', { level: 1, name: 'Projects' });
    await openWork('Runs');
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/runs');
    });
    expect(sheetPanel()?.dataset.sheet).toBe('full');
    fireEvent.click(screen.getByRole('button', { name: 'Close Runs' }));
    await waitFor(() => {
      expect(sheetPanel()).toBeNull();
    });
  });
});

function Boom(): never {
  throw new Error('The page broke.');
}

describe('failure isolation (R2)', () => {
  it('a page that crashes shows its own error; the office and the other pages keep working', async () => {
    const routes = [
      {
        path: '/',
        element: <AppShell />,
        children: [
          { path: 'office', element: <OfficeRoute />, handle: sheet(null, 'Virtual Office') },
          { path: 'boom', element: <Boom />, handle: sheet('full', 'Broken page') },
          { path: 'side-boom', element: <Boom />, handle: sheet('side', 'Broken panel') },
        ],
      },
    ];
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const router = renderAt('/office', routes);
    const game = await readyGame();
    await go(router, '/side-boom');
    expect(await screen.findByText('This page hit a problem')).toBeTruthy();
    expect(screen.getByRole('application', { name: 'Virtual office' })).toBeTruthy();
    await go(router, '/boom');
    expect(await screen.findByText('This page hit a problem')).toBeTruthy();
    await go(router, '/office');
    expect(screen.queryByText('This page hit a problem')).toBeNull();
    expect(games).toHaveLength(1);
    expect(game.handle.destroy).not.toHaveBeenCalled();
  });

  it('when the office cannot start, pages still work and the team is still reachable', async () => {
    failNextGame = true;
    const router = renderAt('/office');
    expect(await screen.findByText("The office couldn't be displayed")).toBeTruthy();
    expect(screen.getByRole('complementary', { name: 'Office inspector' })).toBeTruthy();
    await go(router, '/tasks');
    expect(await screen.findByRole('heading', { level: 1, name: 'Tasks' })).toBeTruthy();
    await go(router, '/approvals');
    expect(await screen.findByRole('heading', { level: 1, name: 'Approvals' })).toBeTruthy();
    expect(games).toHaveLength(0);
  });
});

/** A real pending approval: the project manager asks to delete a task (no AI involved). */
function pendingApproval() {
  const project = unwrap(commands.createProject(USER_ACTOR, { name: 'Website' }));
  const taskId: TaskId = unwrap(
    commands.createTask(USER_ACTOR, {
      projectId: project.id,
      departmentId: DEPT.design,
      title: 'Old moodboard',
      assigneeId: EMP.sarah,
    }),
  ).id;
  unwrap(
    commands.updateAccessProfile(USER_ACTOR, {
      employeeId: EMP.alex,
      status: 'active',
      grants: [
        ...defaultGrants({ departmentId: DEPT.management }),
        { permission: 'task.delete', scope: 'any', requiresApproval: false },
      ],
    }),
  );
  unwrap(
    gatewayFor(EMP.alex).request(
      { type: 'deleteTask', input: { taskId } },
      { requestId: 'del-1', reason: 'Superseded by the new brand.' },
    ),
  );
  const approval = present(getWorkspace().approvals.find((item) => item.status === 'pending'));
  return approval;
}

const needsYou = () => within(hud()).getByRole('button', { name: /^Needs you/ });

describe('HUD: People (R4)', () => {
  it.each([
    ['the office', '/office'],
    ['a full sheet (office paused)', '/projects'],
    ['a side sheet', '/approvals'],
  ])('from %s, choosing someone shows them in the office', async (_state, path) => {
    const router = renderAt('/office');
    const game = await readyGame();
    await go(router, path);
    fireEvent.click(within(hud()).getByRole('button', { name: 'People' }));
    const panel = screen.getByRole('dialog', { name: 'People' });
    fireEvent.click(within(panel).getByRole('button', { name: /^Ryan Miller/ }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/office');
    });
    await waitFor(() => {
      expect(game.handle.focusEmployee).toHaveBeenCalledWith(EMP.ryan);
    });
    expect(screen.queryByRole('dialog', { name: 'People' })).toBeNull();
    // The existing details open, as when walking up to them.
    expect(screen.getByRole('heading', { name: 'Ryan Miller' })).toBeTruthy();
    expect(games).toHaveLength(1);
  });

  it('opening, searching and closing the list never touches the camera', async () => {
    renderAt('/office');
    const game = await readyGame();
    const before = Object.fromEntries(
      Object.entries(game.handle).map(([name, fn]) => [name, fn.mock.calls.length]),
    );
    fireEvent.click(within(hud()).getByRole('button', { name: 'People' }));
    const panel = screen.getByRole('dialog', { name: 'People' });
    fireEvent.change(within(panel).getByRole('searchbox', { name: 'Find a person' }), {
      target: { value: 'emma' },
    });
    expect(within(panel).getAllByRole('button', { name: /Show in the office/ })).toHaveLength(1);
    fireEvent.change(within(panel).getByRole('searchbox', { name: 'Find a person' }), {
      target: { value: 'nobody here' },
    });
    expect(within(panel).getByText('No one matches “nobody here”.')).toBeTruthy();
    pressEscape(panel);
    expect(screen.queryByRole('dialog', { name: 'People' })).toBeNull();
    for (const name of ['focusEmployee', 'zoomBy', 'recenter', 'setViewportInset'] as const) {
      expect(game.handle[name].mock.calls.length, name).toBe(before[name]);
    }
  });

  it('a person chosen before the office has started is shown once it is ready', async () => {
    const router = renderAt('/tasks');
    await screen.findByRole('heading', { level: 1, name: 'Tasks' });
    expect(games).toHaveLength(0);
    fireEvent.click(within(hud()).getByRole('button', { name: 'People' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'People' })).getByRole('button', {
        name: /^Emma Wilson/,
      }),
    );
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/office');
    });
    const game = await readyGame();
    expect(game.handle.focusEmployee).toHaveBeenCalledWith(EMP.emma);
    expect(screen.queryByText(/can't be shown in the office/)).toBeNull();
  });
});

describe('HUD: Needs you (R4)', () => {
  it('counts only real records: nothing pending, no badge; a request, a count of 1', async () => {
    const router = renderAt('/office');
    await readyGame();
    expect(needsYou()).toHaveAccessibleName(/^Needs you: nothing needs you/);
    expect(document.querySelector('[data-attention-count]')).toBeNull();
    act(() => {
      pendingApproval();
    });
    expect(needsYou()).toHaveAccessibleName(/^Needs you: 1 item needs you/);
    expect(document.querySelector('[data-attention-count]')?.textContent).toBe('1');
    expect(router.state.location.pathname).toBe('/office');
  });

  it.each([
    ['the office', '/office', null],
    ['a full page (office paused behind it)', '/projects', null],
    ['a side panel', '/workforce/departments/dept_design', null],
    ['another route', '/settings', null],
    ['the People list', '/office', 'people'],
  ] as const)(
    'a pending approval is one click away from %s, and opens that request',
    async (_state, path, panel) => {
      const approval = pendingApproval();
      const router = renderAt('/office');
      const game = await readyGame();
      await go(router, path);
      if (path === '/projects') {
        expect(host()).toHaveAttribute('inert');
        expect(game.handle.setPaused).toHaveBeenLastCalledWith(true);
      }
      if (panel === 'people') {
        fireEvent.click(within(hud()).getByRole('button', { name: 'People' }));
        expect(screen.getByRole('dialog', { name: 'People' })).toBeTruthy();
      }
      // The button is outside every sheet and never inert.
      expect(needsYou().closest('[inert]')).toBeNull();
      expect(needsYou().closest('[data-sheet]')).toBeNull();
      fireEvent.click(needsYou()); // the one click
      const tray = screen.getByRole('dialog', { name: 'Needs you' });
      const decisions = within(tray).getByRole('region', { name: 'Waiting for your decision' });
      fireEvent.click(within(decisions).getByRole('button', { name: /Review request/ }));
      await waitFor(() => {
        expect(router.state.location.pathname).toBe('/approvals');
      });
      expect(router.state.location.search).toBe(`?request=${approval.id}`);
      await waitFor(() => {
        expect(document.activeElement?.id).toBe(`request-${approval.id}`);
      });
    },
  );

  it('dismissing or reading notifications changes no request and does not hide it', async () => {
    const approval = pendingApproval();
    renderAt('/office');
    await readyGame();
    fireEvent.click(needsYou());
    const tray = screen.getByRole('dialog', { name: 'Needs you' });
    const updates = within(tray).getByRole('region', { name: 'Updates' });
    fireEvent.click(within(updates).getByRole('button', { name: 'Mark all read' }));
    for (const dismiss of within(updates).queryAllByRole('button', { name: /^Dismiss:/ })) {
      fireEvent.click(dismiss);
    }
    expect(getWorkspace().notifications.every((item) => item.dismissed)).toBe(true);
    const stored = present(getWorkspace().approvals.find((item) => item.id === approval.id));
    expect(stored.status).toBe('pending');
    expect(stored).toEqual(approval);
    expect(within(tray).getByRole('region', { name: 'Waiting for your decision' })).toBeTruthy();
    expect(needsYou()).toHaveAccessibleName(/^Needs you: 1 item needs you/);
  });

  it('a blocked task is listed and opens its task details over the current page', async () => {
    const project = unwrap(commands.createProject(USER_ACTOR, { name: 'Website' }));
    const task = unwrap(
      commands.createTask(USER_ACTOR, {
        projectId: project.id,
        departmentId: DEPT.design,
        title: 'Brand colours',
        assigneeId: EMP.sarah,
      }),
    );
    unwrap(
      commands.changeTaskStatus(USER_ACTOR, {
        taskId: task.id,
        status: 'blocked',
        reason: 'Waiting for the logo files.',
      }),
    );
    const router = renderAt('/office');
    await readyGame();
    fireEvent.click(needsYou());
    const tray = screen.getByRole('dialog', { name: 'Needs you' });
    const blocked = within(tray).getByRole('region', { name: 'Blocked work' });
    expect(within(blocked).getByText(/Waiting for the logo files/)).toBeTruthy();
    fireEvent.click(within(blocked).getByRole('button', { name: /Brand colours/ }));
    await waitFor(() => {
      expect(router.state.location.search).toBe(`?task=${task.id}`);
    });
    expect(router.state.location.pathname).toBe('/office');
  });
});

describe('employee card and profile (R5)', () => {
  it('People → card → profile: a side sheet beside the live office; closing returns to the card', async () => {
    const router = renderAt('/office');
    const game = await readyGame();
    fireEvent.click(within(hud()).getByRole('button', { name: 'People' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'People' })).getByRole('button', {
        name: /^Ryan Miller/,
      }),
    );
    const card = await waitFor(() =>
      present(document.querySelector<HTMLElement>('[data-employee-card]')),
    );
    expect(within(card).getByRole('heading', { name: 'Ryan Miller' })).toBeTruthy();
    const cameraCalls = game.handle.focusEmployee.mock.calls.length;

    fireEvent.click(within(card).getByRole('link', { name: "Open Ryan Miller's profile" }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/employees/${EMP.ryan}`);
    });
    expect(sheetPanel()?.dataset.sheet).toBe('side');
    expect(sheetPanel()).toHaveAttribute('aria-label', 'Employee profile');
    expect(host().dataset.officeHost).toBe('beside');
    expect(game.handle.setPaused).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole('heading', { level: 1, name: 'Ryan Miller' })).toBeTruthy();
    // The tab is in the address, so it survives a reload and Back.
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    expect(router.state.location.search).toBe('?tab=settings');

    fireEvent.click(screen.getByRole('button', { name: 'Close Employee profile' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/office');
    });
    // Still selected, same game, camera not moved by opening or closing the profile.
    expect(document.querySelector('[data-employee-card]')).toHaveAttribute(
      'data-employee-card',
      EMP.ryan,
    );
    expect(game.handle.focusEmployee.mock.calls.length).toBe(cameraCalls);
    expect(games).toHaveLength(1);
  });

  it('opens on the tab in the address; from a full page the office resumes beside it', async () => {
    const router = renderAt('/office');
    const game = await readyGame();
    await go(router, '/projects');
    expect(game.handle.setPaused).toHaveBeenLastCalledWith(true);
    await go(router, `/employees/${EMP.sarah}?tab=work`);
    expect(screen.getByRole('tab', { name: 'Work' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: 'Assign a new task' })).toBeTruthy();
    expect(host().dataset.officeHost).toBe('beside');
    expect(game.handle.setPaused).toHaveBeenLastCalledWith(false);
    // An unknown tab falls back to the overview.
    await go(router, `/employees/${EMP.sarah}?tab=nonsense`);
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
  });

  it('says so when the person is not in the workspace', async () => {
    renderAt('/employees/emp_nobody');
    expect(await screen.findByText('This person is not in the workspace')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'All employees' })).toBeTruthy();
  });
});

describe('#25: pending approvals stay visible and reachable inside modals (R5)', () => {
  const snapshot = () =>
    JSON.stringify({ a: getWorkspace().approvals, n: getWorkspace().notifications });

  it('task drawer: the notice is inside the drawer; "Close and review" closes it and opens Approvals', async () => {
    const approval = pendingApproval();
    const taskId = present(Object.values(getWorkspace().tasks)[0]).id;
    const router = renderAt(`/tasks?task=${taskId}`);
    const drawer = await screen.findByRole('dialog', { name: 'Old moodboard' });
    const notice = within(drawer).getByRole('status');
    expect(notice).toHaveTextContent('A request is waiting for your decision.');
    const before = snapshot();
    // The HUD is behind the modal; the route to the request is inside it.
    fireEvent.click(within(notice).getByRole('button', { name: 'Close and review' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/approvals');
    });
    expect(router.state.location.search).toBe('');
    expect(screen.queryByRole('dialog', { name: 'Old moodboard' })).toBeNull();
    // Nothing was decided, dismissed or read by getting there.
    expect(snapshot()).toBe(before);
    expect(getWorkspace().approvals.find((item) => item.id === approval.id)?.status).toBe(
      'pending',
    );
    // On the Approvals page the decision dialogs do not repeat the notice.
    fireEvent.click(present(screen.getAllByRole('button', { name: /^Approve/ })[0]));
    const decision = await screen.findByRole('alertdialog', { name: /Approve this request/ });
    expect(within(decision).queryByRole('status')).toBeNull();
    pressEscape(decision);
    expect(snapshot()).toBe(before);
  });

  it('form dialog: same notice; Escape closes only the dialog; nothing is created or decided', async () => {
    pendingApproval();
    const router = renderAt('/projects');
    await screen.findByRole('heading', { level: 1, name: 'Projects' });
    const projects = Object.keys(getWorkspace().projects).length;
    const before = snapshot();
    const openForm = async () => {
      fireEvent.click(present(screen.getAllByRole('button', { name: /new project/i })[0]));
      return screen.findByRole('dialog', { name: /new project/i });
    };
    let form = await openForm();
    expect(within(form).getByRole('status')).toHaveTextContent(
      'A request is waiting for your decision.',
    );
    // The notice's button is part of the modal (inside the focus trap).
    expect(form.contains(within(form).getByRole('button', { name: 'Close and review' }))).toBe(
      true,
    );
    // Escape: only the dialog closes; the page under it stays.
    pressEscape(form);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /new project/i })).toBeNull();
    });
    expect(router.state.location.pathname).toBe('/projects');

    form = await openForm();
    fireEvent.change(within(form).getByLabelText('Project name'), {
      target: { value: 'Half-typed' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Close and review' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/approvals');
    });
    expect(screen.queryByRole('dialog', { name: /new project/i })).toBeNull();
    expect(Object.keys(getWorkspace().projects)).toHaveLength(projects);
    expect(snapshot()).toBe(before);
  });

  it('confirmation: the notice informs but offers no way around the confirmation', async () => {
    const approval = pendingApproval();
    const projectId = present(Object.keys(getWorkspace().projects)[0]);
    const router = renderAt(`/projects/${projectId}`);
    fireEvent.click(await screen.findByRole('button', { name: 'More project actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete project/ }));
    const confirm = await screen.findByRole('alertdialog');
    const notice = within(confirm).getByRole('status');
    expect(notice).toHaveTextContent('A request is waiting for your decision.');
    expect(notice).toHaveTextContent('It stays in Needs you until you decide.');
    expect(within(notice).queryByRole('button')).toBeNull();
    const before = snapshot();
    pressEscape(confirm);
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    // Cancelled: the project is still there, the request untouched, the page unchanged.
    expect(
      getWorkspace().projects[projectId as keyof ReturnType<typeof getWorkspace>['projects']],
    ).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/projects/${projectId}`);
    expect(snapshot()).toBe(before);
    // Afterwards it is one HUD click away, as everywhere else.
    fireEvent.click(needsYou());
    expect(
      within(screen.getByRole('dialog', { name: 'Needs you' })).getByRole('region', {
        name: 'Waiting for your decision',
      }),
    ).toBeTruthy();
    expect(getWorkspace().approvals.find((item) => item.id === approval.id)?.status).toBe(
      'pending',
    );
  });

  it('a link that opens a page and the task drawer together leaves focus in the drawer, and it stays there', async () => {
    pendingApproval();
    const taskId = present(Object.values(getWorkspace().tasks)[0]).id;
    const router = renderAt('/office');
    await readyGame();
    await go(router, `/tasks?task=${taskId}`);
    const drawer = await screen.findByRole('dialog', { name: 'Old moodboard' });
    await waitFor(() => {
      expect(drawer.contains(document.activeElement)).toBe(true);
    });
    // The page behind the modal cannot take the focus (keyboard cannot operate it).
    const behind = present(sheetPanel()).querySelector('button');
    present(behind).focus();
    expect(drawer.contains(document.activeElement)).toBe(true);
    within(hud()).getByRole('button', { name: 'People' }).focus();
    expect(drawer.contains(document.activeElement)).toBe(true);
  });

  it('shows nothing in a modal when no request is waiting', async () => {
    renderAt('/projects');
    await screen.findByRole('heading', { level: 1, name: 'Projects' });
    fireEvent.click(present(screen.getAllByRole('button', { name: /new project/i })[0]));
    const form = await screen.findByRole('dialog', { name: /new project/i });
    expect(within(form).queryByRole('status')).toBeNull();
  });
});
