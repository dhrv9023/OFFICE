// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appRoutes } from '@/app/routes';
import { commands, gatewayFor, runRecorder } from '@/commands';
import type { ApprovalId, RunId } from '@/domain/ids';
import { defaultGrants } from '@/domain/rules/access';
import { deriveWorkload } from '@/domain/rules/coordination';
import { approvalStatusAt, awaitsDecision, waitsOnExpired } from '@/domain/rules/runs';
import { SYSTEM_ACTOR, USER_ACTOR, type Run } from '@/domain/types';
import { resetWorkforceActivityCache } from '@/features/common/workforceActivity';
import { systemClock } from '@/services/clock';
import { useUiStore } from '@/stores/uiStore';
import { getRuns } from '@/stores/runs';
import { getWorkspace } from '@/stores/workspace';
import { DEPT, EMP } from '@/test/factories';
import { present, unwrap } from '@/test/harness';
import { freshWorkspace } from '@/test/render';
import { signalApprovalExpiry } from './expirySignal';
import { readApprovalNow, useApprovalExpiryTimer } from './approvalNow';

/*
 * R7.7: a request past its expiry stops being "waiting for you" on every screen, by one
 * rule, before any record says so; and it cannot be decided any more. Real pages, stores
 * and commands; only the office's canvas is replaced and the clock is set.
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

const setNow = (ms: number) => {
  vi.spyOn(systemClock, 'now').mockReturnValue(new Date(ms).toISOString());
};
let approvalId: ApprovalId;
let runId: RunId;
let planId: string;
let expiresAt: number;

/** Alex's run of a plan's assignment waits for one request of theirs. */
beforeEach(async () => {
  localStorage.clear();
  useUiStore.getState().reset();
  resetWorkforceActivityCache();
  await freshWorkspace();
  const project = unwrap(commands.createProject(USER_ACTOR, { name: 'Launch' }));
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
  const old = unwrap(
    commands.createTask(USER_ACTOR, {
      projectId: project.id,
      departmentId: DEPT.management,
      title: 'Old checklist',
      assigneeId: EMP.alex,
    }),
  );
  const draft = unwrap(
    commands.createPlan(USER_ACTOR, {
      objective: 'Clean up',
      projectId: project.id,
      assignments: [{ id: 'a1', title: 'Remove the old list', employeeId: EMP.alex }],
    }),
  );
  const plan = unwrap(commands.launchPlan(USER_ACTOR, { planId: draft.id }));
  planId = plan.id;
  const now = new Date().toISOString();
  const run: Run = {
    id: runRecorder.newId(),
    employeeId: EMP.alex,
    origin: 'instruction',
    instruction: 'Remove the old list.',
    messageId: null,
    retryOf: null,
    continuesRunId: null,
    link: { kind: 'assignment', planId: plan.id, assignmentId: 'a1' },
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
  unwrap(runRecorder.record(run));
  unwrap(runRecorder.record({ ...run, status: 'running' }));
  const { execution } = unwrap(
    gatewayFor(EMP.alex).request(
      { type: 'deleteTask', input: { taskId: old.id } },
      { requestId: `${run.id}:1`, reason: 'Superseded.' },
    ),
  );
  unwrap(
    runRecorder.record({
      ...run,
      status: 'waiting_for_approval',
      pendingExecutionIds: [execution.id],
      steps: [
        {
          at: now,
          kind: 'action',
          name: 'deleteTask',
          input: execution.summary,
          outcome: '',
          status: 'awaiting_approval',
          executionId: execution.id,
        },
      ],
    }),
  );
  const approval = present(getWorkspace().approvals.at(-1));
  approvalId = approval.id;
  runId = run.id;
  expiresAt = Date.parse(approval.expiresAt);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const record = () => present(getWorkspace().approvals.find((item) => item.id === approvalId));
const run = () => present(getRuns().find((item) => item.id === runId));
const show = (path: string) => {
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
};
/** What the page says, without the choices inside its filters. */
const text = () => {
  const main = document.querySelector('main')?.cloneNode(true) as HTMLElement | undefined;
  for (const option of main?.querySelectorAll('option') ?? []) option.remove();
  return main?.textContent ?? '';
};

describe('the one rule', () => {
  it.each([
    ['one millisecond before', -1, 'pending', true],
    ['exactly at expiry', 0, 'expired', false],
    ['one millisecond after', 1, 'expired', false],
  ] as const)('%s', (_name, offset, status, waits) => {
    const now = new Date(expiresAt + offset).toISOString();
    expect(approvalStatusAt(record(), now)).toBe(status);
    expect(awaitsDecision(record(), now)).toBe(waits);
    expect(waitsOnExpired(run(), getWorkspace().approvals, now)).toBe(!waits);
    // The command that decides agrees: it refuses exactly when the rule says expired.
    setNow(expiresAt + offset);
    const result = unwrap(commands.approveRequest(USER_ACTOR, { approvalId }));
    expect(result.approval.status).toBe(waits ? 'approved' : 'expired');
  });

  it('a decided request stays what it is, however late it is', () => {
    const late = new Date(expiresAt + 1).toISOString();
    for (const status of ['approved', 'rejected', 'cancelled', 'stale'] as const) {
      expect(approvalStatusAt({ ...record(), status }, late)).toBe(status);
    }
  });

  it('workload does not count it, and does not say the run waits for a decision', () => {
    const at = (offset: number) =>
      deriveWorkload(
        EMP.alex,
        getWorkspace(),
        getRuns(),
        '2026-01-01',
        new Date(expiresAt + offset).toISOString(),
      );
    expect(at(-1)).toMatchObject({ pendingApprovals: 1, state: 'waiting' });
    expect(at(0)).toMatchObject({ pendingApprovals: 0, state: 'busy' });
    expect(at(0).reasons.join()).toMatch(/expired; the run is about to end/);
  });
});

/** What each screen says while the request waits, and what it must not say afterwards. */
const SCREENS: readonly (readonly [string, () => string, RegExp, RegExp | null])[] = [
  ['Approvals', () => '/approvals', /Requests · 1 waiting/, /Requests · 0 waiting/],
  ['Workforce', () => '/workforce', /Decisions waiting1|is waiting for your decision/, null],
  ['Department', () => `/workforce/departments/${DEPT.management}`, /waiting for your/i, null],
  [
    'Employee profile',
    () => `/employees/${EMP.alex}`,
    /One proposal of theirs is waiting for your decision/,
    null,
  ],
  [
    'Run page',
    () => `/runs/${runId}`,
    /1 proposed change waiting for your decision/,
    /Request expired/,
  ],
  ['Runs list', () => '/runs', /Waiting for your approval/, /Request expired/],
  ['Plan', () => `/workforce/plans/${planId}`, /Waiting for your approval/, /Request expired/],
  ['Dashboard', () => '/dashboard', /Needs your approval|waiting for your|approval/i, null],
];
const ASKS =
  /waiting for your (decision|approval)|Waiting for you(?! ·|0)|Needs your approval|[1-9]\d* waiting/i;

describe('every screen, at the moment of expiry', () => {
  it.each(SCREENS)('%s', async (_name, path, before, after) => {
    setNow(expiresAt - 1);
    show(path());
    await vi.waitFor(() => {
      expect(text()).toMatch(before);
    });
    const recorded = JSON.stringify(getWorkspace().approvals);
    setNow(expiresAt);
    act(() => {
      signalApprovalExpiry();
    });
    expect(text()).not.toMatch(ASKS);
    if (after) expect(text()).toMatch(after);
    // Shown, not written: the sweep records it, as before.
    expect(JSON.stringify(getWorkspace().approvals)).toBe(recorded);
  });

  it('a redraw for any other reason says so too, without a signal', async () => {
    setNow(expiresAt - 1);
    show('/workforce');
    await vi.waitFor(() => {
      expect(text()).toMatch(ASKS);
    });
    setNow(expiresAt + 5_000);
    act(() => {
      unwrap(commands.createProject(USER_ACTOR, { name: 'Something else' }));
    });
    expect(text()).not.toMatch(ASKS);
  });

  it('opened after the expiry but before the sweep, it is listed as expired, with no buttons', async () => {
    setNow(expiresAt + 1);
    show('/approvals');
    await screen.findByText('Nothing to decide');
    expect(screen.getAllByText('Expired').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Approve…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject…' })).toBeNull();
    unwrap(commands.expireApprovals(SYSTEM_ACTOR));
    expect(record().status).toBe('expired');
  });

  it('a modal’s notice stops saying that a request waits', async () => {
    setNow(expiresAt - 1);
    const task = present(Object.values(getWorkspace().tasks)[0]);
    show(`/tasks?task=${task.id}`);
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('A request is waiting for your decision.')).toBeTruthy();
    setNow(expiresAt);
    act(() => {
      signalApprovalExpiry();
    });
    expect(within(drawer).queryByText('A request is waiting for your decision.')).toBeNull();
  });
});

describe('deciding late', () => {
  const openDialog = async () => {
    setNow(expiresAt - 1);
    show('/approvals');
    fireEvent.click(await screen.findByRole('button', { name: 'Approve…' }));
    return screen.findByRole('alertdialog');
  };

  it('a dialog left open past the expiry can no longer decide, and says why', async () => {
    const dialog = await openDialog();
    expect(within(dialog).getByRole('button', { name: 'Approve and apply' })).toBeEnabled();
    setNow(expiresAt);
    act(() => {
      signalApprovalExpiry();
    });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('This request has expired');
    expect(within(dialog).getByRole('button', { name: 'Approve and apply' })).toBeDisabled();
    expect(Object.values(getWorkspace().tasks).some((t) => t.title === 'Old checklist')).toBe(true);
  });

  it('a dialog open while another tab decides says so and cannot decide again', async () => {
    const dialog = await openDialog();
    act(() => {
      unwrap(commands.rejectRequest(USER_ACTOR, { approvalId, note: 'No.' }));
    });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('already decided: rejected');
    expect(within(dialog).getByRole('button', { name: 'Approve and apply' })).toBeDisabled();
  });

  it('two decisions on one request: the second is refused', () => {
    unwrap(commands.approveRequest(USER_ACTOR, { approvalId }));
    expect(commands.rejectRequest(USER_ACTOR, { approvalId })).toMatchObject({ ok: false });
    expect(record().status).toBe('approved');
  });
});

describe('the time and the timer', () => {
  const Timer = () => {
    useApprovalExpiryTimer();
    return null;
  };

  it('gives the same time until a request expires, so memos hold', () => {
    const { approvals } = getWorkspace();
    const at = (offset: number) => new Date(expiresAt + offset).toISOString();
    const first = readApprovalNow(approvals, at(-60_000));
    expect(readApprovalNow(approvals, at(-1))).toBe(first);
    expect(readApprovalNow(approvals, at(0))).toBe(at(0));
    expect(readApprovalNow(approvals, at(90_000))).toBe(at(0)); // nothing else can expire
    expect(readApprovalNow([...approvals], at(5))).toBe(at(5)); // other records: read again
  });

  it('is one timer, set to the next expiry, gone when nothing waits', () => {
    vi.useFakeTimers({ now: expiresAt - 3_000 });
    const { unmount } = render(<Timer />);
    expect(vi.getTimerCount()).toBe(1);
    act(() => {
      vi.advanceTimersByTime(2_999);
    });
    expect(vi.getTimerCount()).toBe(1);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(vi.getTimerCount()).toBe(0); // fired, and nothing else waits
    unmount();
  });

  it('is set again for a later request, and never overflows on a distant one', () => {
    vi.useFakeTimers({ now: expiresAt - 60 * 24 * 60 * 60_000 });
    const { unmount } = render(<Timer />);
    act(() => {
      vi.advanceTimersByTime(2 ** 31 - 1);
    });
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the step that asked', () => {
  it('asks while the request is open, and reads as history once it was answered', async () => {
    const steps = () => screen.getByRole('list', { name: 'Steps' }).textContent;
    setNow(expiresAt - 1);
    show(`/runs/${runId}`);
    await screen.findByRole('list', { name: 'Steps' });
    expect(steps()).toContain('Waiting for you');
    const ended = run();
    act(() => {
      unwrap(commands.rejectRequest(USER_ACTOR, { approvalId, note: 'No.' }));
      unwrap(
        runRecorder.record({
          ...ended,
          status: 'cancelled',
          pendingExecutionIds: [],
          endedAt: new Date().toISOString(),
        }),
      );
    });
    expect(steps()).toContain('Asked you');
    expect(steps()).not.toContain('Waiting for you');
  });
});
