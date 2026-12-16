import { defaultGrants } from '@/domain/rules/access';
import { createSeedWorkspace, OFFICE_LAYOUT } from '@/domain/seed';
import { USER_ACTOR, type ModelCall, type Run, type WorkspaceState } from '@/domain/types';
import { createCommands } from '@/commands/createCommands';
import { createWorkspaceLifecycle } from '@/commands/workspaceLifecycle';
import { createPausableLocks } from '@/app/pausableLocks';
import { err } from '@/domain/result';
import { createLocalCoordinationHub, type RunCoordination } from '@/runtime/coordination';
import {
  createProviderRegistry,
  ProviderError,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ProviderCallContext,
} from '@/runtime/provider';
import { createAgentRuntime } from '@/runtime/runtime';
import { randomIdGenerator } from '@/services/ids';
import { createMemoryStorage } from '@/services/storage/memoryStorage';
import type { StorageService } from '@/services/storage/types';
import { INITIAL_APP_STATE, type AppState } from '@/stores/internal/appStore';
import { DEPT, EMP } from './factories';
import { createObservableRunCache, present, unwrap } from './harness';
import type { FakePage } from './webLocks';

/*
 * Phase 2.2: several TABS of one browser. Each tab has its own workspace in
 * memory, lifecycle, autosaver, commands and agent runtime, exactly as in the
 * app; they share one storage (the disk) and one lock hub (the browser's locks).
 * A save in one tab is announced to the others, which sync from disk (the
 * BroadcastChannel in the app). The model is a scripted TEST DOUBLE; the real
 * two-tab browser test is scripts/browser/phase-2-2.mjs.
 */

export type Step = (
  request: ModelRequest,
  context: ProviderCallContext,
) => Promise<ModelResponse> | ModelResponse;
let id = 0;
export const call = (name: string, args: Record<string, unknown> = {}): ModelCall => ({
  id: `c${String(++id)}`,
  name,
  args,
});
export const tools = (...calls: ModelCall[]): ModelResponse => ({
  text: '',
  calls,
  usage: { inputTokens: 10, outputTokens: 5 },
  stopReason: 'tool_calls',
  raw: null,
});
export const say = (text: string): ModelResponse => ({
  text,
  calls: [],
  usage: { inputTokens: 10, outputTokens: 5 },
  stopReason: 'end',
  raw: null,
});
export const hang: Step = (_request, context) =>
  new Promise<ModelResponse>((_resolve, reject) => {
    context.signal.addEventListener('abort', () => {
      reject(new ProviderError('cancelled', 'aborted'));
    });
  });
export const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

/**
 * One browser: a disk, a lock hub, and a script shared by every tab's model.
 * `disk` defaults to memory; pass a real (fake-indexeddb) IndexedDB storage to
 * exercise the IndexedDB code path.
 */
