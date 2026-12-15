import { describe, expect, it } from 'vitest';
import { deriveWorkforceActivity } from '@/domain/rules/employeeActivity';
import { createSeedWorkspace, OFFICE_LAYOUT } from '@/domain/seed';
import { USER_ACTOR, type ApprovalRequest, type Execution, type Run } from '@/domain/types';
import { DEPT, EMP } from '@/test/factories';
import { createHarness, unwrap } from '@/test/harness';
import { buildInteractables } from '@/game/world/interaction';
import { createEventBus } from './eventBus';
import { targetKey, type GameEvents } from './gameEvents';
import {
  buildOfficeViewModel,
  meetingSeats,
  officeViewOf,
  sameOfficeViewModel,
  type OfficeViewModel,
} from './officeViewModel';

describe('office view model', () => {
  it('places every employee at their desk seat with their department colour and activity', () => {
    const view = buildOfficeViewModel(createSeedWorkspace(), OFFICE_LAYOUT, EMP.sarah);
    expect(view.selectedEmployeeId).toBe(EMP.sarah);
    expect(view.employees).toHaveLength(5);
    expect(view.employees.find((employee) => employee.id === EMP.sarah)).toMatchObject({
      name: 'Sarah Chen',
      color: '#e879f9',
      activity: { indicator: null, executing: false },
      seat: { col: 9, row: 3 },
      facing: 'north',
    });
  });

  it('reflects work status changes, and compares cheaply', () => {
    const h = createHarness();
    const before = buildOfficeViewModel(h.state(), OFFICE_LAYOUT, null);
    const project = unwrap(h.commands.createProject(USER_ACTOR, { name: 'Web' }));
    // A change the office does not show keeps the view model equal.
    expect(sameOfficeViewModel(before, buildOfficeViewModel(h.state(), OFFICE_LAYOUT, null))).toBe(
      true,
    );

    const task = unwrap(
      h.commands.createTask(USER_ACTOR, {
        projectId: project.id,
        departmentId: DEPT.design,
        title: 'Design',
        assigneeId: EMP.sarah,
      }),
    );
    unwrap(h.commands.changeTaskStatus(USER_ACTOR, { taskId: task.id, status: 'in_progress' }));
    const after = buildOfficeViewModel(h.state(), OFFICE_LAYOUT, null);
    // R7.2: a task in progress with no AI run is assigned work, not "working".
    expect(after.employees.find((employee) => employee.id === EMP.sarah)?.activity).toEqual({
      indicator: 'assigned',
      executing: false,
    });
    expect(sameOfficeViewModel(before, after)).toBe(false);
    expect(
      sameOfficeViewModel(after, buildOfficeViewModel(h.state(), OFFICE_LAYOUT, EMP.ryan)),
    ).toBe(false);
  });
});

describe('renaming reaches the office (Phase 1.6)', () => {
  it('sends the new name to the scene, keeping the same ID, seat and appearance key', () => {
    const h = createHarness();
    const before = buildOfficeViewModel(h.state(), OFFICE_LAYOUT, EMP.sarah);
    unwrap(h.commands.renameEmployee(USER_ACTOR, { employeeId: EMP.sarah, name: 'Sarah Lee' }));
    const after = buildOfficeViewModel(h.state(), OFFICE_LAYOUT, EMP.sarah);

    // A rename is a visible change, so the scene receives a new view model.
    expect(sameOfficeViewModel(before, after)).toBe(false);
    const was = before.employees.find((employee) => employee.id === EMP.sarah);
    const now = after.employees.find((employee) => employee.id === EMP.sarah);
    expect(now).toEqual({ ...was, name: 'Sarah Lee' });
    expect(now?.avatarId).toBe('avatar_sarah_chen');
  });

  it('labels the interaction prompt with the new name', () => {
    const h = createHarness();
    unwrap(h.commands.renameEmployee(USER_ACTOR, { employeeId: EMP.sarah, name: 'Sarah Lee' }));
    const view = buildOfficeViewModel(h.state(), OFFICE_LAYOUT, null);
    const prompt = buildInteractables(OFFICE_LAYOUT, view).find(
      (item) => item.target.kind === 'employee' && item.target.employeeId === EMP.sarah,
    );
    expect(prompt?.label).toBe('Sarah Lee');
  });
});

