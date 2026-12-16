// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Profiler } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameEventBus } from '@/bridge/gameEvents';
import type { MarkerSnapshot, ScreenRect } from '@/bridge/markerGeometry';
import { commands, gatewayFor, runRecorder } from '@/commands';
import type { EmployeeId, TaskId } from '@/domain/ids';
import { defaultGrants } from '@/domain/rules/access';
import { USER_ACTOR, type Run } from '@/domain/types';
import { resetWorkforceActivityCache } from '@/features/common/workforceActivity';
import type { CreateGameOptions } from '@/game/createGame';
import { getRuns } from '@/stores/runs';
import { usePreferences } from '@/stores/preferencesStore';
import { useUiStore } from '@/stores/uiStore';
import { getWorkspace } from '@/stores/workspace';
import { DEPT, EMP } from '@/test/factories';
import { unwrap } from '@/test/harness';
import { freshWorkspace, renderApp } from '@/test/render';
import { createMarkerFeed } from './markerFeed';
import { OffscreenAttention } from './OffscreenAttention';

/*
 * R7.4: the attention buttons on the real office page: real workspace, commands,
 * gateway, run recorder, shared activity hook and routing. Only Phaser is replaced,
 * by a stand-in whose marker reports the tests send themselves.
 */

const game = vi.hoisted(() => ({
  bus: null as GameEventBus | null,
  focusEmployee: vi.fn(() => true),
  trackMarkers: vi.fn(),
}));
vi.mock('@/game/createGame', () => ({
  createGame: (options: CreateGameOptions) => {
    game.bus = options.bus;
    queueMicrotask(() => {
      options.bus.emit('scene.ready', { sceneKey: 'office' });
    });
    return {
      setViewModel: vi.fn(),
      trackMarkers: game.trackMarkers,
      zoomBy: vi.fn(),
      setVirtualDirection: vi.fn(),
      setPaused: vi.fn(),
      setViewportInset: vi.fn(),
      focusEmployee: game.focusEmployee,
      recenter: vi.fn(),
      setBackdrop: vi.fn(),
      select: vi.fn(),
      destroy: vi.fn(),
    };
  },
}));

const WIDTH = 800;
const HEIGHT = 600;
const inside = { left: 300, top: 300, right: 330, bottom: 328 };
const right = { left: 2000, top: 300, right: 2030, bottom: 328 };
const left = { left: -2000, top: 300, right: -1970, bottom: 328 };
let revision = 0;
const snapshot = (places: Partial<Record<EmployeeId, ScreenRect>>): MarkerSnapshot => ({
  revision: ++revision,
  width: WIDTH,
  height: HEIGHT,
  visibleRight: WIDTH,
  markers: Object.entries(places).flatMap(([id, rect]) =>
    rect ? [{ employeeId: id as EmployeeId, rect }] : [],
  ),
});
const report = (places: Partial<Record<EmployeeId, ScreenRect>>) => {
  act(() => {
    game.bus?.emit('markers.moved', snapshot(places));
  });
};
const button = (id: EmployeeId) => document.querySelector<HTMLElement>(`[data-attention="${id}"]`);
const shown = () =>
  [...document.querySelectorAll<HTMLElement>('[data-attention]')].map(
    (item) => item.dataset.attention,
  );

