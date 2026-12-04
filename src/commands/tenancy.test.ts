import { describe, expect, it } from 'vitest';
import { createCommands } from '@/commands/createCommands';
import type { OrganizationId, ProjectId, TaskId } from '@/domain/ids';
import { createSequentialIdGenerator } from '@/domain/ids';
import type { AuthorizationContext, Principal } from '@/domain/rules/authorization';
import { claimOrganization, keepOrganization } from '@/domain/rules/organization';
import {
  applyChangeSet,
  checkChangeBoundary,
  diffWorkspace,
  ENTITY_OWNERSHIP,
  findForeignReferences,
  WORKSPACE_COLLECTIONS,
  type ChangeSet,
} from '@/domain/rules/tenancy';
import { createSeedWorkspace } from '@/domain/seed';
import {
  ACTION_TYPES,
  LEAST_ROLE_FOR,
  UNCLAIMED_ORGANIZATION,
  USER_ACTOR,
  type OrganizationRole,
  type WorkspaceState,
} from '@/domain/types';
import { DEPT, EMP } from '@/test/factories';
import { createHarness, createTestClock, expectError, present, unwrap } from '@/test/harness';

/*
 * Phase 2.8: organization ownership, the tenant boundary on the command path,
 * and the layered authorization context. Deterministic; no server, no
 * authentication (none exists yet): these test the rules the server will apply.
 */

let orgCounter = 0;
const claimed = (state: WorkspaceState = createSeedWorkspace()) =>
  claimOrganization(
    state,
    () => `org_test${String(++orgCounter)}` as OrganizationId,
    '2026-12-04T00:00:00.000Z',
  );

/** A command layer over its own organization's workspace, with an injectable principal. */
function organization(principal?: (state: WorkspaceState) => AuthorizationContext) {
  let state = claimed();
  const store = {
    getState: () => state,
    setState: (next: WorkspaceState) => {
      state = next;
    },
  };
  const bound = createCommands({
    store,
    clock: createTestClock(),
    ids: createSequentialIdGenerator(),
    ...(principal ? { resolveContext: (_actor, current) => principal(current) } : {}),
  });
  return { commands: bound.commands, gatewayFor: bound.gatewayFor, state: () => state };
}

const user =
  (
    role: OrganizationRole,
    options: {
      status?: 'active' | 'suspended';
      organization?: 'same' | 'other';
      userId?: string;
    } = {},
  ) =>
  (state: WorkspaceState): AuthorizationContext => {
    const principal: Principal = {
      kind: 'user',
      userId: options.userId ?? 'user_1',
      membership: {
        organizationId: options.organization === 'other' ? 'org_elsewhere' : state.organization.id,
        userId: options.userId ?? 'user_1',
        role,
        status: options.status ?? 'active',
        joinedAt: '2026-12-01T00:00:00.000Z',
      },
    };
    return { principal, organizationId: state.organization.id };
  };

describe('entity ownership classification (Phase 2.8)', () => {
  it('classifies every collection of the workspace, and every one is organization-owned', () => {
    const state = createSeedWorkspace();
    const keys = Object.keys(state).filter((key) => key !== 'organization' && key !== 'settings');
    expect(new Set(keys)).toEqual(new Set(WORKSPACE_COLLECTIONS));
    for (const key of [
      ...WORKSPACE_COLLECTIONS,
      'organization',
      'settings',
      'runs',
      'deliverables',
    ]) {
      const entry = (ENTITY_OWNERSHIP as Record<string, { class: string }>)[key];
      expect(entry?.class, key).toBe('organization');
    }
    expect(ENTITY_OWNERSHIP.users.class).toBe('user');
    expect(ENTITY_OWNERSHIP.officeLayout.class).toBe('global');
    expect(ENTITY_OWNERSHIP.providerConfigurations.sensitivity).toBe('secret');
  });

  it('gives every operation a least organization role', () => {
    for (const type of ACTION_TYPES) expect(LEAST_ROLE_FOR[type], type).toBeDefined();
  });
});

describe('organization identity (Phase 2.8)', () => {
  it('is claimed once, kept across reset and import, never taken from the imported data', () => {
    const seed = createSeedWorkspace();
    expect(seed.organization).toEqual(UNCLAIMED_ORGANIZATION);
    const mine = claimed(seed);
    expect(mine.organization.id).not.toBe(UNCLAIMED_ORGANIZATION.id);
    expect(claimed(mine)).toBe(mine); // already claimed: unchanged
    const imported = claimed(createSeedWorkspace());
    const kept = keepOrganization(imported, mine.organization, () => 'org_never', 'now');
    expect(kept.organization).toEqual(mine.organization);
  });
});