describe('presence in the office (Phase 1.7)', () => {
  it('seats people in the meeting room only while their meeting is running', () => {
    const h = createHarness();
    const meeting = unwrap(
      h.commands.scheduleMeeting(USER_ACTOR, {
        title: 'Kick-off',
        participantIds: [EMP.sarah, EMP.ryan],
        roomId: 'room_meeting',
        startsAt: '2026-12-01T10:00',
        durationMinutes: 30,
      }),
    );
    const sarah = () =>
      buildOfficeViewModel(h.state(), OFFICE_LAYOUT, null).employees.find(
        (employee) => employee.id === EMP.sarah,
      );
    // Scheduled is not "in the meeting": nothing moves on a timer.
    expect(sarah()).toMatchObject({ presence: 'at_desk', seat: { col: 9, row: 3 } });

    unwrap(h.commands.startMeeting(USER_ACTOR, { meetingId: meeting.id }));
    const chairs = OFFICE_LAYOUT.furniture
      .filter((item) => item.roomId === 'room_meeting' && item.kind === 'chair')
      .sort((a, b) => a.id.localeCompare(b.id));
    expect(sarah()).toMatchObject({
      presence: 'in_meeting',
      seat: chairs[0]?.tile,
      facing: chairs[0]?.facing,
    });
    const ryan = buildOfficeViewModel(h.state(), OFFICE_LAYOUT, null).employees.find(
      (employee) => employee.id === EMP.ryan,
    );
    expect(ryan?.seat).toEqual(chairs[1]?.tile);

    unwrap(h.commands.completeMeeting(USER_ACTOR, { meetingId: meeting.id }));
    expect(sarah()).toMatchObject({ presence: 'at_desk', seat: { col: 9, row: 3 } });
  });

  it('keeps people beyond the chairs at their desks, still marked as in the meeting', () => {
    const h = createHarness();
    const everyone = [EMP.alex, EMP.sarah, EMP.ryan, EMP.daniel, EMP.emma];
    const meeting = unwrap(
      h.commands.scheduleMeeting(USER_ACTOR, {
        title: 'All hands',
        participantIds: everyone,
        roomId: 'room_meeting',
        startsAt: '2026-12-01T10:00',
        durationMinutes: 30,
      }),
    );
    unwrap(h.commands.startMeeting(USER_ACTOR, { meetingId: meeting.id }));
    const seats = meetingSeats(Object.values(h.state().meetings), OFFICE_LAYOUT);
    expect(seats.size).toBe(5);
    const view = buildOfficeViewModel(h.state(), OFFICE_LAYOUT, null);
    expect(view.employees.every((employee) => employee.presence === 'in_meeting')).toBe(true);
  });
});

describe('game event contract', () => {
  it('carries typed interaction events from the game to listeners', () => {
    const bus = createEventBus<GameEvents>();
    const received: string[] = [];
    bus.on('interaction.activate', ({ target, label, source }) => {
      received.push(`${targetKey(target)} ${label} ${source}`);
    });
    bus.on('player.moved', ({ tile, roomId }) => {
      received.push(`${tile.col},${tile.row} ${roomId ?? 'outside'}`);
    });
    bus.emit('player.moved', { tile: { col: 9, row: 4 }, roomId: 'room_design' });
    bus.emit('interaction.activate', {
      target: { kind: 'employee', employeeId: EMP.sarah },
      label: 'Sarah Chen',
      source: 'keyboard',
    });
    expect(received).toEqual(['9,4 room_design', 'employee:emp_sarah_chen Sarah Chen keyboard']);
  });

  it('gives every kind of target a stable, distinct key', () => {
    expect([
      targetKey({ kind: 'employee', employeeId: EMP.sarah }),
      targetKey({ kind: 'desk', deskId: 'desk_design_1', employeeId: null }),
      targetKey({ kind: 'room_entrance', roomId: 'room_meeting', doorId: 'door_meeting' }),
      targetKey({
        kind: 'object',
        objectId: 'mgmt_board',
        objectKind: 'project_board',
        roomId: 'room_management',
      }),
    ]).toEqual([
      'employee:emp_sarah_chen',
      'desk:desk_design_1',
      'door:door_meeting',
      'object:mgmt_board',
    ]);
  });
});

