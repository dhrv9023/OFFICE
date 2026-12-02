import { beforeEach, describe, expect, it } from 'vitest';
import type { TaskId } from '@/domain/ids';
import { SYSTEM_ACTOR, USER_ACTOR } from '@/domain/types';
import { DEPT, EMP } from '@/test/factories';
import {
  createHarness,
  createManualClock,
  expectError,
  unwrap,
  type Harness,
} from '@/test/harness';

/*
 * Approval expiry and workspace settings (Phase 2.1). An approval nobody decided
 * in time can never be applied: not by the founder approving late, not by a
 * reload, not by a retry.
 */

let h: Harness;
let taskId: TaskId;
const clock = createManualClock();
const agent = { kind: 'agent', employeeId: EMP.alex } as const;

beforeEach(() => {
  h = createHarness(undefined, { clock });
  const project = unwrap(h.commands.createProject(USER_ACTOR, { name: 'Website' }));
  taskId = unwrap(
    h.commands.createTask(USER_ACTOR, {
      projectId: project.id,
      departmentId: DEPT.design,
      title: 'Old moodboard',
      assigneeId: EMP.sarah,
    }),
  ).id;
  unwrap(
    h.commands.updateAccessProfile(USER_ACTOR, {
      employeeId: EMP.alex,
      status: 'active',
      grants: [{ permission: 'task.delete', scope: 'any', requiresApproval: false }],
    }),
  );
});

const requestDelete = (requestId = 'del-1') =>
  unwrap(
    h
      .gatewayFor(EMP.alex)
      .request({ type: 'deleteTask', input: { taskId } }, { requestId, reason: 'Superseded.' }),
  );

describe('approval expiry', () => {
  it('stamps every request with the configured expiry', () => {
    unwrap(
      h.commands.updateWorkspaceSettings(USER_ACTOR, { patch: { approvalExpiryMinutes: 60 } }),
    );
    const { approval } = requestDelete();
    expect(Date.parse(approval?.expiresAt ?? '') - Date.parse(approval?.createdAt ?? '')).toBe(
      60 * 60_000,
    );
  });

  it('marks overdue requests expired, with an explicit outcome, and applies nothing', () => {
    const { approval, execution } = requestDelete();
    expectError(h.commands.expireApprovals(SYSTEM_ACTOR), 'conflict'); // nothing due yet
    clock.advance(25 * 60 * 60_000);
    const swept = unwrap(h.commands.expireApprovals(SYSTEM_ACTOR));
    expect(swept.expired).toEqual([approval?.id]);
    expect(h.state().approvals[0]).toMatchObject({ status: 'expired', decidedBy: 'system' });
    expect(h.state().executions.find((item) => item.id === execution.id)).toMatchObject({
      status: 'expired',
      error: { code: 'approval_expired' },
    });
    expect(h.state().activity.at(-1)).toMatchObject({
      eventType: 'approval.expired',
      actorId: 'system',
    });
    expect(h.state().tasks[taskId]).toBeDefined();
    expectError(
      h.commands.approveRequest(USER_ACTOR, { approvalId: approval?.id ?? 'apr_x' }),
      'conflict',
    );
    h.expectConsistent();
  });

  it('refuses to apply a request approved after it expired, even before any sweep', () => {
    const { approval } = requestDelete();
    clock.advance(25 * 60 * 60_000);
    const outcome = unwrap(
      h.commands.approveRequest(USER_ACTOR, { approvalId: approval?.id ?? 'apr_x' }),
    );
    expect(outcome.approval.status).toBe('expired');
    expect(h.state().tasks[taskId]).toBeDefined();
  });

  it('lets only the founder or the system sweep, never an employee', () => {
    expectError(h.commands.expireApprovals(agent), 'permission_denied');
  });
});

describe('workspace settings', () => {
  it('are founder-only and validated', () => {
    expectError(
      h.commands.updateWorkspaceSettings(agent, { patch: { approvalExpiryMinutes: 60 } }),
      'permission_denied',
    );
    expectError(
      h.commands.updateWorkspaceSettings(USER_ACTOR, { patch: { approvalExpiryMinutes: 5 } }),
      'validation',
    );
    expectError(
      h.commands.updateWorkspaceSettings(USER_ACTOR, { patch: { surprise: true } as never }),
      'validation',
    );
    unwrap(
      h.commands.updateWorkspaceSettings(USER_ACTOR, { patch: { approvalExpiryMinutes: 120 } }),
    );
    expect(h.state().settings.approvalExpiryMinutes).toBe(120);
    expect(h.state().activity.at(-1)?.eventType).toBe('settings.changed');
  });

  it('can never be granted to an employee', () => {
    expectError(
      h.commands.updateAccessProfile(USER_ACTOR, {
        employeeId: EMP.alex,
        grants: [{ permission: 'settings.manage', scope: 'any', requiresApproval: false }],
      }),
      'validation',
    );
  });
});