const blockTask = (assigneeId: EmployeeId): TaskId => {
  const project = unwrap(commands.createProject(USER_ACTOR, { name: `Launch ${assigneeId}` }));
  const departmentId = getWorkspace().employees[assigneeId]?.departmentId ?? DEPT.management;
  const task = unwrap(
    commands.createTask(USER_ACTOR, {
      projectId: project.id,
      departmentId,
      title: 'Build header',
      assigneeId,
    }),
  );
  unwrap(commands.changeTaskStatus(USER_ACTOR, { taskId: task.id, status: 'in_progress' }));
  unwrap(
    commands.changeTaskStatus(USER_ACTOR, {
      taskId: task.id,
      status: 'blocked',
      reason: 'Waiting for logos',
    }),
  );
  return task.id;
};
const failRun = (employeeId: EmployeeId) => {
  const now = new Date().toISOString();
  const run: Run = {
    id: runRecorder.newId(),
    employeeId,
    origin: 'instruction',
    instruction: 'Do the work.',
    messageId: null,
    retryOf: null,
    continuesRunId: null,
    link: null,
    status: 'preparing',
    providerId: null,
    model: '',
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
  unwrap(runRecorder.record(run));
  unwrap(
    runRecorder.record({
      ...run,
      status: 'failed',
      endedAt: now,
      error: { code: 'provider_unavailable', message: 'The model did not answer.' },
      deliverable: {
        objective: 'Do the work.',
        summary: 'The run ended early.',
        findings: [],
        recommendations: [],
        outstanding: [],
        completedSteps: [],
        failedSteps: [],
        actions: [],
        entityIds: [],
        status: 'failed',
        author: 'runtime',
        createdAt: now,
      },
    }),
  );
  return run.id;
};
const askApproval = () => {
  const project = unwrap(commands.createProject(USER_ACTOR, { name: 'Cleanup' }));
  const task = unwrap(
    commands.createTask(USER_ACTOR, {
      projectId: project.id,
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
      { type: 'deleteTask', input: { taskId: task.id } },
      { requestId: 'del-1', reason: 'Superseded.' },
    ),
  );
};

/** The layout of a phone (false) or of a desktop (true), as the page's media queries see it. */
let wide = true;

beforeEach(async () => {
  wide = true;
  revision = 0;
  game.bus = null;
  game.focusEmployee.mockClear();
  game.trackMarkers.mockClear();
  localStorage.clear();
  localStorage.setItem('project-hq:office-intro-seen', 'true');
  useUiStore.getState().reset();
  usePreferences.setState({ seenFailedRuns: [] });
  resetWorkforceActivityCache();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width') ? wide : false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  // jsdom has no layout: the office is 800 × 600, its controls take no room.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const office = this.matches('[data-attention-overlay], [aria-label="Virtual office"]');
    return new DOMRect(0, 0, office ? WIDTH : 0, office ? HEIGHT : 0);
  });
  await freshWorkspace();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = async (path = '/office') => {
  renderApp(path);
  await waitFor(() => {
    expect(game.bus).not.toBeNull();
    expect(document.querySelector('[data-attention-overlay]')).not.toBeNull();
  });
};

describe('off-screen attention buttons on the office page (R7.4)', () => {
  it('a drag that ends on the same, moving button chooses nobody; a press and the keyboard do', async () => {
    failRun(EMP.sarah);
    await open();
    report({ [EMP.sarah]: right });
    const sarah = button(EMP.sarah);
    if (!sarah) throw new Error('no button');
    const press = (toX: number) => {
      fireEvent.pointerDown(sarah, { clientX: 273, clientY: 309 });
      fireEvent.click(sarah, { clientX: toX, clientY: 309, detail: 1 });
    };
    press(117);
    expect(useUiStore.getState().selectedEmployeeId).toBeNull();
    press(278);
    expect(useUiStore.getState().selectedEmployeeId).toBe(EMP.sarah);
    act(() => {
      useUiStore.getState().reset();
    });
    // Interrupted drag, then the keyboard (a click without a pointer, at 0, 0).
    fireEvent.pointerDown(sarah, { clientX: 273, clientY: 309 });
    fireEvent.click(sarah, { detail: 0 });
    expect(useUiStore.getState().selectedEmployeeId).toBe(EMP.sarah);
  });

  it('tells the new game whom to report when the old one became ready as it was restarted', async () => {
    failRun(EMP.sarah);
    await open();
    const old = game.bus;
    game.trackMarkers.mockClear();
    act(() => {
      (window as unknown as { __projectHqOfficeRemount(): void }).__projectHqOfficeRemount();
      // Before React has torn the old game down.
      old?.emit('scene.ready', { sceneKey: 'office' });
    });
    // Still starting: nothing may be shown for, or said to, a game that is gone.
    expect(document.querySelector('[data-attention-overlay]')).toBeNull();
    await waitFor(() => {
      expect(game.bus).not.toBe(old);
      expect(game.trackMarkers).toHaveBeenLastCalledWith([EMP.sarah]);
    });
    report({ [EMP.sarah]: right });
    expect(shown()).toEqual([EMP.sarah]);
  });

  it('asks the scene only for people who need the founder, and says who, why and where', async () => {
    askApproval();
    failRun(EMP.sarah);
    blockTask(EMP.ryan);
    await open();
    await waitFor(() => {
      expect(game.trackMarkers).toHaveBeenLastCalledWith([EMP.sarah, EMP.alex, EMP.ryan]);
    });
    report({ [EMP.sarah]: right, [EMP.alex]: left, [EMP.ryan]: right });
    const group = screen.getByRole('group', { name: 'People off screen who need you' });
    const names = within(group)
      .getAllByRole('button')
      .map((item) => item.getAttribute('aria-label'));
    expect(names).toEqual([
      'Sarah Chen, UI/UX Designer. Run failed. Show in the office',
      'Alex Morgan, Project Manager. Needs your approval. Show in the office',
      'Ryan Miller, Frontend Developer. Blocked. Show in the office',
    ]);
    expect(button(EMP.sarah)).toHaveTextContent('Sarah');
    // Failed and blocked differ by shape, not only by colour.
    const icon = (id: EmployeeId) => button(id)?.querySelector('svg')?.innerHTML;
    expect(new Set([icon(EMP.sarah), icon(EMP.alex), icon(EMP.ryan)]).size).toBe(3);
    // Nothing announces itself.
    expect(group.closest('[aria-live]') ?? group.querySelector('[aria-live]')).toBeNull();
  });

  it('shows nobody whose marker is fully visible, not reported, or not known any more', async () => {
    blockTask(EMP.ryan);
    blockTask(EMP.emma);
    await open();
    expect(shown()).toEqual([]);
    report({ [EMP.ryan]: inside });
    expect(shown()).toEqual([]);
    report({ [EMP.ryan]: { ...inside, left: -5, right: 25 } });
    expect(shown()).toEqual([EMP.ryan]);
    report({ ['emp_gone' as EmployeeId]: right });
    expect(shown()).toEqual([]);
  });

  it('follows the shared activity at once: failed, seen, blocked, unblocked', async () => {
    const runId = failRun(EMP.ryan);
    const taskId = blockTask(EMP.ryan);
    await open();
    report({ [EMP.ryan]: right });
    expect(button(EMP.ryan)).toHaveAttribute('data-attention-state', 'failed');
    act(() => {
      usePreferences.getState().markFailedRunSeen(runId);
    });
    expect(button(EMP.ryan)).toHaveAttribute('data-attention-state', 'blocked');
    act(() => {
      unwrap(commands.changeTaskStatus(USER_ACTOR, { taskId, status: 'todo' }));
    });
    expect(shown()).toEqual([]);
    expect(game.trackMarkers).toHaveBeenLastCalledWith([]);
  });

  it('choosing one does what People does: opens the card and moves the camera; records stay', async () => {
    failRun(EMP.sarah);
    await open();
    report({ [EMP.sarah]: right });
    const before = getWorkspace();
    const runs = getRuns();
    const target = button(EMP.sarah);
    if (!target) throw new Error('no button');
    fireEvent.click(target);
    await waitFor(() => {
      expect(game.focusEmployee).toHaveBeenCalledWith(EMP.sarah);
    });
    expect(game.focusEmployee).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('heading', { name: 'Sarah Chen' })).toBeInTheDocument();
    expect(getWorkspace()).toBe(before);
    expect(getRuns()).toBe(runs);
    expect(usePreferences.getState().seenFailedRuns).toEqual([]);
  });

  it('a focused button that goes away hands the keyboard to the office', async () => {
    blockTask(EMP.ryan);
    await open();
    report({ [EMP.ryan]: right });
    button(EMP.ryan)?.focus();
    expect(button(EMP.ryan)).toHaveFocus();
    report({ [EMP.ryan]: inside });
    expect(shown()).toEqual([]);
    expect(screen.getByRole('application', { name: 'Virtual office' })).toHaveFocus();
  });

  it('keeps the same element while the camera moves, and the keyboard on it', async () => {
    blockTask(EMP.ryan);
    await open();
    report({ [EMP.ryan]: right });
    const element = button(EMP.ryan);
    const place = element?.style.transform;
    element?.focus();
    report({ [EMP.ryan]: { left: 2000, top: -900, right: 2030, bottom: -872 } });
    expect(button(EMP.ryan)).toBe(element);
    expect(element).toHaveFocus();
    expect(element?.style.transform).not.toBe(place);
  });

  it('a phone: the open card hides the buttons and the scene stops reporting; closing brings them back', async () => {
    wide = false;
    blockTask(EMP.ryan);
    await open();
    report({ [EMP.ryan]: right });
    expect(shown()).toEqual([EMP.ryan]);
    const before = getWorkspace();
    act(() => {
      useUiStore.getState().requestEmployeeFocus(EMP.alex);
    });
    await waitFor(() => {
      expect(document.querySelector('[data-card-sheet]')).not.toBeNull();
    });
    expect(shown()).toEqual([]);
    expect(game.trackMarkers).toHaveBeenLastCalledWith([]);
    const close = document.querySelector<HTMLElement>(
      '[data-card-sheet] button[aria-label^="Close"]',
    );
    if (!close) throw new Error('no close button');
    fireEvent.click(close);
    await waitFor(() => {
      expect(document.querySelector('[data-card-sheet]')).toBeNull();
    });
    expect(game.trackMarkers).toHaveBeenLastCalledWith([EMP.ryan]);
    report({ [EMP.ryan]: left });
    expect(shown()).toEqual([EMP.ryan]);
    expect(getWorkspace()).toBe(before);
  });
});

describe('the overlay on its own (R7.4)', () => {
  const mount = () => {
    const feed = createMarkerFeed();
    const onTrack = vi.fn();
    const commits = vi.fn();
    const view = render(
      <MemoryRouter initialEntries={['/office']}>
        <Profiler id="overlay" onRender={commits}>
          <div aria-label="Virtual office">
            <OffscreenAttention
              feed={feed}
              onTrack={onTrack}
              onFocusLost={vi.fn()}
              suppressed={false}
              layoutKey="a"
            />
          </div>
        </Profiler>
      </MemoryRouter>,
    );
    return { feed, onTrack, commits, view };
  };

  // R7.7: a new position used to render once per report; now it moves the button itself.
  it('moves for a new position without rendering, and does nothing for a report that says the same', () => {
    blockTask(EMP.ryan);
    const { feed, commits } = mount();
    act(() => {
      feed.report(snapshot({ [EMP.ryan]: right }));
    });
    expect(shown()).toEqual([EMP.ryan]);
    const before = commits.mock.calls.length;
    act(() => {
      for (let i = 0; i < 100; i++) feed.report(snapshot({ [EMP.ryan]: right }));
    });
    expect(commits.mock.calls.length).toBe(before);
    const place = () => button(EMP.ryan)?.style.transform;
    const arrow = () =>
      button(EMP.ryan)?.querySelector<SVGElement>('[data-attention-arrow]')?.style.transform;
    const [placed, pointed] = [place(), arrow()];
    expect(placed).toMatch(/^translate\(/);
    act(() => {
      feed.report(snapshot({ [EMP.ryan]: left }));
    });
    expect(commits.mock.calls.length).toBe(before);
    expect(place()).not.toBe(placed);
    expect(arrow()).not.toBe(pointed);
  });

  it('a render for another reason keeps the latest position, also back where it started', () => {
    blockTask(EMP.ryan);
    const { feed } = mount();
    const at = (rect: typeof left) => {
      act(() => {
        feed.report(snapshot({ [EMP.ryan]: rect }));
      });
      return button(EMP.ryan)?.style.transform;
    };
    const first = at(right);
    const second = at(left);
    expect(second).not.toBe(first);
    act(() => {
      blockTask(EMP.sarah); // renders the overlay again
    });
    expect(button(EMP.ryan)?.style.transform).toBe(second);
    expect(at(right)).toBe(first);
  });

  it('renders once when someone comes into view, and once when they leave it', () => {
    blockTask(EMP.ryan);
    const { feed, commits } = mount();
    act(() => {
      feed.report(snapshot({ [EMP.ryan]: right }));
    });
    const before = commits.mock.calls.length;
    act(() => {
      feed.report(snapshot({ [EMP.ryan]: { left: 400, top: 300, right: 420, bottom: 320 } }));
    });
    expect(shown()).toEqual([]);
    expect(commits.mock.calls.length).toBe(before + 1);
    act(() => {
      feed.report(snapshot({ [EMP.ryan]: right }));
    });
    expect(shown()).toEqual([EMP.ryan]);
    expect(commits.mock.calls.length).toBe(before + 2);
  });

  it('shows nothing once the scene is gone, and lets go of it when unmounted', () => {
    blockTask(EMP.ryan);
    const { feed, onTrack, view } = mount();
    act(() => {
      feed.report(snapshot({ [EMP.ryan]: right }));
    });
    act(() => {
      feed.clear();
    });
    expect(shown()).toEqual([]);
    view.unmount();
    expect(onTrack).toHaveBeenLastCalledWith([]);
  });

  it('ignores a press for someone who has just left', () => {
    blockTask(EMP.ryan);
    const { feed } = mount();
    act(() => {
      feed.report(snapshot({ [EMP.ryan]: right }));
    });
    const target = button(EMP.ryan);
    if (!target) throw new Error('no button');
    const state = getWorkspace();
    const employees = { ...state.employees };
    const gone = employees[EMP.ryan];
    Reflect.deleteProperty(state.employees, EMP.ryan);
    const focus = useUiStore.getState().focusRequest;
    fireEvent.click(target);
    expect(useUiStore.getState().focusRequest).toBe(focus);
    if (gone) Object.assign(state.employees, { [EMP.ryan]: gone });
  });
});
