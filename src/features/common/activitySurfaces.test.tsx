// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OfficeViewModel } from '@/bridge/officeViewModel';
import { commands, gatewayFor } from '@/commands';
import { defaultGrants } from '@/domain/rules/access';
import { USER_ACTOR, type Run } from '@/domain/types';
import { systemClock } from '@/services/clock';
import { useUiStore } from '@/stores/uiStore';
import { getWorkspace } from '@/stores/workspace';
import { DEPT, EMP } from '@/test/factories';
import { unwrap } from '@/test/harness';
import { freshWorkspace, renderApp } from '@/test/render';
import { resetWorkforceActivityCache } from './workforceActivity';

/*
 * R7.3: the real screens (People, office inspector, card, profile, Dashboard,
 * Employees, New work, Needs you) on real workspace records. Runs are given to
 * the screens through a stand-in for the read-only run store, so the live
 * runtime (which would, correctly, close a running run no tab executes) does not
 * touch them. The rule itself is tested in the domain and in workforceActivity.
 */

const runs = vi.hoisted(() => ({
  store: null as null | { setState: (s: { runs: unknown[] }) => void },
}));
vi.mock('@/stores/runs', async () => {
  const { createStore } = await import('zustand/vanilla');
  const { useStore } = await import('zustand');
  const store = createStore<{ runs: Run[] }>(() => ({ runs: [] }));
  runs.store = store as never;
  return {
    useRuns: <T,>(selector: (list: readonly Run[]) => T): T =>
      useStore(store, (state) => selector(state.runs)),
    getRuns: () => store.getState().runs,
    subscribeRuns: (listener: () => void) =>
      store.subscribe(() => {
        listener();
      }),
  };
});
const setRuns = (list: Run[]) => {
  act(() => {
    runs.store?.setState({ runs: list });
  });
};

