import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { createCommands } from '@/commands/createCommands';
import { createSequentialIdGenerator } from '@/domain/ids';
import { claimOrganization } from '@/domain/rules/organization';
import { createSeedWorkspace } from '@/domain/seed';
import { USER_ACTOR, type WorkspaceState } from '@/domain/types';
import { DEPT, EMP } from '@/test/factories';
import { createTestClock, present, unwrap } from '@/test/harness';
import { insertWorkspace } from './workspaceRows';

/*
 * A fully populated organization for the G2 isolation matrix: every application
 * table holds at least one row of it. Workspace rows come from REAL command handlers
 * (no deletions, so every collection keeps rows); platform rows are minimal valid rows.
 * Inserted as the migration role inside the caller's rolled-back transaction.
 */

export function populatedWorkspace(suffix: string): WorkspaceState {
  const claimed = claimOrganization(
    createSeedWorkspace(),
    () => `org_g2_${suffix}_${String(Date.now())}`,
    '2026-12-05T00:00:00.000Z',
  );
  let state: WorkspaceState = {
    ...claimed,
    organization: { ...claimed.organization, slug: `g2-${suffix}-${String(Date.now())}` },
  };
  const bound = createCommands({
    store: {
      getState: () => state,
      setState: (next: WorkspaceState) => {
        state = next;
      },
    },
    clock: createTestClock(),
    ids: createSequentialIdGenerator(),
  });
  const c = bound.commands;
  const project = unwrap(c.createProject(USER_ACTOR, { name: `Project ${suffix}` })).id;
  const first = unwrap(
    c.createTask(USER_ACTOR, {
      projectId: project,
      departmentId: DEPT.design,
      title: 'Design',
      assigneeId: EMP.sarah,
    }),
  ).id;
  unwrap(
    c.createTask(USER_ACTOR, {
      projectId: project,
      departmentId: DEPT.frontend,
      title: 'Build',
      dependencies: [first],
    }),
  );
  unwrap(
    c.scheduleMeeting(USER_ACTOR, {
      title: 'Kickoff',
      participantIds: [EMP.alex, EMP.sarah],
      roomId: 'room_meeting',
      startsAt: '2026-02-02T10:00',
      durationMinutes: 30,
      projectId: project,
    }),
  );
  unwrap(c.sendMessage(USER_ACTOR, { to: EMP.alex, body: 'Hello' }));
  unwrap(
    c.createPlan(USER_ACTOR, {
      objective: 'Ship',
      projectId: project,
      assignments: [{ id: 'a1', title: 'API', employeeId: EMP.daniel }],
    }),
  );
  unwrap(c.updateAccessProfile(USER_ACTOR, { employeeId: EMP.alex, status: 'active' }));
  unwrap(
    bound.gatewayFor(EMP.alex).request(
      {
        type: 'createTask',
        input: { projectId: project, departmentId: DEPT.management, title: 'Agent task' },
      } as never,
      { requestId: `g2-${suffix}` },
    ),
  );
  present(state.approvals[0], 'an approval');
  return state;
}

const hash32 = () => randomBytes(32);

/** Inserts the workspace plus one row in every platform table. */
export async function insertPopulatedOrganization(
  client: pg.Client,
  state: WorkspaceState,
  ownerId: string,
) {
  await insertWorkspace(client, state, { ownerId });
  const org = state.organization.id;
  const q = (sql: string, params: unknown[]) => client.query(sql, params);
  await q(
    `insert into app.runs (organization_id, id, employee_id, version, status, body)
     values ($1, 'run_g2', $2, 1, 'completed', $3::jsonb)`,
    [org, EMP.alex, JSON.stringify({ id: 'run_g2', employeeId: EMP.alex, status: 'completed' })],
  );
  await q(
    `insert into app.usage_records (organization_id, idempotency_key, run_id, employee_id, body)
     values ($1, 'use_g2', 'run_g2', $2, $3::jsonb)`,
    [
      org,
      EMP.alex,
      JSON.stringify({
        idempotencyKey: 'use_g2',
        organizationId: org,
        runId: 'run_g2',
        employeeId: EMP.alex,
      }),
    ],
  );
  await q(
    `insert into app.event_outbox (organization_id, idempotency_key, envelope) values ($1, 'evt_g2', $2::jsonb)`,
    [org, JSON.stringify({ idempotencyKey: 'evt_g2', organizationId: org })],
  );
  await q(
    `insert into app.command_log (organization_id, actor_kind, actor_id, idempotency_key, command_type, canonical_hash, result, revision)
     values ($1, 'user', $2, 'cmd_g2', 'createProject', $3, '{}'::jsonb, 1)`,
    [org, ownerId, hash32()],
  );
  await q(
    `insert into app.credentials_meta (organization_id, credential_ref, provider_kind, last4)
     values ($1, 'cred_g2', 'gemini', 'abcd')`,
    [org],
  );
  await q(
    `insert into app.provider_configurations (organization_id, id, mode, credential_ref, body)
     values ($1, 'pcfg_g2', 'byok', 'cred_g2', $2::jsonb)`,
    [org, JSON.stringify({ id: 'pcfg_g2', mode: 'byok', credentialRef: 'cred_g2' })],
  );
  await q(
    `insert into app.invitations (organization_id, id, email, role, token_hash, status, expires_at)
     values ($1, 'inv_g2', 'invitee@example.test', 'member', $2, 'pending', now() + interval '1 day')`,
    [org, hash32()],
  );
}

export async function addMember(
  client: pg.Client,
  organizationId: string,
  userId: string,
  role: string,
  status: string,
) {
  await client.query(
    `insert into app.memberships (organization_id, user_id, role, status, joined_at)
     values ($1, $2, $3, $4, now())`,
    [organizationId, userId, role, status],
  );
}
