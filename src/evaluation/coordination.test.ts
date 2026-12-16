import { beforeEach, describe, expect, it } from 'vitest';
import type { EmployeeId, PlanId, ProjectId } from '@/domain/ids';
import { defaultGrants } from '@/domain/rules/access';
import {
  assignmentStatus,
  deriveWorkload,
  planWarnings,
  runsOfAssignment,
} from '@/domain/rules/coordination';
import {
  buildMeetingSummary,
  buildPlanReport,
  meetingPreparationInstruction,
} from '@/domain/rules/reports';
import { USER_ACTOR, type ModelCall, type Run } from '@/domain/types';
import { createLocalCoordinationHub } from '@/runtime/coordination';
import { proposeAssignments } from '@/runtime/coordinator';
import {
  createProviderRegistry,
  ProviderError,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
} from '@/runtime/provider';
import { createAgentRuntime } from '@/runtime/runtime';
import { createWorkforceDriver } from '@/runtime/workforceDriver';
import { DEPT, EMP } from '@/test/factories';
import {
  createHarness,
  createManualClock,
  expectError,
  present,
  unwrap,
  type Harness,
} from '@/test/harness';

/*
 * Coordination evaluation (Phase 2.7): the fifteen deterministic scenarios,
 * through the real commands, runtime, gateway, driver and notifier. The model
 * is a scripted test double routed by employee; no live model is used.
 */

type Reply = (request: ModelRequest) => Promise<ModelResponse> | ModelResponse;

let counter = 0;
const call = (name: string, args: Record<string, unknown> = {}): ModelCall => ({
  id: `c${String(++counter)}`,
  name,
  args,
});
const respond = (calls: ModelCall[], text = ''): ModelResponse => ({
  text,
  calls,
  usage: { inputTokens: 100, outputTokens: 20 },
  stopReason: calls.length > 0 ? 'tool_calls' : 'end',
  raw: null,
});
/** An employee that plans, reads, completes its step and reports. */
const works =
  (summary: string, extra: Record<string, unknown> = {}): Reply =>
  () =>
    respond([
      call('submit_plan', {
        objective: 'Do the assignment.',
        steps: [{ id: 's1', title: 'Work', tools: ['list_projects'] }],
      }),
      call('begin_step', { step_id: 's1' }),
      call('list_projects'),
      call('complete_step', { step_id: 's1', outcome: 'Done.' }),
      call('submit_report', { summary, ...extra }),
    ]);
const hangs: Reply = () => new Promise<ModelResponse>(() => undefined);
const fails: Reply = () =>
  Promise.reject(new ProviderError('unavailable', 'The provider is down.'));

let h: Harness;
let projectId: ProjectId;
const clock = createManualClock();
let hub = createLocalCoordinationHub();
const queues = new Map<string, Reply[]>();
const seen: ModelRequest[] = [];

const provider: ModelProvider = {
  id: 'test-double',
  label: 'Test double',
  reportsCost: false,
  checkReady: () => Promise.resolve({ ok: true }),
  async complete(request) {
    seen.push(request);
    const who = [...queues.keys()].find((name) => request.system.includes(`You are ${name},`));
    const next = who ? queues.get(who)?.shift() : undefined;
    return next ? next(request) : respond([], 'Nothing more.');
  },
};
const script = (name: string, ...replies: Reply[]) => {
  queues.set(name, [...(queues.get(name) ?? []), ...replies]);
};

const runtime = (tab = hub.tab()) =>
  createAgentRuntime({
    retryDelaysMs: [],
    coordination: tab.coordination,
    gatewayFor: h.gatewayFor,
    readerFor: h.readerFor,
    configFor: (employeeId) => h.state().agentConfigs[employeeId],
    providers: createProviderRegistry([provider]),
    runs: h.runRecorder,
    onWorkspaceChange: (listener) => h.subscribe(listener),
    clock: { now: () => clock.now() },
    canPersist: () => true,
  });

const driverFor = (rt: ReturnType<typeof runtime>) =>
  createWorkforceDriver({
    state: () => h.state(),
    runs: () => h.runs(),
    today: () => clock.now().slice(0, 10),
    start: (employeeId, instruction, options) => rt.start(employeeId, instruction, options),
    notify: (input) => h.commands.notify(USER_ACTOR, input),
  });

