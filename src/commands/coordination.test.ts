import { describe, expect, it } from 'vitest';
import { buildOfficeViewModel } from '@/bridge/officeViewModel';
import type { ProjectId } from '@/domain/ids';
import { OFFICE_LAYOUT } from '@/domain/seed';
import { createExport, serializeExport } from '@/domain/snapshot/format';
import { restoreWorkspace } from '@/domain/snapshot/restore';
import { validateWorkspace } from '@/domain/rules/workspaceIntegrity';
import { USER_ACTOR, type Run } from '@/domain/types';
import { DEPT, EMP } from '@/test/factories';
import { createHarness, expectError, present, unwrap } from '@/test/harness';

/*
 * Phase 2.7 commands: departments, reassignment, meeting decisions and
 * follow-ups, notifications, integrity and import/export of coordinated work.
 */

function setup() {
  const h = createHarness();
  const projectId: ProjectId = unwrap(h.commands.createProject(USER_ACTOR, { name: 'Launch' })).id;
  unwrap(h.commands.updateProject(USER_ACTOR, { projectId, patch: { status: 'active' } }));
  return { h, projectId };
}

describe('departments (Phase 2.7)', () => {
  it('edits description, objective and lead through the command, keeping integrity', () => {
    const { h } = setup();
    const updated = unwrap(
      h.commands.updateDepartment(USER_ACTOR, {
        departmentId: DEPT.design,
        patch: { objective: 'Ship the new brand.', leadId: EMP.sarah, description: 'Design.' },
      }),
    );
    expect(updated).toMatchObject({ objective: 'Ship the new brand.', leadId: EMP.sarah });
    // The lead must be a member; names are required.
    expectError(
      h.commands.updateDepartment(USER_ACTOR, {
        departmentId: DEPT.design,
        patch: { leadId: EMP.ryan },
      }),
      'validation',
    );
    expectError(
      h.commands.updateDepartment(USER_ACTOR, { departmentId: DEPT.design, patch: { name: ' ' } }),
      'validation',
    );
    expect(h.state().departments[DEPT.design]?.leadId).toBe(EMP.sarah);
    // Same departments, no duplicates.
    expect(Object.keys(h.state().departments)).toHaveLength(5);
    expect(validateWorkspace(h.state(), OFFICE_LAYOUT)).toEqual([]);
  });
});

describe('reassignment (Phase 2.7)', () => {
  it('moves an unstarted assignment and its task together, never a started one', () => {
    const { h, projectId } = setup();
    const plan = unwrap(
      h.commands.createPlan(USER_ACTOR, {
        objective: 'Launch',
        projectId,
        assignments: [{ id: 'a1', title: 'Hero image', employeeId: EMP.sarah }],
      }),
    );
    const launched = unwrap(h.commands.launchPlan(USER_ACTOR, { planId: plan.id }));
    const taskId = present(launched.assignments[0]?.taskId);
    expectError(
      h.commands.reassignAssignment(USER_ACTOR, {
        planId: plan.id,
        assignmentId: 'a1',
        employeeId: EMP.ryan,
        notStarted: false,
      }),
      'conflict',
    );
    const moved = unwrap(
      h.commands.reassignAssignment(USER_ACTOR, {
        planId: plan.id,
        assignmentId: 'a1',
        employeeId: EMP.ryan,
        notStarted: true,
      }),
    );
    expect(moved.assignments[0]).toMatchObject({
      employeeId: EMP.ryan,
      departmentId: DEPT.frontend,
    });
    expect(h.state().tasks[taskId]?.assigneeId).toBe(EMP.ryan);
  });
});

describe('meetings (Phase 2.7)', () => {
  it('records founder decisions and links follow-up tasks to the meeting and project', () => {
    const { h, projectId } = setup();
    const meeting = unwrap(
      h.commands.scheduleMeeting(USER_ACTOR, {
        title: 'Sync',
        participantIds: [EMP.sarah],
        roomId: 'room_meeting',
        startsAt: '2026-12-01T10:00',
        durationMinutes: 30,
        projectId,
      }),
    );
    unwrap(h.commands.recordMeetingDecision(USER_ACTOR, { meetingId: meeting.id, text: 'Go.' }));
    expectError(
      h.commands.recordMeetingDecision(USER_ACTOR, { meetingId: meeting.id, text: '  ' }),
      'validation',
    );
    const task = unwrap(
      h.commands.addMeetingFollowUp(USER_ACTOR, {
        meetingId: meeting.id,
        task: {
          projectId,
          departmentId: DEPT.design,
          title: 'Brief the team',
          assigneeId: EMP.sarah,
        },
      }),
    );
    const after = present(h.state().meetings[meeting.id]);
    expect(after.decisions.map((item) => item.text)).toEqual(['Go.']);
    expect(after.followUpTaskIds).toEqual([task.id]);
    expect(task).toMatchObject({
      projectId,
      description: expect.stringContaining('Sync') as unknown,
    });
    unwrap(h.commands.cancelMeeting(USER_ACTOR, { meetingId: meeting.id }));
    expectError(
      h.commands.recordMeetingDecision(USER_ACTOR, { meetingId: meeting.id, text: 'Late.' }),
      'conflict',
    );
  });
});