const views: OfficeViewModel[] = [];
vi.mock('@/game/createGame', () => ({
  createGame: () => ({
    setViewModel: (view: OfficeViewModel) => views.push(view),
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

const lastView = (): OfficeViewModel => {
  const view = views.at(-1);
  if (!view) throw new Error('no view model pushed');
  return view;
};
const cardElement = (): HTMLElement => {
  const card = document.querySelector<HTMLElement>('[data-employee-card]');
  if (!card) throw new Error('no employee card');
  return card;
};

const run = (id: string, employeeId: string, status: Run['status']) =>
  ({
    id,
    employeeId,
    status,
    origin: 'instruction',
    instruction: 'Do the work.',
    continuesRunId: null,
    link: null,
    steps: [],
    transcript: [],
    plan: null,
    pendingExecutionIds: [],
    error: status === 'failed' ? { code: 'provider_unavailable', message: 'down' } : null,
    startedAt: '2026-12-10T09:00:00.000Z',
    updatedAt: '2026-12-10T09:00:00.000Z',
    endedAt: status === 'failed' ? '2026-12-10T09:05:00.000Z' : null,
    deliverable: null,
  }) as unknown as Run;

/** Five people, five states: Alex working (a run), Sarah failed, Ryan assigned
 * (task in progress, no run), Daniel blocked, Emma in a meeting. */
const EXPECTED: Record<string, string> = {
  'Alex Morgan': 'Working',
  'Sarah Chen': 'Run failed',
  'Ryan Miller': 'Assigned',
  'Daniel Kim': 'Blocked',
  'Emma Wilson': 'In a meeting',
};

beforeEach(async () => {
  views.length = 0;
  localStorage.clear();
  useUiStore.getState().reset();
  resetWorkforceActivityCache();
  await freshWorkspace();
  runs.store?.setState({ runs: [] });
  const project = unwrap(commands.createProject(USER_ACTOR, { name: 'Launch' }));
  const make = (title: string, assigneeId: string, departmentId: string) =>
    unwrap(
      commands.createTask(USER_ACTOR, {
        projectId: project.id,
        departmentId: departmentId as never,
        title,
        assigneeId: assigneeId as never,
      }),
    ).id;
  const header = make('Build header', EMP.ryan, DEPT.frontend);
  unwrap(commands.changeTaskStatus(USER_ACTOR, { taskId: header, status: 'in_progress' }));
  const report = make('Ship report', EMP.daniel, DEPT.backend);
  unwrap(
    commands.changeTaskStatus(USER_ACTOR, { taskId: report, status: 'blocked', reason: 'Data' }),
  );
  const meeting = unwrap(
    commands.scheduleMeeting(USER_ACTOR, {
      title: 'QA sync',
      participantIds: [EMP.emma],
      roomId: 'room_meeting',
      startsAt: '2026-12-10T10:00',
      durationMinutes: 30,
    }),
  );
  unwrap(commands.startMeeting(USER_ACTOR, { meetingId: meeting.id }));
  runs.store?.setState({
    runs: [run('run_a', EMP.alex, 'running'), run('run_s', EMP.sarah, 'failed')],
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const labelsIn = (scope: HTMLElement) =>
  Object.fromEntries(
    Object.keys(EXPECTED).map((name) => {
      const row = within(scope)
        .getAllByText(name)
        .map((element) => element.closest('li'))
        .find(Boolean);
      const label = Object.values(EXPECTED).find((text) =>
        row ? within(row).queryByText(text, { exact: true }) !== null : false,
      );
      return [name, label ?? null];
    }),
  );

describe('every React surface shows the R7.1 activity (R7.3)', () => {
  it('People: the same states as the office, and "working" counts real runs only', async () => {
    renderApp('/office');
    fireEvent.click(await screen.findByRole('button', { name: /^People/ }));
    const panel = await screen.findByRole('dialog', { name: 'People' });
    expect(labelsIn(panel)).toEqual(EXPECTED);
    expect(within(panel).getByText('1 of 5 working · 1 assigned')).toBeInTheDocument();
    // The accessible name carries the status too.
    expect(
      within(panel).getByRole('button', {
        name: /^Ryan Miller, .*\. Assigned\. Show in the office$/,
      }),
    ).toBeInTheDocument();
  });

  it('office inspector: the same states and counts, and the office markers agree', async () => {
    renderApp('/office');
    const inspector = await screen.findByRole('complementary', { name: 'Office inspector' });
    expect(within(inspector).getByText('Team · 1 of 5 working · 1 assigned')).toBeInTheDocument();
    expect(labelsIn(inspector)).toEqual(EXPECTED);
    await waitFor(() => {
      expect(views.length).toBeGreaterThan(0);
    });
    const view = lastView();
    const indicator = (id: string) => view.employees.find((item) => item.id === id)?.activity;
    expect(indicator(EMP.alex)).toEqual({ indicator: 'running', executing: true });
    expect(indicator(EMP.sarah)).toEqual({ indicator: 'failed', executing: false });
    expect(indicator(EMP.ryan)).toEqual({ indicator: 'assigned', executing: false });
    expect(indicator(EMP.daniel)).toEqual({ indicator: 'blocked', executing: false });
    expect(indicator(EMP.emma)).toEqual({ indicator: 'in_meeting', executing: false });
  });

  it('employee card: "Working now" only with a run; assigned work is not working', async () => {
    renderApp('/office');
    const inspector = await screen.findByRole('complementary', { name: 'Office inspector' });
    fireEvent.click(within(inspector).getByText('Ryan Miller'));
    const card = await screen
      .findByRole('region', { name: /Ryan Miller/ })
      .catch(() => Promise.resolve(cardElement()));
    const now = card.querySelector('[data-employee-now]');
    expect(now?.getAttribute('data-employee-now')).toBe('assigned');
    expect(now?.textContent).toContain('Task in progress');
    expect(now?.textContent).toContain('no AI run right now');
  });

  it('profile: a failed run is "Run failed", not blocked, and the tabs are unchanged', async () => {
    renderApp(`/employees/${EMP.sarah}`);
    const now = await waitFor(() => {
      const found = document.querySelector('[data-employee-now]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(now.getAttribute('data-employee-now')).toBe('failed');
    expect(now.textContent).toContain('Run failed');
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Overview',
      'Work',
      'Talk',
      'Settings',
    ]);
  });

  it('Dashboard: Working counts real runs; assigned work is counted apart', async () => {
    renderApp('/dashboard');
    const working = await screen.findByText('Working', { selector: 'dt span' });
    const tile = working.closest('div') as HTMLElement;
    expect(tile.querySelector('dd')?.textContent).toBe('1');
    expect(tile.textContent).toContain('of 5 · 1 assigned');
    const team = screen.getByRole('region', { name: 'Team' });
    expect(labelsIn(team)).toEqual(EXPECTED);
    expect(screen.getByText(/1 of 5 people are working/)).toBeInTheDocument();
  });

  it('Employees: the overview counts real runs and lists every state present', async () => {
    renderApp('/employees');
    expect(await screen.findByText('1 of 5 working')).toBeInTheDocument();
    const overview =
      screen.getByRole('region', { name: /Right now/ }).closest('section') ?? document.body;
    for (const label of ['Working', 'Assigned', 'In a meeting', 'Run failed', 'Blocked']) {
      expect(within(overview).getAllByText(label).length).toBeGreaterThan(0);
    }
  });

  it('New work: the people list uses the same states (readiness is separate)', async () => {
    renderApp('/work/new');
    fireEvent.change(await screen.findByLabelText('What do you want done?'), {
      target: { value: 'Prepare the launch' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
    const list = await screen.findByRole('list', { name: 'People' });
    expect(labelsIn(list)).toEqual(EXPECTED);
  });

  it('a run ending changes every surface at once: no typing, no "Working"', async () => {
    renderApp('/office');
    const inspector = await screen.findByRole('complementary', { name: 'Office inspector' });
    setRuns([run('run_a', EMP.alex, 'completed'), run('run_s', EMP.sarah, 'failed')]);
    await waitFor(() => {
      expect(within(inspector).getByText('Team · 0 of 5 working · 1 assigned')).toBeInTheDocument();
    });
    expect(labelsIn(inspector)['Alex Morgan']).toBeNull(); // Available: not one of the five labels
    const view = lastView();
    expect(view.employees.find((item) => item.id === EMP.alex)?.activity).toEqual({
      indicator: null,
      executing: false,
    });
  });
});

describe('Needs you: an expired request leaves at once, without the sweep (R7.3)', () => {
  it('counts a pending request before its expiry and drops it after, with the record unchanged', async () => {
    const created = unwrap(
      commands.createTask(USER_ACTOR, {
        projectId: Object.values(getWorkspace().projects)[0]?.id as never,
        departmentId: DEPT.management,
        title: 'Old checklist',
        assigneeId: EMP.alex,
      }),
    );
    unwrap(
      commands.updateAccessProfile(USER_ACTOR, {
        employeeId: EMP.alex,
        status: 'active',
        grants: [
          ...defaultGrants({ departmentId: DEPT.management }),
          { permission: 'task.delete', scope: 'any', requiresApproval: true },
        ],
      }),
    );
    unwrap(
      gatewayFor(EMP.alex).request(
        { type: 'deleteTask', input: { taskId: created.id } },
        { requestId: 'del-1', reason: 'Superseded.' },
      ),
    );
    const approval = getWorkspace().approvals.find((item) => item.status === 'pending');
    expect(approval).toBeDefined();
    renderApp('/office');
    const count = () =>
      document.querySelector('[data-attention-count]')?.getAttribute('data-attention-count');
    await waitFor(() => {
      expect(count()).toBe('3'); // the request, Sarah's failed run, Daniel's blocked task
    });
    // Past its expiry (the sweep has not run): a render drops it; nothing is written.
    vi.spyOn(systemClock, 'now').mockReturnValue(
      new Date(Date.parse(approval?.expiresAt ?? '') + 1).toISOString(),
    );
    fireEvent.click(screen.getByRole('button', { name: /^Needs you/ }));
    await waitFor(() => {
      expect(count()).toBe('2');
    });
    expect(getWorkspace().approvals.find((item) => item.id === approval?.id)?.status).toBe(
      'pending',
    );
  });
});
