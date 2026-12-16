import { commands, workspaceLifecycle } from '@/commands';
import type { EmployeeId, ProjectId } from '@/domain/ids';
import { deriveWorkload, validatePlan } from '@/domain/rules/coordination';
import { USER_ACTOR, type CoordinationPlan, type Notification } from '@/domain/types';
import { proposeAssignments } from '@/runtime/coordinator';
import { createWorkforceDriver } from '@/runtime/workforceDriver';
import { systemClock } from '@/services/clock';
import { getAppStatus, subscribeAppStatus } from '@/stores/appStatus';
import { getRuns, subscribeRuns } from '@/stores/runs';
import { getWorkspace, subscribeWorkspace } from '@/stores/workspace';
import { agentRuntime, providers } from './agentRuntime';
import { createLeadership } from './workforceLeadership';

/*
 * Coordinated work in the running app (Phase 2.7): the driver starts launched
 * plans' ready assignments; the notifier raises real events once. Both run in
 * every tab: the runtime refuses a second run per assignment and the notify
 * command refuses a second notification per key, so tabs cannot duplicate.
 * Desktop alerts are optional and need the browser's permission.
 */

const DESKTOP_KEY = 'project-hq:desktop-alerts';

export function desktopAlertsEnabled(): boolean {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    window.Notification.permission === 'granted' &&
    localStorage.getItem(DESKTOP_KEY) === 'on'
  );
}

/** Asks the browser (once); returns whether alerts are now on. */
export async function enableDesktopAlerts(): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  const permission =
    window.Notification.permission === 'default'
      ? await window.Notification.requestPermission()
      : window.Notification.permission;
  if (permission !== 'granted') return false;
  localStorage.setItem(DESKTOP_KEY, 'on');
  return true;
}

export function disableDesktopAlerts(): void {
  localStorage.removeItem(DESKTOP_KEY);
}

function alertDesktop(notification: Notification): void {
  if (!desktopAlertsEnabled() || !document.hidden) return;
  try {
    new window.Notification(notification.title, {
      body: notification.message,
      tag: notification.key ?? notification.id,
    });
  } catch {
    // Some browsers allow notifications only from a service worker; the centre still has it.
  }
}

export const workforceDriver = createWorkforceDriver({
  state: getWorkspace,
  runs: getRuns,
  today: () => systemClock.now().slice(0, 10),
  start: (employeeId, instruction, options) => agentRuntime.start(employeeId, instruction, options),
  notify: (input) => commands.notify(USER_ACTOR, input),
});

/**
 * One tab at a time runs the driver and the notifier (Phase 2.7): every tab
 * would see the same events at the same moment, and two tabs writing the same
 * notification together would make one tab's save conflict (Phase 2.2 refuses
 * to overwrite another tab's write). The tab holding the Web Lock leads; when it
 * closes, the next waiting tab takes over. Without Web Locks (one tab), it leads.
 *
 * R1.1: the election lives in workforceLeadership.ts. A tab gives up leadership
 * while its page is frozen or cached (it would otherwise hold the lock forever),
 * and while it cannot save (it could neither start work nor record notifications).
 */
const LEADER_LOCK = 'project-hq:workforce-leader';
/** How often the leader re-checks without any change (missed wake-ups, retries). */
const PERIODIC_PASS_MS = 30_000;

/** Why this tab may not lead now: the runtime's own "can we save?" rule, explained. */
function cannotLeadReason(): string | null {
  const { phase, operation, save, runSave, runStore } = getAppStatus();
  if (phase.status !== 'ready') return 'The workspace is not loaded.';
  if (phase.storage !== 'persistent') return 'This workspace is not being saved.';
  if (operation !== null) return 'The workspace is being replaced.';
  if (save.state === 'error') return 'This tab cannot save its changes.';
  if (runStore.state !== 'ready' || runSave.state === 'error') {
    return 'This tab cannot save AI employee runs.';
  }
  return null;
}

const leadership = createLeadership({
  locks: typeof navigator !== 'undefined' && 'locks' in navigator ? navigator.locks : null,
  lockName: LEADER_LOCK,
  ineligibleReason: cannotLeadReason,
  onEligibilityChange: (listener) => {
    let last = cannotLeadReason();
    return subscribeAppStatus(() => {
      const next = cannotLeadReason();
      if (next === last) return;
      last = next;
      listener();
    });
  },
  lifecycle: typeof window === 'undefined' ? [] : [window, document],
  run: runWorkforceServices,
  now: () => Date.now(),
  onError: (error) => {
    console.warn('Workforce leadership failed', error);
  },
});

/** Whether this tab runs the workforce services, and why not (observable; R1.1). */
export const workforceLeadership = {
  status: () => leadership.status(),
  subscribe: (listener: Parameters<typeof leadership.subscribe>[0]) =>
    leadership.subscribe(listener),
};

export function startWorkforceServices(): () => void {
  return leadership.start();
}

/**
 * R1.1: the leader writes in the background (notifications, assignment starts),
 * so it waits until the workspace has been quiet for a moment before a pass, and
 * catches up with the copy on disk first. A founder's burst in another tab (create
 * an objective, then launch it) then lands before the leader writes, instead of
 * racing it into a revision conflict. A steady stream of changes cannot postpone a
 * pass for longer than MAX_DEFER_MS.
 */