describe('AI work reaches the office (Phase 2.6, on the R7.1 rule since R7.2)', () => {
  it('shows a running run and suspended access from application state only; a waiting run with no request is assigned work', () => {
    const h = createHarness();
    unwrap(
      h.commands.updateAccessProfile(USER_ACTOR, { employeeId: EMP.daniel, status: 'suspended' }),
    );
    const runs = [
      { id: 'run_a', employeeId: EMP.alex, status: 'running' as const },
      { id: 'run_s', employeeId: EMP.sarah, status: 'waiting_for_approval' as const },
      { id: 'run_r', employeeId: EMP.ryan, status: 'completed' as const },
    ] as unknown as Run[];
    const view = buildOfficeViewModel(h.state(), OFFICE_LAYOUT, null, runs);
    const activity = (id: string) => view.employees.find((item) => item.id === id)?.activity;
    expect(activity(EMP.alex)).toEqual({ indicator: 'running', executing: true });
    // R7.2 (decision C): a waiting run with no pending request is not an approval;
    // its run still exists, paused, so it is shown as assigned work, never as idle.
    expect(activity(EMP.sarah)).toEqual({ indicator: 'assigned', executing: false });
    // A finished run is not shown as busy.
    expect(activity(EMP.ryan)).toEqual({ indicator: null, executing: false });
    expect(activity(EMP.daniel)).toEqual({ indicator: 'suspended', executing: false });
    // A change of activity is a change the scene must receive.
    const idle = buildOfficeViewModel(h.state(), OFFICE_LAYOUT, null, []);
    expect(sameOfficeViewModel(idle, view)).toBe(false);
    expect(
      sameOfficeViewModel(view, buildOfficeViewModel(h.state(), OFFICE_LAYOUT, null, runs)),
    ).toBe(true);
  });
});

/*
 * R7.2: authoritative records → R7.1 rule → office view model. Real commands for
 * workspace records; runs, approvals and executions are minimal records (the
 * runtime writes runs; the gateway writes approvals and executions).
 */