describe('notifications (Phase 2.7)', () => {
  it('raises one notification per key, keeps a dismissed one so it is not raised again', () => {
    const { h } = setup();
    const raise = () =>
      unwrap(
        h.commands.notify(USER_ACTOR, {
          key: 'overdue:task_1:2026-01-01',
          type: 'warning',
          title: 'Task overdue',
          message: 'x',
          relatedEntityId: null,
        }),
      );
    const first = raise();
    expect(first.duplicate).toBe(false);
    expect(raise().duplicate).toBe(true);
    unwrap(h.commands.dismissNotification(USER_ACTOR, { notificationId: first.notification.id }));
    expect(raise()).toMatchObject({
      duplicate: true,
      notification: { dismissed: true, isRead: true },
    });
    expect(
      h.state().notifications.filter((item) => item.key === 'overdue:task_1:2026-01-01'),
    ).toHaveLength(1);
  });
});

describe('integrity and import/export (Phase 2.7)', () => {
  it('round-trips plans, decisions and keys through export and restore', () => {
    const { h, projectId } = setup();
    const plan = unwrap(
      h.commands.createPlan(USER_ACTOR, {
        objective: 'Launch',
        projectId,
        assignments: [
          { id: 'a1', title: 'One', employeeId: EMP.alex },
          { id: 'a2', title: 'Two', employeeId: EMP.sarah, dependsOn: ['a1'] },
        ],
      }),
    );
    unwrap(h.commands.launchPlan(USER_ACTOR, { planId: plan.id }));
    unwrap(
      h.commands.updateDepartment(USER_ACTOR, {
        departmentId: DEPT.qa,
        patch: { leadId: EMP.emma },
      }),
    );
    unwrap(
      h.commands.notify(USER_ACTOR, {
        key: 'k',
        type: 'info',
        title: 't',
        message: 'm',
        relatedEntityId: plan.id,
      }),
    );
    const restored = unwrap(
      restoreWorkspace(
        JSON.parse(serializeExport(createExport(h.state(), [], '2026-12-04T00:00:00.000Z'))),
        OFFICE_LAYOUT,
      ),
    );
    expect(restored.state.plans).toEqual(h.state().plans);
    expect(restored.state.departments).toEqual(h.state().departments);
    expect(restored.state.notifications).toEqual(h.state().notifications);
  });

  it('refuses a plan with a cycle or an unknown owner, and a lead from another department', () => {
    const { h, projectId } = setup();
    const plan = unwrap(
      h.commands.createPlan(USER_ACTOR, {
        objective: 'X',
        projectId,
        assignments: [
          { id: 'a1', title: 'One', employeeId: EMP.alex },
          { id: 'a2', title: 'Two', employeeId: EMP.sarah },
        ],
      }),
    );
    const state = h.state();
    const corrupt = {
      ...state,
      plans: [
        {
          ...plan,
          assignments: [
            { ...present(plan.assignments[0]), dependsOn: ['a2'] },
            {
              ...present(plan.assignments[1]),
              dependsOn: ['a1'],
              employeeId: 'emp_ghost' as never,
            },
          ],
        },
      ],
      departments: {
        ...state.departments,
        [DEPT.design]: { ...present(state.departments[DEPT.design]), leadId: EMP.ryan },
      },
    };
    const messages = validateWorkspace(corrupt, OFFICE_LAYOUT)
      .map((error) => error.message)
      .join(' ');
    expect(messages).toMatch(/circle/);
    expect(messages).toMatch(/emp_ghost/);
    expect(messages).toMatch(/not one of its members/);
  });
});

describe('the office shows blocked coordinated work (Phase 2.7)', () => {
  it('marks an employee blocked when a prerequisite of theirs failed', () => {
    const { h, projectId } = setup();
    const plan = unwrap(
      h.commands.createPlan(USER_ACTOR, {
        objective: 'X',
        projectId,
        assignments: [
          { id: 'a1', title: 'One', employeeId: EMP.alex },
          { id: 'a2', title: 'Two', employeeId: EMP.sarah, dependsOn: ['a1'] },
        ],
      }),
    );
    unwrap(h.commands.launchPlan(USER_ACTOR, { planId: plan.id }));
    const failedRun = {
      id: 'run_1',
      employeeId: EMP.alex,
      status: 'failed',
      startedAt: '2026-12-04T09:00:00.000Z',
      link: { kind: 'assignment', planId: plan.id, assignmentId: 'a1' },
      deliverable: null,
    } as unknown as Run;
    const view = buildOfficeViewModel(h.state(), OFFICE_LAYOUT, null, [failedRun]);
    // R7.2: the office reads the R7.1 activity rule. Alex's own failed run is now
    // shown as failed (it was shown as blocked before); Sarah's dependent work is blocked.
    const indicator = (id: string) =>
      view.employees.find((item) => item.id === id)?.activity.indicator;
    expect(indicator(EMP.alex)).toBe('failed'); // their own assignment failed and needs the founder
    expect(indicator(EMP.sarah)).toBe('blocked'); // waiting on a failed prerequisite
    expect(indicator(EMP.ryan)).toBeNull();
  });
});