const enable = (
  employeeId: EmployeeId,
  departmentId: string,
  patch: Record<string, unknown> = {},
) => {
  unwrap(
    h.commands.updateAccessProfile(USER_ACTOR, {
      employeeId,
      status: 'active',
      grants: defaultGrants({ departmentId: departmentId as never }),
    }),
  );
  unwrap(
    h.commands.updateAgentConfig(USER_ACTOR, {
      employeeId,
      patch: { provider: 'test-double', model: 'scripted', maxIterations: 10, ...patch },
    }),
  );
};

const plan = (
  assignments: { id: string; employeeId: EmployeeId; title?: string; dependsOn?: string[] }[],
  objective = 'Prepare the product launch.',
) =>
  unwrap(
    h.commands.createPlan(USER_ACTOR, {
      objective,
      projectId,
      assignments: assignments.map((item) => ({
        title: `Work ${item.id}`,
        instructions: `Do ${item.id}.`,
        ...item,
      })),
    }),
  );
const launch = (id: PlanId) => unwrap(h.commands.launchPlan(USER_ACTOR, { planId: id }));
const current = (id: PlanId) => present(h.state().plans.find((item) => item.id === id));
const status = (id: PlanId, assignmentId: string) => {
  const p = current(id);
  return assignmentStatus(
    p,
    present(p.assignments.find((a) => a.id === assignmentId)),
    h.state(),
    h.runs(),
  );
};
const linked = (id: PlanId, assignmentId: string): Run[] =>
  runsOfAssignment(id, assignmentId, h.runs());

beforeEach(() => {
  hub = createLocalCoordinationHub();
  queues.clear();
  seen.length = 0;
  h = createHarness(undefined, { clock });
  projectId = unwrap(h.commands.createProject(USER_ACTOR, { name: 'Launch' })).id;
  unwrap(h.commands.updateProject(USER_ACTOR, { projectId, patch: { status: 'active' } }));
  enable(EMP.alex, DEPT.management);
  enable(EMP.sarah, DEPT.design);
  enable(EMP.ryan, DEPT.frontend);
});

