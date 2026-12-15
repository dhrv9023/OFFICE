// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameEventBus } from '@/bridge/gameEvents';
import type { OfficeViewModel } from '@/bridge/officeViewModel';
import { commands, gatewayFor } from '@/commands';
import type { ApprovalId } from '@/domain/ids';
import { defaultGrants } from '@/domain/rules/access';
import { SYSTEM_ACTOR, USER_ACTOR } from '@/domain/types';
import type { CreateGameOptions } from '@/game/createGame';
import { viewJustExpired } from '@/game/world/validity';
import { resetWorkforceActivityCache } from '@/features/common/workforceActivity';
import { systemClock } from '@/services/clock';
import { useUiStore } from '@/stores/uiStore';
import { getWorkspace } from '@/stores/workspace';
import { DEPT, EMP } from '@/test/factories';
import { unwrap } from '@/test/harness';
import { freshWorkspace, renderApp } from '@/test/render';

/*
 * R7.4, gate A: a request that reaches `expiresAt` stops waiting on every surface
 * at once, office included, without the runtime's sweep. Real workspace, gateway,
 * commands, shared activity hook, office page and bridge; only Phaser is replaced,
 * by a stand-in that applies the scene's own rule (viewJustExpired) when asked.
 */

const game = vi.hoisted<{ bus: GameEventBus | null; views: OfficeViewModel[] }>(() => ({
  bus: null,
  views: [],
}));
vi.mock('@/game/createGame', () => ({
  createGame: (options: CreateGameOptions) => {
    game.bus = options.bus;
    queueMicrotask(() => {
      options.bus.emit('scene.ready', { sceneKey: 'office' });
    });
    return {
      setViewModel: (view: OfficeViewModel) => game.views.push(view),
      trackMarkers: vi.fn(),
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

let reported: number | null = null;
/** One frame of the office loop at `now`: what OfficeScene.reportExpiry does. */
const frame = (now: number) => {
  const view = game.views.at(-1);
  if (!view) throw new Error('no view');
  if (!viewJustExpired(view.validUntil, reported, now)) return false;
  reported = view.validUntil;
  act(() => {
    game.bus?.emit('view.expired', { validUntil: view.validUntil ?? 0 });
  });
  return true;
};
const setNow = (ms: number) => {
  vi.spyOn(systemClock, 'now').mockReturnValue(new Date(ms).toISOString());
};

let approvalId: ApprovalId;
let expiresAt: number;

beforeEach(async () => {
  game.views.length = 0;
  reported = null;
  localStorage.clear();
  useUiStore.getState().reset();
  resetWorkforceActivityCache();
  await freshWorkspace();
  const project = unwrap(commands.createProject(USER_ACTOR, { name: 'Launch' }));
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
  const approval = getWorkspace().approvals.at(-1);
  if (!approval) throw new Error('no approval');
  approvalId = approval.id;
  expiresAt = Date.parse(approval.expiresAt);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const office = async () => {
  renderApp('/office');
  const inspector = await screen.findByRole('complementary', { name: 'Office inspector' });
  await waitFor(() => {
    expect(game.views.length).toBeGreaterThan(0);
  });
  return inspector;
};
const marker = () =>
  game.views.at(-1)?.employees.find((item) => item.id === EMP.alex)?.activity.indicator;
const listed = (inspector: HTMLElement) =>
  within(inspector).queryByText('Needs your approval') !== null;
const badge = () =>
  document.querySelector('[data-attention-count]')?.getAttribute('data-attention-count') ?? '0';
const record = () => getWorkspace().approvals.find((item) => item.id === approvalId);

describe('approval expiry on the office and every list (R7.4, gate A)', () => {
  it('one millisecond before: everything still waits for the founder', async () => {
    setNow(expiresAt - 1);
    const inspector = await office();
    expect(frame(expiresAt - 1)).toBe(false);
    expect(marker()).toBe('waiting_for_approval');
    expect(listed(inspector)).toBe(true);
    expect(badge()).toBe('1');
  });

  it.each([
    ['exactly at expiry', 0],
    ['one millisecond after', 1],
  ])(
    '%s: marker, list and badge change together, with no sweep and no other render',
    async (_, ms) => {
      setNow(expiresAt - 1);
      const inspector = await office();
      expect(marker()).toBe('waiting_for_approval');
      // Nothing happens but time passing and the office drawing its next frame.
      setNow(expiresAt + ms);
      expect(frame(expiresAt + ms)).toBe(true);
      expect(marker()).toBeNull();
      expect(listed(inspector)).toBe(false);
      expect(badge()).toBe('0');
      // Derived only: the record is as it was, still physically pending.
      expect(record()?.status).toBe('pending');
      // Reported once; the next frame has nothing to say.
      expect(frame(expiresAt + ms + 16)).toBe(false);
    },
  );

  it('agrees with the rule that refuses a late decision: applied just before, refused from the instant', async () => {
    setNow(expiresAt);
    await office();
    expect(marker()).toBeNull();
    const tasks = Object.keys(getWorkspace().tasks).length;
    // The late approval is not applied: the request ends as expired, the task stays.
    const late = unwrap(commands.approveRequest(USER_ACTOR, { approvalId }));
    expect(late.approval.status).toBe('expired');
    expect(Object.keys(getWorkspace().tasks)).toHaveLength(tasks);
  });

  it('one millisecond earlier the same decision is applied, and the office still shows the request', async () => {
    setNow(expiresAt - 1);
    await office();
    expect(marker()).toBe('waiting_for_approval');
    const tasks = Object.keys(getWorkspace().tasks).length;
    act(() => {
      expect(unwrap(commands.approveRequest(USER_ACTOR, { approvalId })).approval.status).toBe(
        'approved',
      );
    });
    expect(Object.keys(getWorkspace().tasks)).toHaveLength(tasks - 1);
    expect(marker()).toBeNull();
  });

  it('the sweep afterwards records it as expired and changes nothing that is shown', async () => {
    setNow(expiresAt - 1);
    const inspector = await office();
    const history = getWorkspace().approvals.length;
    const executions = getWorkspace().executions.length;
    setNow(expiresAt);
    frame(expiresAt);
    const shown = game.views.at(-1);
    act(() => {
      unwrap(commands.expireApprovals(SYSTEM_ACTOR));
    });
    expect(record()?.status).toBe('expired');
    expect(getWorkspace().approvals).toHaveLength(history);
    expect(getWorkspace().executions).toHaveLength(executions);
    expect(marker()).toBeNull();
    expect(listed(inspector)).toBe(false);
    expect(badge()).toBe('0');
    expect(game.views.at(-1)).toBe(shown); // the scene is not even sent a new view
  });

  it('People, opened at any moment, says what the office shows', async () => {
    setNow(expiresAt - 1);
    await office();
    const people = () => {
      fireEvent.click(screen.getByRole('button', { name: /^People/ }));
      const text = screen
        .getByRole('button', { name: /^Alex Morgan, / })
        .getAttribute('aria-label');
      fireEvent.click(screen.getByRole('button', { name: /^People/ }));
      return text;
    };
    expect(people()).toContain('Needs your approval');
    setNow(expiresAt);
    frame(expiresAt);
    expect(people()).toContain('Available');
    expect(marker()).toBeNull();
  });

  it('registers no timer for a waiting request', async () => {
    setNow(expiresAt - 1);
    await office();
    const interval = vi.spyOn(globalThis, 'setInterval');
    const timeout = vi.spyOn(globalThis, 'setTimeout');
    setNow(expiresAt);
    frame(expiresAt);
    expect(marker()).toBeNull();
    expect(interval).not.toHaveBeenCalled();
    // No timeout aimed at an expiry: anything scheduled is immediate (React, storage).
    expect(timeout.mock.calls.filter(([, delay]) => (delay ?? 0) > 1_000)).toEqual([]);
  });
});
