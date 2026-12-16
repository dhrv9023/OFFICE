// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { commands, gatewayFor } from '@/commands';
import type { DepartmentId, EmployeeId } from '@/domain/ids';
import { defaultGrants } from '@/domain/rules/access';
import { USER_ACTOR, type Run } from '@/domain/types';
import { getWorkspace } from '@/stores/workspace';
import { DEPT, EMP } from '@/test/factories';
import { unwrap } from '@/test/harness';
import { freshWorkspace } from '@/test/render';
import { deriveWorkforceActivity } from '@/domain/rules/employeeActivity';
import { employeeNow, employeeReadiness, type ProviderServiceState } from './employeeState';

/*
 * R5: the card's "now" line and the profile's readiness block, from the real seed
 * workspace changed through real commands. Runs are minimal records (only what the
 * rules read), because starting a real run needs a model.
 */

const TODAY = '2026-12-07';
/** R7.3: the card line reads the shared R7.1 activity; this builds it from the same records. */
const NOW_ISO = '2026-12-07T12:00:00.000Z';
const nowOf = (employeeId: EmployeeId, runs: Run[] = [], seen: string[] = []) => {
  const state = getWorkspace();
  const activity = deriveWorkforceActivity({
    state,
    runs,
    seenFailedRuns: new Set(seen),
    now: NOW_ISO,
  }).get(employeeId);
  return employeeNow(activity, state, runs);
};
const SERVICE_OK: ProviderServiceState = { reachable: true, message: null, keyMissing: false };
const registered = (id: string) => id === 'gemini';

const run = (status: Run['status'], extra: Partial<Run> = {}) =>
  ({
    id: 'run_1',
    employeeId: EMP.alex,
    status,
    instruction: 'Plan the launch.',
    continuesRunId: null,
    steps: [],
    transcript: [],
    pendingExecutionIds: [],
    plan: null,
    link: null,
    error: null,
    startedAt: '2026-12-07T09:00:00.000Z',
    updatedAt: '2026-12-07T09:00:00.000Z',
    endedAt: null,
    ...extra,
  }) as unknown as Run;

const project = () => unwrap(commands.createProject(USER_ACTOR, { name: 'Website' }));
const task = (
  title: string,
  assigneeId: EmployeeId = EMP.sarah,
  departmentId: DepartmentId = DEPT.design,
) =>
  unwrap(
    commands.createTask(USER_ACTOR, {
      projectId: project().id,
      departmentId,
      title,
      assigneeId,
    }),
  );
const setUpAlex = () => {
  unwrap(commands.updateAccessProfile(USER_ACTOR, { employeeId: EMP.alex, status: 'active' }));
  unwrap(
    commands.updateAgentConfig(USER_ACTOR, {
      employeeId: EMP.alex,
      patch: { provider: 'gemini', model: 'gemini-test' },
    }),
  );
};
const readiness = (
  employeeId: (typeof EMP)[keyof typeof EMP],
  runs: Run[] = [],
  service = SERVICE_OK,
) => employeeReadiness(employeeId, getWorkspace(), runs, TODAY, registered, service);

beforeEach(async () => {
  await freshWorkspace();
});

describe('what an employee is doing now (R5)', () => {
  it('says "No open work" for someone with nothing assigned', () => {
    expect(nowOf(EMP.sarah, [])).toMatchObject({
      kind: 'idle',
      label: 'No open work',
      working: false,
    });
  });

  it('never calls a task marked in progress "working": there is no AI run', () => {
    const created = task('Design homepage');
    unwrap(commands.changeTaskStatus(USER_ACTOR, { taskId: created.id, status: 'in_progress' }));
    const now = nowOf(EMP.sarah, []);
    expect(now).toMatchObject({ kind: 'assigned', label: 'Task in progress', working: false });
    expect(now.detail).toBe('Design homepage · no AI run right now');
  });

  it('says "Working now" only while a real run is in progress', () => {
    expect(nowOf(EMP.alex, [run('running')])).toMatchObject({
      kind: 'running',
      label: 'Working now',
      working: true,
      runId: 'run_1',
    });
    for (const ended of ['completed', 'failed', 'cancelled', 'timed_out'] as const) {
      expect(nowOf(EMP.alex, [run(ended)]).working).toBe(false);
    }
    // Someone else's run says nothing about this person.
    expect(nowOf(EMP.sarah, [run('running')]).working).toBe(false);
  });

  it('a run waiting with no pending request is paused, not working and not an approval (R7.3)', () => {
    // R7.3: the approval record decides "waiting for you" (R7.1 decision C); a waiting
    // run without one is shown as assigned work (a paused run), as in the office.
    expect(nowOf(EMP.alex, [run('waiting_for_approval')])).toMatchObject({
      kind: 'assigned',
      label: 'Run paused',
      working: false,
      runId: 'run_1',
    });
  });

  it('a pending approval record makes them wait for you, with the request in words (R7.3)', () => {
    const created = task('Old moodboard', EMP.alex, DEPT.management);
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
    const now = nowOf(EMP.alex);
    expect(now).toMatchObject({
      kind: 'waiting_for_approval',
      label: 'Waiting for your approval',
      working: false,
    });
    expect(now.detail).toContain('Old moodboard');
  });

  it('an unseen failed run is shown as failed, distinct from blocked; seen, it is no longer the headline (R7.3)', () => {
    const failed = run('failed', { error: { code: 'provider_unavailable', message: 'down' } });
    expect(nowOf(EMP.alex, [failed])).toMatchObject({
      kind: 'failed',
      label: 'Run failed',
      tone: 'danger',
      runId: 'run_1',
    });
    const seen = nowOf(EMP.alex, [failed], ['run_1']);
    expect(seen.kind).toBe('idle');
    expect(seen.also).toEqual(['an unresolved failed run (seen)']);
  });

  it('suspended access is said plainly; a run still executing keeps them working (R7.3)', () => {
    unwrap(commands.updateAccessProfile(USER_ACTOR, { employeeId: EMP.alex, status: 'suspended' }));
    expect(nowOf(EMP.alex)).toMatchObject({
      kind: 'suspended',
      label: 'Suspended',
      working: false,
    });
    const running = nowOf(EMP.alex, [run('running')]);
    expect(running).toMatchObject({ kind: 'running', working: true });
    expect(running.also).toContain('AI access suspended');
  });

  it('lists what else applies, without repeating the headline (R7.3)', () => {
    const created = task('Brand colours');
    unwrap(
      commands.changeTaskStatus(USER_ACTOR, {
        taskId: created.id,
        status: 'blocked',
        reason: 'Logos',
      }),
    );
    const now = nowOf(EMP.sarah, [run('running', { employeeId: EMP.sarah })]);
    // Blocked outranks running (approved precedence); the run is real and still said.
    expect(now).toMatchObject({ kind: 'blocked', working: true });
    expect(now.also).toEqual(['an AI run in progress']);
  });

  it('shows a blocked task with its reason', () => {
    const created = task('Brand colours');
    unwrap(
      commands.changeTaskStatus(USER_ACTOR, {
        taskId: created.id,
        status: 'blocked',
        reason: 'Waiting for logos',
      }),
    );
    expect(nowOf(EMP.sarah, [])).toMatchObject({
      kind: 'blocked',
      detail: 'Brand colours · Waiting for logos',
    });
  });
});