describe('the office shows the R7.1 activity (R7.2)', () => {
  const NOW = '2026-12-10T12:00:00.000Z';
  const LATER = '2026-12-10T13:00:00.000Z';
  interface Extra {
    approvals?: ApprovalRequest[];
    executions?: Execution[];
  }
  const setup = () => {
    const h = createHarness();
    const project = unwrap(h.commands.createProject(USER_ACTOR, { name: 'Web' }));
    const task = (assigneeId: string, status?: 'in_progress' | 'in_review' | 'blocked') => {
      const created = unwrap(
        h.commands.createTask(USER_ACTOR, {
          projectId: project.id,
          departmentId: DEPT.design,
          title: `Task for ${assigneeId}`,
          assigneeId: assigneeId as never,
          allowCrossDepartment: true,
        }),
      );
      if (status === 'blocked') {
        unwrap(
          h.commands.changeTaskStatus(USER_ACTOR, {
            taskId: created.id,
            status: 'blocked',
            reason: 'Waiting for the logo',
          }),
        );
      } else if (status) {
        unwrap(
          h.commands.changeTaskStatus(USER_ACTOR, { taskId: created.id, status: 'in_progress' }),
        );
        if (status === 'in_review') {
          unwrap(
            h.commands.changeTaskStatus(USER_ACTOR, { taskId: created.id, status: 'in_review' }),
          );
        }
      }
      return created;
    };
    const meeting = (participantIds: string[]) => {
      const created = unwrap(
        h.commands.scheduleMeeting(USER_ACTOR, {
          title: 'Sync',
          participantIds: participantIds as never,
          roomId: 'room_meeting',
          startsAt: '2026-12-10T10:00',
          durationMinutes: 30,
        }),
      );
      unwrap(h.commands.startMeeting(USER_ACTOR, { meetingId: created.id }));
    };
    const view = (runs: Run[] = [], extra: Extra = {}, seen: string[] = []): OfficeViewModel =>
      buildOfficeViewModel(
        {
          ...h.state(),
          approvals: [...h.state().approvals, ...(extra.approvals ?? [])],
          executions: [...h.state().executions, ...(extra.executions ?? [])],
        },
        OFFICE_LAYOUT,
        null,
        runs,
        { seenFailedRuns: new Set(seen), now: NOW },
      );
    const of = (model: OfficeViewModel, id: string) =>
      model.employees.find((item) => item.id === id)?.activity;
    return { h, project, task, meeting, view, of };
  };
  const run = (id: string, employeeId: string, status: Run['status'], extra = {}) =>
    ({ id, employeeId, status, continuesRunId: null, link: null, ...extra }) as unknown as Run;
  const pendingApproval = (runId: string | null, requesterId: string = EMP.alex): Extra => ({
    executions: [
      { id: 'exe_1', requestId: `${runId ?? 'manual'}:createTask` } as unknown as Execution,
    ],
    approvals: [
      {
        id: 'apr_1',
        status: 'pending',
        executionId: 'exe_1',
        requesterId,
        expiresAt: LATER,
      } as unknown as ApprovalRequest,
    ],
  });

  it('1. available: no marker, no typing', () => {
    const { view, of } = setup();
    expect(of(view(), EMP.alex)).toEqual({ indicator: null, executing: false });
  });

  it('2. assigned but not started (todo): queued work, no marker and no typing (R7.1: primary available)', () => {
    const { task, view, of } = setup();
    task(EMP.alex);
    expect(of(view(), EMP.alex)).toEqual({ indicator: null, executing: false });
  });

  it('3. in-progress task without a run: assigned, not executing', () => {
    const { task, view, of } = setup();
    task(EMP.alex, 'in_progress');
    expect(of(view(), EMP.alex)).toEqual({ indicator: 'assigned', executing: false });
  });

  it('4. in-review task without a run: assigned, not executing', () => {
    const { task, view, of } = setup();
    task(EMP.alex, 'in_review');
    expect(of(view(), EMP.alex)).toEqual({ indicator: 'assigned', executing: false });
  });

  it('5. an active AI run: running and executing', () => {
    const { view, of } = setup();
    expect(of(view([run('run_1', EMP.alex, 'running')]), EMP.alex)).toEqual({
      indicator: 'running',
      executing: true,
    });
  });

  it('6. a preparing run: running and executing', () => {
    const { view, of } = setup();
    expect(of(view([run('run_1', EMP.alex, 'preparing')]), EMP.alex)).toEqual({
      indicator: 'running',
      executing: true,
    });
  });

  it('7. waiting for approval from a run: hourglass, not executing', () => {
    const { view, of } = setup();
    const model = view([run('run_1', EMP.alex, 'waiting_for_approval')], pendingApproval('run_1'));
    expect(of(model, EMP.alex)).toEqual({ indicator: 'waiting_for_approval', executing: false });
  });

  it('8. an approval record with no run: hourglass, not executing', () => {
    const { view, of } = setup();
    expect(of(view([], pendingApproval(null)), EMP.alex)).toEqual({
      indicator: 'waiting_for_approval',
      executing: false,
    });
  });

  it('9. a failed run, unseen: failed marker', () => {
    const { view, of } = setup();
    expect(of(view([run('run_1', EMP.alex, 'failed')]), EMP.alex)).toEqual({
      indicator: 'failed',
      executing: false,
    });
  });

  it('10. the same failure seen in this browser: no failed marker (still unresolved in the records)', () => {
    const { view, of } = setup();
    expect(of(view([run('run_1', EMP.alex, 'failed')], {}, ['run_1']), EMP.alex)).toEqual({
      indicator: null,
      executing: false,
    });
  });

  it('11. a resolved failure (continued by a later run that completed): no marker', () => {
    const { view, of } = setup();
    const runs = [
      run('run_1', EMP.alex, 'failed'),
      run('run_2', EMP.alex, 'completed', { continuesRunId: 'run_1' }),
    ];
    expect(of(view(runs), EMP.alex)).toEqual({ indicator: null, executing: false });
  });

  it('12. a blocked task: blocked marker', () => {
    const { task, view, of } = setup();
    task(EMP.alex, 'blocked');
    expect(of(view(), EMP.alex)?.indicator).toBe('blocked');
  });

  it('13–14. a failed prerequisite blocks the dependent; waiting on one does not', () => {
    const { h, project, view, of } = setup();
    const plan = unwrap(
      h.commands.createPlan(USER_ACTOR, {
        objective: 'Launch',
        projectId: project.id,
        assignments: [
          { id: 'a1', title: 'One', employeeId: EMP.alex },
          { id: 'a2', title: 'Two', employeeId: EMP.sarah, dependsOn: ['a1'] },
        ],
      }),
    );
    unwrap(h.commands.launchPlan(USER_ACTOR, { planId: plan.id }));
    // 14. Waiting on the first assignment: not blocked, no marker.
    expect(of(view(), EMP.sarah)).toEqual({ indicator: null, executing: false });
    // 13. The first assignment's run failed: the dependent is blocked, its owner failed.
    const failed = run('run_1', EMP.alex, 'failed', {
      link: { kind: 'assignment', planId: plan.id, assignmentId: 'a1' },
    });
    expect(of(view([failed]), EMP.sarah)?.indicator).toBe('blocked');
    expect(of(view([failed]), EMP.alex)?.indicator).toBe('failed');
  });

  it('15. suspended access: pause marker', () => {
    const { h, view, of } = setup();
    unwrap(
      h.commands.updateAccessProfile(USER_ACTOR, { employeeId: EMP.alex, status: 'suspended' }),
    );
    expect(of(view(), EMP.alex)).toEqual({ indicator: 'suspended', executing: false });
  });

  it('16. suspended with a run still genuinely running: running and executing (suspension stops nothing by itself)', () => {
    const { h, view, of } = setup();
    unwrap(
      h.commands.updateAccessProfile(USER_ACTOR, { employeeId: EMP.alex, status: 'suspended' }),
    );
    expect(of(view([run('run_1', EMP.alex, 'running')]), EMP.alex)).toEqual({
      indicator: 'running',
      executing: true,
    });
  });

  it('17. in a meeting: meeting marker', () => {
    const { meeting, view, of } = setup();
    meeting([EMP.alex]);
    expect(of(view(), EMP.alex)).toEqual({ indicator: 'in_meeting', executing: false });
  });

  it('18. a meeting does not hide a pending approval', () => {
    const { meeting, view, of } = setup();
    meeting([EMP.alex]);
    expect(of(view([], pendingApproval(null)), EMP.alex)?.indicator).toBe('waiting_for_approval');
  });

  it('19. a meeting does not hide a failure', () => {
    const { meeting, view, of } = setup();
    meeting([EMP.alex]);
    expect(of(view([run('run_1', EMP.alex, 'failed')]), EMP.alex)?.indicator).toBe('failed');
  });

  it('20. running with a blocked task: blocked marker, and execution still reported as real', () => {
    const { task, view, of } = setup();
    task(EMP.alex, 'blocked');
    expect(of(view([run('run_1', EMP.alex, 'running')]), EMP.alex)).toEqual({
      indicator: 'blocked',
      executing: true,
    });
  });

  it('a run of another employee never marks this one', () => {
    const { view, of } = setup();
    const model = view([run('run_1', EMP.sarah, 'running')]);
    expect(of(model, EMP.alex)).toEqual({ indicator: null, executing: false });
    expect(of(model, EMP.sarah)).toEqual({ indicator: 'running', executing: true });
  });

  it.each(['completed', 'cancelled', 'timed_out', 'failed'] as const)(
    'a %s run is never execution',
    (status) => {
      const { view, of } = setup();
      expect(of(view([run('run_1', EMP.alex, status)]), EMP.alex)?.executing).toBe(false);
    },
  );

  it('every meaningful change reaches the scene; an unrelated one does not', () => {
    const { h, view } = setup();
    const changed = (a: OfficeViewModel, b: OfficeViewModel) => !sameOfficeViewModel(a, b);
    const available = view();
    const running = view([run('run_1', EMP.alex, 'running')]);
    const waiting = view(
      [run('run_1', EMP.alex, 'waiting_for_approval')],
      pendingApproval('run_1'),
    );
    const failed = view([run('run_1', EMP.alex, 'failed')]);
    const seen = view([run('run_1', EMP.alex, 'failed')], {}, ['run_1']);
    const resolved = view([
      run('run_1', EMP.alex, 'failed'),
      run('run_2', EMP.alex, 'completed', { continuesRunId: 'run_1' }),
    ]);
    expect(changed(available, running)).toBe(true); // available → running
    expect(changed(running, waiting)).toBe(true); // running → waiting for approval
    expect(changed(running, failed)).toBe(true); // running → failed
    expect(changed(failed, seen)).toBe(true); // failed → seen
    expect(changed(failed, resolved)).toBe(true); // failed → resolved
    // Unrelated: a new project, a new completed run of nobody's concern.
    unwrap(h.commands.createProject(USER_ACTOR, { name: 'Unrelated' }));
    expect(changed(available, view())).toBe(false);
    expect(changed(available, view([run('run_9', EMP.ryan, 'completed')]))).toBe(false);
  });
});

describe('the view carries when it goes out of date (R7.4)', () => {
  it('is the same view from a shared activity as from deriving it here', () => {
    const state = createSeedWorkspace();
    const activity = deriveWorkforceActivity({
      state,
      runs: [],
      seenFailedRuns: new Set(),
      now: '2026-12-10T12:00:00.000Z',
    });
    expect(officeViewOf(state, OFFICE_LAYOUT, null, activity)).toEqual(
      buildOfficeViewModel(state, OFFICE_LAYOUT, null),
    );
  });

  it('a new expiry moment reaches the scene; the same one does not', () => {
    const state = createSeedWorkspace();
    const view = (validUntil: string | null) =>
      officeViewOf(state, OFFICE_LAYOUT, null, new Map(), validUntil);
    const at = '2026-12-10T12:00:00.000Z';
    expect(view(at).validUntil).toBe(Date.parse(at));
    expect(view(null).validUntil).toBeNull();
    expect(sameOfficeViewModel(view(at), view(at))).toBe(true);
    expect(sameOfficeViewModel(view(at), view(null))).toBe(false);
  });
});