export function browser(options: { disk?: StorageService } = {}) {
  const disk: StorageService = options.disk ?? createMemoryStorage();
  const hub = createLocalCoordinationHub();
  const script: Step[] = [];
  const modelCalls: string[] = [];
  const tabs: Tab[] = [];

  async function openTab(
    name: string,
    options: {
      retryDelaysMs?: readonly number[];
      /** This tab's view of the shared disk (e.g. a wrapper that can inject failures). */
      storage?: StorageService;
      /** Issue #24: run locks through the app's own pausable Web Locks, on this fake page. */
      page?: FakePage;
      /** Awaited at the start of each check made under a lock (a slow disk). */
      beforeSync?: () => Promise<void>;
      now?: () => string;
    } = {},
  ) {
    let workspace: WorkspaceState = createSeedWorkspace();
    let app: AppState = INITIAL_APP_STATE;
    const listeners = new Set<() => void>();
    const port = {
      getState: () => workspace,
      setState: (next: WorkspaceState) => {
        workspace = next;
        for (const listener of [...listeners]) listener();
      },
    };
    const subscribe = (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    };
    let tab: Tab | null = null;
    const clock = { now: options.now ?? (() => new Date().toISOString()) };
    const runCache = createObservableRunCache();
    const others = () => tabs.filter((other) => other !== tab && !other.closed);
    const lifecycle = createWorkspaceLifecycle({
      workspace: port,
      runs: runCache.port,
      subscribeRuns: runCache.subscribe,
      // Phase 2.3: run writes and replacements are announced separately.
      onRunsSaved: (ids) => {
        for (const other of others()) void other.lifecycle.syncRuns({ ids });
      },
      onReplaced: () => {
        for (const other of others()) {
          void other.lifecycle
            .syncFromDisk()
            .then(() => other.lifecycle.syncRuns({ reload: true }));
        }
      },
      app: {
        getState: () => app,
        update: (patch) => {
          app = { ...app, ...patch };
        },
      },
      storage: options.storage ?? disk,
      clock,
      layout: OFFICE_LAYOUT,
      createSeed: createSeedWorkspace,
      subscribe,
      // The BroadcastChannel: every other live tab syncs from disk.
      onSaved: () => {
        for (const other of tabs)
          if (other !== tab && !other.closed) void other.lifecycle.syncFromDisk();
      },
    });
    await lifecycle.initialize();
    const bound = createCommands({
      store: port,
      runs: runCache.port,
      clock,
      ids: randomIdGenerator,
      isAvailable: () => app.phase.status === 'ready' && app.operation === null,
    });
    const handle = hub.tab({
      sync: async (employeeId) => {
        await options.beforeSync?.();
        return (
          ['current', 'updated'].includes(await lifecycle.syncFromDisk()) &&
          (await lifecycle.syncRuns({ employeeId }))
        );
      },
      persisted: async () => {
        await lifecycle.flush();
        return lifecycle.isPersisted();
      },
    });
    // As in app/agentCoordination.ts and app/agentRuntime.ts.
    const pausable = options.page
      ? createPausableLocks(options.page.manager, [options.page.lifecycle])
      : null;
    const coordination: RunCoordination = pausable
      ? {
          ...handle.coordination,
          tryExclusive: (employeeId, fn, waitMs) =>
            pausable.tryExclusive(`agent:${employeeId}`, fn, waitMs),
          whenFree: (employeeId, fn) => pausable.whenFree(`agent:${employeeId}`, fn),
          sync: async (employeeId) =>
            (await handle.coordination.sync(employeeId)) && !pausable.lost(),
        }
      : handle.coordination;
    const provider: ModelProvider = {
      id: 'test-double',
      label: 'Test double',
      reportsCost: false,
      checkReady: () => Promise.resolve({ ok: true }),
      complete: (request, context) => {
        modelCalls.push(name);
        const next = script.shift();
        return Promise.resolve(next ? next(request, context) : say('Done.'));
      },
    };
    const runtime = createAgentRuntime({
      gatewayFor: bound.gatewayFor,
      readerFor: bound.readerFor,
      configFor: (employeeId) => workspace.agentConfigs[employeeId],
      providers: createProviderRegistry([provider]),
      runs: {
        ...bound.runRecorder,
        record: (run) =>
          pausable?.lost()
            ? err({ code: 'workspace_unavailable', message: 'This page was put away.' })
            : bound.runRecorder.record(run),
      },
      onWorkspaceChange: (listener) => {
        const stopWorkspace = subscribe(listener);
        const stopRuns = runCache.subscribe(listener);
        return () => {
          stopWorkspace();
          stopRuns();
        };
      },
      clock,
      canPersist: () =>
        app.phase.status === 'ready' &&
        app.save.state !== 'error' &&
        app.runSave.state !== 'error' &&
        app.runStore.state === 'ready',
      coordination,
      retryDelaysMs: options.retryDelaysMs ?? [],
    });
    tab = {
      name,
      lifecycle,
      runtime,
      commands: bound.commands,
      runRecorder: bound.runRecorder,
      state: () => workspace,
      runs: runCache.runs,
      app: () => app,
      closed: false,
      close() {
        // Like a crash: the browser releases its locks; the page does nothing more.
        // No clean-up runs: a crashed page writes nothing more. (Its model call
        // never returns here, so its runtime stays silent.)
        this.closed = true;
        hub.crash(handle.id);
      },
    };
    tabs.push(tab);
    return tab;
  }

  /** Lets every live tab catch up (a tab hanging in a model call is not waited for). */
  const settle = async () => {
    for (let round = 0; round < 6; round++) {
      await tick();
      const live = tabs.filter((tab) => !tab.closed);
      await Promise.race([Promise.all(live.map((tab) => tab.runtime.settled())), tick()]);
      await Promise.all(live.map((tab) => tab.lifecycle.flush()));
    }
  };

  return { disk, hub, script, modelCalls, openTab, settle };
}

export interface Tab {
  name: string;
  lifecycle: ReturnType<typeof createWorkspaceLifecycle>;
  runtime: ReturnType<typeof createAgentRuntime>;
  commands: ReturnType<typeof createCommands>['commands'];
  runRecorder: ReturnType<typeof createCommands>['runRecorder'];
  state: () => WorkspaceState;
  runs: () => readonly Run[];
  app: () => AppState;
  closed: boolean;
  close(): void;
}

/** Ryan may change his own tasks' status, but must ask first. */
export async function company(tab: Tab, askFirst = true) {
  const project = unwrap(tab.commands.createProject(USER_ACTOR, { name: 'Website' }));
  const task = unwrap(
    tab.commands.createTask(USER_ACTOR, {
      projectId: project.id,
      departmentId: DEPT.frontend,
      title: 'Build header',
      assigneeId: EMP.ryan,
    }),
  );
  unwrap(
    tab.commands.updateAccessProfile(USER_ACTOR, {
      employeeId: EMP.ryan,
      status: 'active',
      grants: defaultGrants({ departmentId: DEPT.frontend }).map((grant) =>
        askFirst && grant.permission === 'task.change_status'
          ? { ...grant, requiresApproval: true }
          : grant,
      ),
    }),
  );
  unwrap(
    tab.commands.updateAgentConfig(USER_ACTOR, {
      employeeId: EMP.ryan,
      patch: { provider: 'test-double', model: 'scripted' },
    }),
  );
  await tab.lifecycle.flush();
  return task.id;
}
/**
 * The calls an assignment needs before its first change (Phase 2.4): a one-step
 * plan listing `toolNames`, and beginning that step.
 */
export const planCalls = (toolNames: readonly string[]): ModelCall[] => [
  call('submit_plan', {
    objective: 'Do the assignment.',
    steps: [{ id: 's1', title: 'Do it', tools: [...toolNames] }],
  }),
  call('begin_step', { step_id: 's1' }),
];
/** A first action turn: plan (listing these calls' tools and `extra`), begin, then the calls. */
export const plannedWith = (extra: readonly string[], ...calls: ModelCall[]): ModelResponse =>
  tools(...planCalls([...new Set([...calls.map((item) => item.name), ...extra])]), ...calls);
/** A first action turn: plan (listing these calls' tools), begin, then the calls. */
export const planned = (...calls: ModelCall[]): ModelResponse => plannedWith([], ...calls);
export const moveTask = (taskId: string) =>
  call('propose_change_task_status', { taskId, status: 'in_progress', explanation: 'Starting.' });
export const latestRun = (tab: Tab) => present(tab.runs().at(-1));