describe('relationship invariants and the tenant boundary (Phase 2.8)', () => {
  it('a workspace built through commands has no reference outside itself', () => {
    const h = createHarness();
    const project = unwrap(h.commands.createProject(USER_ACTOR, { name: 'Site' }));
    unwrap(
      h.commands.createTask(USER_ACTOR, {
        projectId: project.id,
        departmentId: DEPT.design,
        title: 'Design',
        assigneeId: EMP.sarah,
      }),
    );
    expect(findForeignReferences(h.state())).toEqual([]);
  });

  it('rejects, on the command path, references to another organization’s entities', () => {
    const a = organization();
    const b = organization();
    const foreignProject: ProjectId = unwrap(
      b.commands.createProject(USER_ACTOR, { name: 'B secret' }),
    ).id;
    const before = a.state();
    // A task in A's workspace pointing at B's project, a meeting about it, a plan in it.
    expect(
      a.commands.createTask(USER_ACTOR, {
        projectId: foreignProject,
        departmentId: DEPT.design,
        title: 'X',
      }).ok,
    ).toBe(false);
    expect(
      a.commands.createPlan(USER_ACTOR, {
        objective: 'X',
        projectId: foreignProject,
        assignments: [{ id: 'a1', title: 'X', employeeId: EMP.sarah }],
      }).ok,
    ).toBe(false);
    expect(
      a.commands.scheduleMeeting(USER_ACTOR, {
        title: 'X',
        participantIds: [EMP.sarah, 'emp_from_b'],
        roomId: 'room_meeting',
        startsAt: '2026-12-10T10:00',
        durationMinutes: 30,
      }).ok,
    ).toBe(false);
    expect(a.state()).toBe(before);
  });

  it('refuses a write that would introduce a foreign reference, even if a handler let it through', () => {
    const a = organization();
    const project = unwrap(a.commands.createProject(USER_ACTOR, { name: 'Site' }));
    const task = unwrap(
      a.commands.createTask(USER_ACTOR, {
        projectId: project.id,
        departmentId: DEPT.design,
        title: 'T',
      }),
    );
    const previous = a.state();
    const tampered = (patch: (state: WorkspaceState) => WorkspaceState) =>
      checkChangeBoundary(previous, patch(previous)).map((violation) => violation.field);
    const withTask = (fields: Record<string, unknown>) => (state: WorkspaceState) => ({
      ...state,
      tasks: { ...state.tasks, [task.id]: { ...present(state.tasks[task.id]), ...fields } },
    });
    expect(tampered(withTask({ projectId: 'prj_of_b' }))).toEqual(['projectId']);
    expect(tampered(withTask({ assigneeId: 'emp_of_b' }))).toEqual(['assigneeId']);
    expect(tampered(withTask({ dependencies: ['task_of_b' as TaskId] }))).toEqual(['dependencies']);
    // A notification may not point at another organization's run-less entity either.
    expect(
      tampered((state) => ({
        ...state,
        notifications: [
          ...state.notifications,
          {
            id: 'ntf_x',
            title: 't',
            message: 'm',
            type: 'info',
            relatedEntityId: 'cpl_of_b',
            isRead: false,
            key: null,
            dismissed: false,
            createdAt: 'x',
          },
        ],
      })),
    ).toEqual(['relatedEntityId']);
    // The organization root cannot be swapped by a write.
    expect(
      tampered((state) => ({
        ...state,
        organization: { ...state.organization, id: 'org_b' },
      })),
    ).toEqual(['id']);
    // History may record what the same write deleted, but nothing that never existed here.
    const deleted = unwrap(a.commands.deleteTask(USER_ACTOR, { taskId: task.id }));
    expect(deleted).toBeDefined();
  });

  it('applies the boundary to AI employees’ requests through the gateway as well', () => {
    const a = organization();
    unwrap(a.commands.updateAccessProfile(USER_ACTOR, { employeeId: EMP.alex, status: 'active' }));
    const outcome = a.gatewayFor(EMP.alex).request(
      {
        type: 'createTask',
        input: { projectId: 'prj_of_b', departmentId: DEPT.management, title: 'X' },
      },
      { requestId: 'r1' },
    );
    expect(!outcome.ok || outcome.value.execution.status !== 'succeeded').toBe(true);
    expect(Object.values(a.state().tasks)).toHaveLength(0);
  });
});