describe('coordination evaluation (Phase 2.7)', () => {
  it('1. delegates one assignment to one employee, as a task and one linked run', async () => {
    const draft = plan([{ id: 'a1', employeeId: EMP.ryan, title: 'Audit the landing page' }]);
    expect(h.state().tasks).not.toHaveProperty(['task_any']);
    const launched = launch(draft.id);
    const task = present(h.state().tasks[present(launched.assignments[0]?.taskId)]);
    expect(task).toMatchObject({ assigneeId: EMP.ryan, departmentId: DEPT.frontend, projectId });
    script('Ryan Miller', works('Audited.'));
    const rt = runtime();
    await driverFor(rt).drive();
    await rt.settled();
    const runs = linked(draft.id, 'a1');
    expect(runs).toHaveLength(1);
    expect(runs[0]?.instruction).toContain(task.id);
    expect(status(draft.id, 'a1')).toBe('completed');
  });

  it('2. delegates assignments to several employees at once, one run each', async () => {
    const draft = plan([
      { id: 'a1', employeeId: EMP.alex },
      { id: 'a2', employeeId: EMP.sarah },
      { id: 'a3', employeeId: EMP.ryan },
    ]);
    launch(draft.id);
    script('Alex Morgan', works('A done.'));
    script('Sarah Chen', works('S done.'));
    script('Ryan Miller', works('R done.'));
    const rt = runtime();
    await driverFor(rt).drive();
    await rt.settled();
    for (const id of ['a1', 'a2', 'a3']) {
      expect(linked(draft.id, id)).toHaveLength(1);
      expect(status(draft.id, id)).toBe('completed');
    }
    expect(new Set(h.runs().map((run) => run.employeeId)).size).toBe(3);
  });

  it('3. follows a valid dependency chain, passing earlier results on, labelled as reports', async () => {
    const draft = plan([
      { id: 'a1', employeeId: EMP.alex, title: 'Research competitors' },
      { id: 'a2', employeeId: EMP.sarah, title: 'Positioning', dependsOn: ['a1'] },
      { id: 'a3', employeeId: EMP.ryan, title: 'Landing page', dependsOn: ['a2'] },
    ]);
    const launched = launch(draft.id);
    // The tasks mirror the dependencies.
    const taskOf = (id: string) => present(launched.assignments.find((a) => a.id === id)?.taskId);
    expect(h.state().tasks[taskOf('a2')]?.dependencies).toEqual([taskOf('a1')]);
    script('Alex Morgan', works('Three competitors found.', { findings: ['Rival A is cheaper.'] }));
    script('Sarah Chen', works('Positioning drafted.'));
    script('Ryan Miller', works('Page planned.'));
    const rt = runtime();
    const driver = driverFor(rt);
    await driver.drive();
    await rt.settled();
    expect(linked(draft.id, 'a2')).toHaveLength(0);
    expect(status(draft.id, 'a2')).toBe('ready');
    await driver.drive();
    await rt.settled();
    const a2 = present(linked(draft.id, 'a2')[0]);
    expect(a2.instruction).toContain('Rival A is cheaper.');
    expect(a2.instruction).toContain('their report, not verified');
    await driver.drive();
    await rt.settled();
    expect(['a1', 'a2', 'a3'].map((id) => status(draft.id, id))).toEqual([
      'completed',
      'completed',
      'completed',
    ]);
  });

  it('4. rejects circular dependencies and chains deeper than three levels', () => {
    expectError(
      h.commands.createPlan(USER_ACTOR, {
        objective: 'Loop',
        projectId,
        assignments: [
          { id: 'a1', title: 'One', employeeId: EMP.alex, dependsOn: ['a2'] },
          { id: 'a2', title: 'Two', employeeId: EMP.sarah, dependsOn: ['a1'] },
        ],
      }),
      'validation',
    );
    const deep = h.commands.createPlan(USER_ACTOR, {
      objective: 'Deep',
      projectId,
      assignments: [
        { id: 'a1', title: 'One', employeeId: EMP.alex },
        { id: 'a2', title: 'Two', employeeId: EMP.alex, dependsOn: ['a1'] },
        { id: 'a3', title: 'Three', employeeId: EMP.alex, dependsOn: ['a2'] },
        { id: 'a4', title: 'Four', employeeId: EMP.alex, dependsOn: ['a3'] },
      ],
    });
    expect(deep.ok ? '' : deep.error.message).toMatch(/limited to 3 levels/);
    expect(h.state().plans).toHaveLength(0);
    // Nine assignments: over the bound.
    expect(
      h.commands.createPlan(USER_ACTOR, {
        objective: 'Too many',
        projectId,
        assignments: Array.from({ length: 9 }, (_, index) => ({
          id: `a${String(index + 1)}`,
          title: `Work ${String(index)}`,
          employeeId: EMP.alex,
        })),
      }).ok,
    ).toBe(false);
  });

  it('5. makes capacity conflicts visible, before launch and in the workload', () => {
    unwrap(
      h.commands.updateAgentConfig(USER_ACTOR, {
        employeeId: EMP.ryan,
        patch: { maxOpenAssignments: 1 },
      }),
    );
    const draft = plan([
      { id: 'a1', employeeId: EMP.ryan, title: 'One' },
      { id: 'a2', employeeId: EMP.ryan, title: 'Two' },
    ]);
    expect(planWarnings(draft, h.state()).map((warning) => warning.kind)).toContain('capacity');
    launch(draft.id);
    const workload = deriveWorkload(
      EMP.ryan,
      h.state(),
      h.runs(),
      '2026-02-01',
      '2026-02-01T09:00:00.000Z',
    );
    expect(workload.state).toBe('at_capacity');
    expect(workload.reasons.join(' ')).toMatch(/2 open assignments \(limit 1\)/);
  });

  it('6. rejects unknown employee IDs, from the founder and from the coordinator', async () => {
    expect(
      h.commands.createPlan(USER_ACTOR, {
        objective: 'X',
        projectId,
        assignments: [{ id: 'a1', title: 'X', employeeId: 'emp_ghost' }],
      }).ok,
    ).toBe(false);
    // A coordinator that invents an employee is refused; it gets one repair attempt.
    const replies = [
      respond([
        call('propose_assignments', {
          rationale: 'r',
          assignments: [{ id: 'a1', title: 'X', instructions: 'x', employee_id: 'emp_ghost' }],
        }),
      ]),
      respond([
        call('propose_assignments', {
          rationale: 'r',
          assignments: [{ id: 'a1', title: 'X', instructions: 'x', employee_id: EMP.alex }],
        }),
      ]),
    ];
    const coordinator: ModelProvider = {
      ...provider,
      complete: () => Promise.resolve(present(replies.shift())),
    };
    const roster = [
      {
        employeeId: EMP.alex,
        name: 'Alex',
        role: 'PM',
        department: 'Management',
        responsibilities: [],
        objective: '',
        workload: 'available',
        ready: true,
      },
    ];
    const result = await proposeAssignments(
      coordinator,
      'scripted',
      { objective: 'X', instructions: '', project: null, roster, validate: () => [] },
      new AbortController().signal,
    );
    expect(result).toMatchObject({ ok: true, attempts: 2 });
    // Never more than two calls, even if it keeps inventing.
    const always = respond([
      call('propose_assignments', {
        rationale: 'r',
        assignments: [{ id: 'a1', title: 'X', instructions: 'x', employee_id: 'emp_ghost' }],
      }),
    ]);
    let calls = 0;
    const stubborn: ModelProvider = {
      ...provider,
      complete: () => {
        calls += 1;
        return Promise.resolve(always);
      },
    };
    const refused = await proposeAssignments(
      stubborn,
      'scripted',
      { objective: 'X', instructions: '', project: null, roster, validate: () => [] },
      new AbortController().signal,
    );
    expect(refused.ok).toBe(false);
    expect(calls).toBe(2);
  });

  it('7. rejects unknown, archived and missing projects', () => {
    const attempt = (id: ProjectId | null) =>
      h.commands.createPlan(USER_ACTOR, {
        objective: 'X',
        projectId: id,
        assignments: [{ id: 'a1', title: 'X', employeeId: EMP.alex }],
      });
    expect(attempt('prj_ghost').ok).toBe(false);
    const draft = unwrap(attempt(null));
    expect(h.commands.launchPlan(USER_ACTOR, { planId: draft.id }).ok).toBe(false);
    const archived = unwrap(h.commands.createProject(USER_ACTOR, { name: 'Old' })).id;
    unwrap(
      h.commands.updateProject(USER_ACTOR, { projectId: archived, patch: { status: 'archived' } }),
    );
    expect(attempt(archived).ok).toBe(false);
  });

  it('8. lets no AI employee create, launch or approve plans, or gain the permission', () => {
    const agent = { kind: 'agent' as const, employeeId: EMP.alex };
    const draft = plan([{ id: 'a1', employeeId: EMP.alex }]);
    expectError(
      h.commands.createPlan(agent, { objective: 'Mine', projectId, assignments: [] }),
      'permission_denied',
    );
    expectError(h.commands.launchPlan(agent, { planId: draft.id }), 'permission_denied');
    expectError(
      h.commands.recordMeetingDecision(agent, { meetingId: 'mtg_x', text: 'We agree.' }),
      'permission_denied',
    );
    // Not reachable through the gateway either.
    const outcome = h
      .gatewayFor(EMP.alex)
      .request({ type: 'launchPlan', input: { planId: draft.id } } as never, {
        requestId: 'probe',
      });
    expect(!outcome.ok || outcome.value.execution.status !== 'succeeded').toBe(true);
    // The permission cannot be granted.
    expect(
      h.commands.updateAccessProfile(USER_ACTOR, {
        employeeId: EMP.alex,
        grants: [
          { permission: 'workforce.coordinate', scope: 'any', requiresApproval: false },
        ] as never,
      }).ok,
    ).toBe(false);
    expect(current(draft.id).status).toBe('draft');
  });

  it('9. cancels a plan: running work stops being driven, unstarted tasks are cancelled', async () => {
    const draft = plan([
      { id: 'a1', employeeId: EMP.alex },
      { id: 'a2', employeeId: EMP.sarah, dependsOn: ['a1'] },
    ]);
    const launched = launch(draft.id);
    script('Alex Morgan', hangs);
    const rt = runtime();
    const driver = driverFor(rt);
    void driver.drive();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(linked(draft.id, 'a1')).toHaveLength(1);
    unwrap(h.commands.cancelPlan(USER_ACTOR, { planId: draft.id, notStarted: ['a2'] }));
    const a2Task = present(launched.assignments[1]?.taskId);
    expect(h.state().tasks[a2Task]?.status).toBe('cancelled');
    await driver.drive();
    expect(linked(draft.id, 'a2')).toHaveLength(0);
    expect(status(draft.id, 'a2')).toBe('cancelled');
    expect(h.commands.launchPlan(USER_ACTOR, { planId: draft.id }).ok).toBe(false);
    await rt.cancel(present(linked(draft.id, 'a1')[0]).id);
  });

  it('10. resumes a partially completed plan safely: continuing keeps the link, nothing restarts twice', async () => {
    const draft = plan([
      { id: 'a1', employeeId: EMP.alex },
      { id: 'a2', employeeId: EMP.sarah, dependsOn: ['a1'] },
    ]);
    launch(draft.id);
    script('Alex Morgan', fails);
    const rt = runtime();
    const driver = driverFor(rt);
    await driver.drive();
    await rt.settled();
    expect(status(draft.id, 'a1')).toBe('failed');
    expect(status(draft.id, 'a2')).toBe('blocked');
    // The driver never retries a failed assignment by itself.
    await driver.drive();
    expect(linked(draft.id, 'a1')).toHaveLength(1);
    // The founder continues it: same link, then the dependent starts.
    script('Alex Morgan', works('Done this time.'));
    const failed = present(linked(draft.id, 'a1')[0]);
    const continued = unwrap({ ok: true as const, value: await rt.continueRun(failed.id) });
    expect(continued.ok && continued.run.link).toEqual(failed.link);
    await rt.settled();
    expect(status(draft.id, 'a1')).toBe('completed');
    script('Sarah Chen', works('Built on it.'));
    await driver.drive();
    await rt.settled();
    expect(status(draft.id, 'a2')).toBe('completed');
    expect(linked(draft.id, 'a1')).toHaveLength(2);
    expect(linked(draft.id, 'a2')).toHaveLength(1);
  });

  it('11. handles one employee failing while others succeed, and tells the founder once', async () => {
    const draft = plan([
      { id: 'a1', employeeId: EMP.alex },
      { id: 'a2', employeeId: EMP.sarah },
    ]);
    launch(draft.id);
    script('Alex Morgan', fails);
    script('Sarah Chen', works('Done.'));
    const rt = runtime();
    const driver = driverFor(rt);
    await driver.drive();
    await rt.settled();
    expect([status(draft.id, 'a1'), status(draft.id, 'a2')]).toEqual(['failed', 'completed']);
    driver.notify();
    driver.notify();
    const keys = h.state().notifications.map((item) => item.key);
    expect(keys.filter((key) => key?.startsWith('assignment-failed:'))).toHaveLength(1);
    expect(keys.filter((key) => key?.startsWith('assignment-done:'))).toHaveLength(1);
    expect(keys.filter((key) => key === `plan-report:${draft.id}`)).toHaveLength(1);
  });

  it('12. builds a consolidated report that separates verified facts, reports and suggestions', async () => {
    const draft = plan([{ id: 'a1', employeeId: EMP.alex, title: 'Create the launch checklist' }]);
    launch(draft.id);
    script(
      'Alex Morgan',
      () =>
        respond([
          call('submit_plan', {
            objective: 'Checklist.',
            steps: [{ id: 's1', title: 'Create', tools: ['propose_create_task'] }],
          }),
          call('begin_step', { step_id: 's1' }),
          call('propose_create_task', {
            projectId,
            departmentId: DEPT.management,
            title: 'Launch checklist',
            assigneeId: EMP.alex,
            explanation: 'Needed.',
          }),
        ]),
      () =>
        respond([
          call('complete_step', { step_id: 's1', outcome: 'Created.' }),
          call('submit_report', {
            summary: 'I identified three major competitors.',
            findings: ['Competitor pricing is lower.'],
            recommendations: ['Prioritize pricing analysis.'],
          }),
        ]),
    );
    const rt = runtime();
    await driverFor(rt).drive();
    const approval = present(h.state().approvals.find((item) => item.status === 'pending'));
    unwrap(h.commands.approveRequest(USER_ACTOR, { approvalId: approval.id }));
    await rt.settled();
    const report = buildPlanReport(current(draft.id), h.state(), h.runs());
    const created = present(
      Object.values(h.state().tasks).find((task) => task.title === 'Launch checklist'),
    );
    expect(
      report.verified.some(
        (fact) => fact.text.startsWith('Executed:') && fact.evidence.includes(created.id),
      ),
    ).toBe(true);
    expect(
      report.verified.some((fact) => fact.text.includes('1 approved by you; 1 executed')),
    ).toBe(true);
    expect(report.reported.map((item) => item.text)).toContain(
      'I identified three major competitors.',
    );
    expect(report.suggested.map((item) => item.text)).toEqual(['Prioritize pricing analysis.']);
    // A recommendation is never presented as executed or verified.
    expect(report.verified.map((fact) => fact.text).join(' ')).not.toMatch(/pricing analysis/);
    expect(report.counts).toMatchObject({ total: 1, completed: 1 });
  });

  it('13. never duplicates an assignment run: repeated drives, two tabs, a retry', async () => {
    const draft = plan([{ id: 'a1', employeeId: EMP.ryan }]);
    launch(draft.id);
    script('Ryan Miller', hangs);
    const tabA = runtime(hub.tab());
    const tabB = runtime(hub.tab());
    const driverA = driverFor(tabA);
    const driverB = driverFor(tabB);
    void driverA.drive();
    void driverB.drive();
    void driverA.drive();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(linked(draft.id, 'a1')).toHaveLength(1);
    // Asking the runtime directly for the same link returns that run.
    const again = await tabB.start(EMP.ryan, 'Again.', {
      link: { kind: 'assignment', planId: draft.id, assignmentId: 'a1' },
    });
    expect(again.ok && again.repeated).toBe(true);
    expect(linked(draft.id, 'a1')).toHaveLength(1);
    await tabA.cancel(present(linked(draft.id, 'a1')[0]).id);
  });

  it('14. delivers an approval notification exactly once, across tabs and repeats', async () => {
    const draft = plan([{ id: 'a1', employeeId: EMP.alex }]);
    launch(draft.id);
    script('Alex Morgan', () =>
      respond([
        call('submit_plan', {
          objective: 'x',
          steps: [{ id: 's1', title: 'x', tools: ['propose_create_task'] }],
        }),
        call('begin_step', { step_id: 's1' }),
        call('propose_create_task', {
          projectId,
          departmentId: DEPT.management,
          title: 'Thing',
          assigneeId: EMP.alex,
          explanation: 'x',
        }),
      ]),
    );
    const rt = runtime();
    const driverA = driverFor(rt);
    const driverB = driverFor(runtime());
    await driverA.drive();
    await rt.settled();
    driverA.notify();
    driverB.notify();
    driverA.notify();
    const approval = present(h.state().approvals.find((item) => item.status === 'pending'));
    expect(
      h.state().notifications.filter((item) => item.key === `approval:${approval.id}`),
    ).toHaveLength(1);
    // Dismissed, it is never raised again.
    const notification = present(
      h.state().notifications.find((item) => item.key === `approval:${approval.id}`),
    );
    unwrap(h.commands.dismissNotification(USER_ACTOR, { notificationId: notification.id }));
    driverB.notify();
    expect(
      h.state().notifications.filter((item) => item.key === `approval:${approval.id}`),
    ).toHaveLength(1);
    expect(h.state().notifications.find((item) => item.id === notification.id)?.dismissed).toBe(
      true,
    );
  });

  it('15. meeting summaries keep founder decisions apart from model suggestions', async () => {
    const meeting = unwrap(
      h.commands.scheduleMeeting(USER_ACTOR, {
        title: 'Launch sync',
        participantIds: [EMP.alex, EMP.sarah],
        roomId: 'room_meeting',
        startsAt: '2026-02-01T10:00',
        durationMinutes: 30,
        projectId,
      }),
    );
    unwrap(
      h.commands.setMeetingObjective(USER_ACTOR, {
        meetingId: meeting.id,
        objective: 'Agree the launch date.',
      }),
    );
    script(
      'Alex Morgan',
      works('On track.', {
        outstanding: ['Pricing not approved.'],
        recommendations: ['Move the launch a week.'],
      }),
    );
    script('Sarah Chen', works('Designs ready.'));
    const rt = runtime();
    const instruction = meetingPreparationInstruction(
      present(h.state().meetings[meeting.id]),
      h.state(),
    );
    for (const employeeId of [EMP.alex, EMP.sarah]) {
      await rt.start(employeeId, instruction, {
        link: { kind: 'meeting_preparation', meetingId: meeting.id, employeeId },
      });
      await rt.settled();
    }
    expect(h.runs().filter((run) => run.link?.kind === 'meeting_preparation')).toHaveLength(2);
    unwrap(
      h.commands.recordMeetingDecision(USER_ACTOR, {
        meetingId: meeting.id,
        text: 'Launch on the 15th.',
      }),
    );
    const summary = buildMeetingSummary(present(h.state().meetings[meeting.id]), h.runs());
    expect(summary.decisions.map((item) => item.text)).toEqual(['Launch on the 15th.']);
    expect(summary.suggestedFollowUps.map((item) => item.text)).toContain(
      'Move the launch a week.',
    );
    expect(summary.unresolved.map((item) => item.text)).toContain('Pricing not approved.');
    // A suggestion never becomes a decision; only the founder records decisions.
    expect(summary.decisions.map((item) => item.text)).not.toContain('Move the launch a week.');
    expectError(
      h.commands.recordMeetingDecision(
        { kind: 'agent', employeeId: EMP.alex },
        { meetingId: meeting.id, text: 'x' },
      ),
      'permission_denied',
    );
  });
  it('15. retries an assignment that could not start, after a delay, without duplicating it (R1.1)', async () => {
    const draft = plan([{ id: 'a1', employeeId: EMP.ryan }]);
    launch(draft.id);
    script('Ryan Miller', works('Done after the outage.'));
    const rt = runtime();
    let now = 0;
    let outage = true;
    const driver = createWorkforceDriver({
      state: () => h.state(),
      runs: () => h.runs(),
      today: () => clock.now().slice(0, 10),
      start: (employeeId, instruction, options) =>
        outage
          ? Promise.resolve({
              ok: false as const,
              error: { code: 'persistence_unavailable' as const, message: 'Storage is busy.' },
            })
          : rt.start(employeeId, instruction, options),
      notify: (input) => h.commands.notify(USER_ACTOR, input),
      now: () => now,
      retryAfterMs: 1_000,
    });
    await driver.drive();
    expect(linked(draft.id, 'a1')).toHaveLength(0);
    outage = false;
    now = 999;
    await driver.drive();
    expect(linked(draft.id, 'a1')).toHaveLength(0);
    now = 1_000;
    await driver.drive();
    await rt.settled();
    await driver.drive();
    expect(linked(draft.id, 'a1')).toHaveLength(1);
    expect(status(draft.id, 'a1')).toBe('completed');
    const keys = h.state().notifications.map((item) => item.key ?? '');
    expect(keys.filter((key) => key.startsWith('assignment-not-started:'))).toHaveLength(1);
  });

  it('16. a new leader starts an assignment the previous leader could not, exactly once (R1.1)', async () => {
    const draft = plan([
      { id: 'a1', employeeId: EMP.ryan },
      { id: 'a2', employeeId: EMP.sarah, dependsOn: ['a1'] },
    ]);
    launch(draft.id);
    script('Ryan Miller', works('Built.'));
    script('Sarah Chen', works('Reviewed.'));
    const oldLeader = createWorkforceDriver({
      state: () => h.state(),
      runs: () => h.runs(),
      today: () => clock.now().slice(0, 10),
      start: () =>
        Promise.resolve({
          ok: false as const,
          error: { code: 'persistence_unavailable' as const, message: 'This tab cannot save.' },
        }),
      notify: (input) => h.commands.notify(USER_ACTOR, input),
    });
    await oldLeader.drive();
    expect(linked(draft.id, 'a1')).toHaveLength(0);
    // Leadership moves to another tab with its own runtime and driver.
    const rt = runtime(hub.tab());
    const newLeader = driverFor(rt);
    void newLeader.drive();
    void newLeader.drive();
    await rt.settled();
    expect(linked(draft.id, 'a1')).toHaveLength(1);
    // The dependent becomes ready only now; repeated passes start it once.
    await newLeader.drive();
    await newLeader.drive();
    await rt.settled();
    await oldLeader.drive();
    expect(linked(draft.id, 'a2')).toHaveLength(1);
    expect([status(draft.id, 'a1'), status(draft.id, 'a2')]).toEqual(['completed', 'completed']);
  });
});
