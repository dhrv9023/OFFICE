import { createCommands, createRunCache } from '@/commands/createCommands';
import { createSequentialIdGenerator, type EmployeeId, type ProjectId } from '@/domain/ids';
import { defaultGrants } from '@/domain/rules/access';
import { createSeedWorkspace } from '@/domain/seed';
import { USER_ACTOR, type Grant, type WorkspaceState } from '@/domain/types';
import { createLocalCoordinationHub } from '@/runtime/coordination';
import { createProviderRegistry, type ModelProvider } from '@/runtime/provider';
import { createAgentRuntime } from '@/runtime/runtime';
import type { World } from './types';

/*
 * An isolated workspace for one benchmark run (Phase 2.5): the production
 * commands, gateway, approval pipeline and run recorder over an in-memory store,
 * seeded with the same deterministic company every time. Nothing here can reach
 * the founder's real workspace, its IndexedDB, or another run.
 */

/** The employee every scenario assigns work to: the project manager. */
export const EMPLOYEE: EmployeeId = 'emp_alex_morgan';
const DEPT = {
  management: 'dept_management',
  design: 'dept_design',
  frontend: 'dept_frontend',
  marketing: 'dept_management',
} as const;

const must = <T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(`Benchmark seed failed: ${result.error.message}`);
  return result.value;
};

const day = (now: Date, offsetDays: number) => {
  const date = new Date(now.getTime() + offsetDays * 86_400_000);
  return date.toISOString().slice(0, 10);
};

export interface SandboxOptions {
  readonly provider: ModelProvider;
  readonly model: string;
  readonly grants?: (defaults: readonly Grant[]) => readonly Grant[];
  readonly maxIterations?: number;
  readonly maxTokens?: number;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
  readonly retryDelaysMs?: readonly number[];
}

export function createSandbox(options: SandboxOptions) {
  const now = options.now ?? (() => new Date());
  const clock = { now: () => now().toISOString() };
  let state: WorkspaceState = createSeedWorkspace();
  const listeners = new Set<() => void>();
  const runCache = createRunCache();
  const bound = createCommands({
    runs: runCache,
    store: {
      getState: () => state,
      setState: (next) => {
        state = next;
        for (const listener of [...listeners]) listener();
      },
    },
    clock,
    ids: createSequentialIdGenerator(),
  });
  const { commands } = bound;

  // ── The company: five projects, deterministic, deadlines relative to today ──
  const today = now();
  const project = (name: string, description: string, status: 'active' | 'archived') => {
    const id = must(commands.createProject(USER_ACTOR, { name, description })).id;
    must(commands.updateProject(USER_ACTOR, { projectId: id, patch: { status: 'active' } }));
    if (status === 'archived') {
      must(commands.updateProject(USER_ACTOR, { projectId: id, patch: { status: 'archived' } }));
    }
    return id;
  };
  const projects = {
    website: project('Website relaunch', 'Relaunch the marketing website.', 'active'),
    onboarding: project('Onboarding revamp', 'Rework the customer onboarding flow.', 'active'),
    mobile: project('Mobile app', 'First version of the mobile app.', 'active'),
    marketing: project('Marketing campaign', 'Spring product campaign.', 'active'),
    intranet: project('Old intranet', 'Retired internal site.', 'archived'),
  } satisfies Record<string, ProjectId>;
  const task = (
    projectId: ProjectId,
    title: string,
    departmentId: string,
    assigneeId: EmployeeId,
    deadline: string,
  ) =>
    must(
      commands.createTask(USER_ACTOR, {
        projectId,
        title,
        departmentId: departmentId as never,
        assigneeId,
        deadline,
      }),
    ).id;
  const tasks = {
    homepage: task(
      projects.website,
      'Build the homepage',
      DEPT.frontend,
      'emp_ryan_miller',
      day(today, -10),
    ),
    design: task(
      projects.website,
      'Design the new homepage',
      DEPT.design,
      'emp_sarah_chen',
      day(today, 30),
    ),
    email: task(
      projects.marketing,
      'Launch the email campaign',
      DEPT.marketing,
      EMPLOYEE,
      day(today, -20),
    ),
    press: task(
      projects.marketing,
      'Write the press release',
      DEPT.marketing,
      EMPLOYEE,
      day(today, -5),
    ),
  };

  const world: World = { projects, tasks, today: day(today, 0) };
  return {
    world,
    commands,
    state: () => state,
    runs: () => runCache.getState(),
    /** Enables the employee with the scenario's grants and points them at the model. */
    configure(providerId: string) {
      const defaults = defaultGrants({ departmentId: DEPT.management });
      must(
        commands.updateAccessProfile(USER_ACTOR, {
          employeeId: EMPLOYEE,
          status: 'active',
          grants: [...(options.grants ? options.grants(defaults) : defaults)],
        }),
      );
      must(
        commands.updateAgentConfig(USER_ACTOR, {
          employeeId: EMPLOYEE,
          patch: {
            provider: providerId,
            model: options.model,
            // 24 model calls: enough for the 40-tool-call policy when a model makes one call
            // per turn (Gemini Flash-Lite does); 12 cut a correct run short (Phase 2.5).
            maxIterations: options.maxIterations ?? 24,
            maxTokens: options.maxTokens ?? 400_000,
            timeoutMs: options.timeoutMs ?? 600_000,
          },
        }),
      );
    },
    runtime: () =>
      createAgentRuntime({
        gatewayFor: bound.gatewayFor,
        readerFor: bound.readerFor,
        configFor: (id) => state.agentConfigs[id],
        providers: createProviderRegistry([options.provider]),
        runs: bound.runRecorder,
        onWorkspaceChange: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        clock,
        canPersist: () => true,
        coordination: createLocalCoordinationHub().tab().coordination,
        ...(options.retryDelaysMs ? { retryDelaysMs: options.retryDelaysMs } : {}),
      }),
  };
}

export type Sandbox = ReturnType<typeof createSandbox>;