const QUIET_MS = 300;
const MAX_DEFER_MS = 2_000;

/** The leader's services: one driver and notifier pass per quiet burst of changes. */
function runWorkforceServices(): () => void {
  let stopped = false;
  /** Read through a function: `stop()` may run while a pass awaits. */
  const isStopped = () => stopped;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let firstRequestAt: number | null = null;
  let running = false;
  let again = false;

  const pass = async () => {
    timer = null;
    firstRequestAt = null;
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      // Start from the newest saved copy (no-op when current; refused if this tab
      // has unsaved changes, which the autosaver is writing).
      await workspaceLifecycle.syncFromDisk();
      if (isStopped()) return;
      void workforceDriver.drive();
      for (const notification of workforceDriver.notify()) alertDesktop(notification);
    } finally {
      running = false;
      if (again && !isStopped()) {
        again = false;
        schedule();
      }
    }
  };
  const schedule = () => {
    if (stopped) return;
    const now = Date.now();
    firstRequestAt ??= now;
    if (timer !== null) clearTimeout(timer);
    const wait = Math.max(0, Math.min(QUIET_MS, firstRequestAt + MAX_DEFER_MS - now));
    timer = setTimeout(() => {
      void pass();
    }, wait);
  };
  const stopWorkspace = subscribeWorkspace(() => {
    workforceDriver.reset();
    schedule();
  });
  const stopRuns = subscribeRuns(schedule);
  const interval = setInterval(schedule, PERIODIC_PASS_MS);
  schedule();
  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    stopWorkspace();
    stopRuns();
    clearInterval(interval);
  };
}

/* ───────────────────────── Drafting with the coordinator ───────────────────────── */

export interface CoordinatorDraftInput {
  readonly objective: string;
  readonly instructions: string;
  readonly projectId: ProjectId | null;
  /** Whose AI configuration drafts (provider and model); it gets no tools or workspace access. */
  readonly coordinatorId: EmployeeId;
  /** Employees the founder chose to consider (all, a department, or picked people). */
  readonly candidateIds: readonly EmployeeId[];
}

export type CoordinatorDraftResult =
  | { readonly ok: true; readonly plan: CoordinationPlan; readonly rationale: string }
  | { readonly ok: false; readonly reason: string };

/**
 * Asks the coordinator for a draft and saves it as a DRAFT plan (nothing is
 * assigned or started). The proposal is validated twice: by the coordinator
 * module (schema, roster) and by createPlan (domain rules).
 */
export async function draftWithCoordinator(
  input: CoordinatorDraftInput,
): Promise<CoordinatorDraftResult> {
  const state = getWorkspace();
  const config = state.agentConfigs[input.coordinatorId];
  const provider = config?.provider ? providers.get(config.provider) : undefined;
  if (!config || !provider || config.model === '') {
    return { ok: false, reason: 'The chosen coordinator has no AI model configured.' };
  }
  const today = systemClock.now().slice(0, 10);
  const runs = getRuns();
  const roster = input.candidateIds.flatMap((employeeId) => {
    const employee = state.employees[employeeId];
    if (!employee) return [];
    const brief = state.agentConfigs[employeeId];
    const workload = deriveWorkload(employeeId, state, runs, today, systemClock.now());
    return [
      {
        employeeId,
        name: employee.name,
        role: employee.role,
        department: state.departments[employee.departmentId]?.name ?? '',
        responsibilities: brief?.responsibilities ?? [],
        objective: brief?.objective ?? '',
        workload: `${workload.state}: ${workload.reasons.join(' ')}`,
        ready:
          state.accessProfiles[employeeId]?.status === 'active' &&
          Boolean(brief?.provider) &&
          brief?.model !== '',
      },
    ];
  });
  if (roster.length === 0)
    return { ok: false, reason: 'Choose at least one employee to consider.' };
  const project = input.projectId ? state.projects[input.projectId] : undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, 120_000);
  try {
    const result = await proposeAssignments(
      provider,
      config.model,
      {
        objective: input.objective,
        instructions: input.instructions,
        project: project ? { name: project.name, description: project.description } : null,
        roster,
        validate: (assignments) =>
          validatePlan(
            {
              objective: input.objective,
              instructions: input.instructions,
              projectId: input.projectId,
              assignments: assignments.map((item) => ({
                id: item.id,
                title: item.title,
                instructions: item.instructions ?? '',
                employeeId: item.employeeId,
                departmentId: state.employees[item.employeeId]?.departmentId ?? 'dept_unknown',
                priority: item.priority ?? 'medium',
                deadline: null,
                dependsOn: item.dependsOn ?? [],
                taskId: null,
              })),
            },
            state,
          ).map((problem) => problem.message),
      },
      controller.signal,
    );
    if (!result.ok) return { ok: false, reason: result.reason };
    const saved = commands.createPlan(USER_ACTOR, {
      objective: input.objective,
      instructions: input.instructions,
      projectId: input.projectId,
      assignments: result.assignments,
      author: {
        kind: 'coordinator',
        employeeId: input.coordinatorId,
        providerId: provider.id,
        model: config.model,
      },
    });
    if (!saved.ok) return { ok: false, reason: saved.error.message };
    return { ok: true, plan: saved.value, rationale: result.rationale };
  } finally {
    clearTimeout(timer);
  }
}