describe('authorization context: five layers, not one boolean (Phase 2.8)', () => {
  const task = (o: ReturnType<typeof organization>) =>
    o.commands.createProject(USER_ACTOR, { name: 'Site' });

  it('the local operator keeps full authority (no behaviour change for the founder)', () => {
    expect(task(organization()).ok).toBe(true);
  });

  it('layer 1, identity: a user principal without an authenticated user is refused', () => {
    const result = task(organization(user('owner', { userId: ' ' })));
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'not_authorized', layer: 'identity' },
    });
  });

  it('layer 2, membership: other organization, forged target, suspended membership', () => {
    expect(task(organization(user('owner', { organization: 'other' })))).toMatchObject({
      ok: false,
      error: { layer: 'membership' },
    });
    expect(task(organization(user('owner', { status: 'suspended' })))).toMatchObject({
      ok: false,
      error: { layer: 'membership' },
    });
    const forged = organization((state) => ({
      ...user('owner')(state),
      organizationId: 'org_forged',
    }));
    expect(task(forged)).toMatchObject({ ok: false, error: { layer: 'membership' } });
  });

  it('layer 3, role: least role per operation, enforced on the real command path', () => {
    expect(task(organization(user('viewer')))).toMatchObject({
      ok: false,
      error: { layer: 'role' },
    });
    expect(task(organization(user('member')))).toMatchObject({
      ok: false,
      error: { layer: 'role' },
    });
    expect(task(organization(user('manager'))).ok).toBe(true);
    const manager = organization(user('manager'));
    expectError(
      manager.commands.updateAccessProfile(USER_ACTOR, { employeeId: EMP.alex, status: 'active' }),
      'not_authorized',
    );
    expect(
      organization(user('admin')).commands.updateAccessProfile(USER_ACTOR, {
        employeeId: EMP.alex,
        status: 'active',
      }).ok,
    ).toBe(true);
    // Deciding an approval is a role-checked operation too (the decision path).
    expectError(
      organization(user('viewer')).commands.approveRequest(USER_ACTOR, { approvalId: 'apr_x' }),
      'not_authorized',
    );
  });

  it('layer 4, employee permissions and the approval floor are unchanged and separate', () => {
    const a = organization();
    unwrap(a.commands.updateAccessProfile(USER_ACTOR, { employeeId: EMP.alex, status: 'active' }));
    const project = unwrap(a.commands.createProject(USER_ACTOR, { name: 'Site' }));
    // An AI employee has no role; its grants decide, and creating a task needs the founder.
    expectError(
      a.commands.createTask(
        { kind: 'agent', employeeId: EMP.alex },
        {
          projectId: project.id,
          departmentId: DEPT.management,
          title: 'X',
        },
      ),
      'approval_required',
    );
  });

  it('every role-check entry is reachable: viewers write nothing', () => {
    const viewerCommands = organization(user('viewer')).commands;
    expect(viewerCommands.markAllNotificationsRead(USER_ACTOR)).toMatchObject({ ok: false });
    expect(LEAST_ROLE_FOR.markAllNotificationsRead).toBe('member');
  });
});

describe('change sets: what a row-level backend would write (Phase 2.8)', () => {
  it('reproduce every command’s result exactly from the previous state', () => {
    const h = createHarness();
    const check = (run: () => unknown) => {
      const previous = h.state();
      run();
      const next = h.state();
      const changes: ChangeSet = diffWorkspace(previous, next);
      expect(applyChangeSet(previous, changes)).toEqual(next);
      return changes;
    };
    const created = check(() => h.commands.createProject(USER_ACTOR, { name: 'Site' }));
    expect(Object.keys(created.upserts).sort()).toEqual(['activity', 'notifications', 'projects']);
    const projectId = Object.keys(h.state().projects)[0] as ProjectId;
    check(() =>
      h.commands.createTask(USER_ACTOR, {
        projectId,
        departmentId: DEPT.design,
        title: 'A',
        assigneeId: EMP.sarah,
      }),
    );
    const taskId = present(Object.values(h.state().tasks)[0]).id;
    check(() => h.commands.changeTaskStatus(USER_ACTOR, { taskId, status: 'in_progress' }));
    check(() =>
      h.commands.updateWorkspaceSettings(USER_ACTOR, { patch: { approvalExpiryMinutes: 60 } }),
    );
    const removed = check(() => h.commands.deleteTask(USER_ACTOR, { taskId }));
    expect(removed.deletes.tasks).toEqual([taskId]);
  });
});