describe('readiness (R5)', () => {
  it('an employee with AI access disabled and no provider cannot receive AI work, with an action for each', () => {
    const result = readiness(EMP.ryan);
    expect(result.verdict).toBe('not_ready');
    expect(result.headline).toBe('Cannot receive AI work yet');
    expect(result.items.map((item) => [item.level, item.text, item.action?.kind])).toEqual([
      ['blocker', 'AI access is disabled.', 'access'],
      ['blocker', 'No AI provider and model are configured.', 'config'],
    ]);
  });

  it('is ready once access is active and a registered provider and model are set', () => {
    setUpAlex();
    expect(readiness(EMP.alex)).toMatchObject({
      verdict: 'ready',
      headline: 'Ready to receive work',
      items: [],
    });
  });

  it('reports a suspended profile, an unknown provider, an unreachable service and a missing key', () => {
    setUpAlex();
    unwrap(commands.updateAccessProfile(USER_ACTOR, { employeeId: EMP.alex, status: 'suspended' }));
    expect(readiness(EMP.alex).items[0]).toMatchObject({
      level: 'blocker',
      text: 'AI access is suspended.',
    });

    unwrap(commands.updateAccessProfile(USER_ACTOR, { employeeId: EMP.alex, status: 'active' }));
    const unknown = employeeReadiness(EMP.alex, getWorkspace(), [], TODAY, () => false, SERVICE_OK);
    expect(unknown.items[0]?.text).toBe('The provider “gemini” is not available in this app.');

    const down = readiness(EMP.alex, [], {
      reachable: false,
      message: 'The provider service is not running.',
      keyMissing: false,
    });
    expect(down.verdict).toBe('not_ready');
    expect(down.items[0]).toMatchObject({
      text: 'The provider service is not running.',
      action: { kind: 'provider-settings' },
    });

    const noKey = readiness(EMP.alex, [], { reachable: true, message: null, keyMissing: true });
    expect(noKey.items[0]?.text).toBe('No Gemini API key is configured in the provider service.');
    // While the service is still being checked, nothing is claimed about it.
    expect(
      readiness(EMP.alex, [], { reachable: null, message: null, keyMissing: false }).verdict,
    ).toBe('ready');
  });

  it('notes a proposal waiting for the founder, and links to that request', () => {
    setUpAlex();
    const created = task('Old moodboard');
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
        { type: 'deleteTask', input: { taskId: created.id } },
        { requestId: 'del-1', reason: 'Superseded.' },
      ),
    );
    const approval = getWorkspace().approvals.find((item) => item.status === 'pending');
    const result = readiness(EMP.alex);
    expect(result.verdict).toBe('ready_with_notes');
    expect(result.items).toContainEqual(
      expect.objectContaining({
        level: 'note',
        text: 'One proposal of theirs is waiting for your decision.',
        action: { kind: 'approval', approvalId: approval?.id },
      }),
    );
    // Reading readiness decided nothing.
    expect(getWorkspace().approvals.find((item) => item.id === approval?.id)?.status).toBe(
      'pending',
    );
  });

  it('notes a run in progress and blocked tasks; none of them is a blocker', () => {
    setUpAlex();
    const created = task('Roadmap', EMP.alex, DEPT.management);
    unwrap(commands.changeTaskStatus(USER_ACTOR, { taskId: created.id, status: 'blocked' }));
    const result = readiness(EMP.alex, [run('running')]);
    expect(result.verdict).toBe('ready_with_notes');
    expect(result.items.map((item) => [item.key, item.level, item.action?.kind])).toEqual([
      ['running', 'note', 'run'],
      ['blocked-tasks', 'note', 'work'],
    ]);
  });

  it('never changes the workspace', () => {
    const before = getWorkspace();
    readiness(EMP.alex, [run('running')]);
    nowOf(EMP.alex, [run('running')]);
    expect(getWorkspace()).toBe(before);
  });
});
