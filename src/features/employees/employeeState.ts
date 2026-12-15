import type { ApprovalId, EmployeeId, RunId } from '@/domain/ids';
import { deriveWorkload, openAssignmentsOf, assignmentStatus } from '@/domain/rules/coordination';
import type {
  ActivityReason,
  ActivityState,
  EmployeeActivity,
} from '@/domain/rules/employeeActivity';
import { classifyRunFailure, describeRunActivity } from '@/domain/rules/runInsight';
import { awaitsDecision } from '@/domain/rules/runs';
import { systemClock } from '@/services/clock';
import { shownActivity } from '@/features/common/workforceActivity';
import type { Run, WorkspaceState } from '@/domain/types';
import { agentReadiness } from '@/features/agents/readiness';
import { RUN_PHASE } from '@/features/agents/runPresentation';
import type { Tone } from '@/components/Badge';

/*
 * R5: what the employee card and profile say about a person. Everything here is
 * derived from records (runs, approvals, tasks, plans, meetings, access, AI
 * configuration); nothing is stored and nothing is scored.
 */

/* ───────────────────────── What they are doing now ───────────────────────── */

export type EmployeeNowKind =
  | 'failed'
  | 'waiting_for_approval'
  | 'blocked'
  | 'running'
  | 'suspended'
  | 'in_meeting'
  | 'assigned'
  | 'idle';

export interface EmployeeNow {
  readonly kind: EmployeeNowKind;
  readonly label: string;
  /** One line of detail (a run's phase, a task title), or null. */
  readonly detail: string | null;
  readonly tone: Tone;
  /**
   * True only while a real AI run of theirs is executing (R7.1 execution truth).
   * A task marked "in progress" is not work being done: it is shown as assigned.
   */
  readonly working: boolean;
  /** The run behind the state (executing, waiting, paused or failed), if any. */
  readonly runId: RunId | null;
  /** R7.3: the other things that apply (not the one shown), in plain words. */
  readonly also: readonly string[];
}

const STATE_KIND: Readonly<Record<ActivityState, EmployeeNowKind>> = {
  failed: 'failed',
  waiting_for_approval: 'waiting_for_approval',
  blocked: 'blocked',
  running: 'running',
  suspended: 'suspended',
  in_meeting: 'in_meeting',
  assigned: 'assigned',
  available: 'idle',
};

/** The words for a secondary reason (null: not worth a line, e.g. queued tasks). */
function alsoPhrase(reason: ActivityReason): string | null {
  switch (reason.kind) {
    case 'failed':
      return reason.seen ? 'an unresolved failed run (seen)' : 'a failed run';
    case 'waiting_for_approval':
      return reason.expired ? null : 'a request waiting for you';
    case 'blocked':
      return 'blocked work';
    case 'running':
      return 'an AI run in progress';
    case 'suspended':
      return 'AI access suspended';
    case 'in_meeting':
      return 'in a meeting';
    case 'assigned':
      return 'assigned work';
    case 'waiting_on_dependencies':
      return 'work waiting on an earlier assignment';
    case 'run_waiting':
    case 'queued':
      return null;
  }
}
/** Which reasons belong to the shown state (and are therefore not listed again). */
const SHOWN_BY: Readonly<Record<ActivityState, readonly ActivityReason['kind'][]>> = {
  failed: ['failed'],
  waiting_for_approval: ['waiting_for_approval'],
  blocked: ['blocked'],
  running: ['running'],
  suspended: ['suspended'],
  in_meeting: ['in_meeting'],
  assigned: ['assigned', 'run_waiting'],
  available: [],
};

/**
 * R5 card and profile line; R7.3: its state is the R7.1 rule's (the same as the
 * office marker and every list), with detail read from the records behind it.
 */
export function employeeNow(
  activity: EmployeeActivity | undefined,
  state: Pick<WorkspaceState, 'tasks' | 'meetings' | 'approvals' | 'executions' | 'plans'>,
  runs: readonly Run[],
): EmployeeNow {
  const shown = shownActivity(activity);
  const reasons = activity?.reasons ?? [];
  const working = activity?.execution.kind === 'executing';
  const first = <K extends ActivityReason['kind']>(
    kind: K,
    test: (reason: Extract<ActivityReason, { kind: K }>) => boolean = () => true,
  ) =>
    reasons.find(
      (reason): reason is Extract<ActivityReason, { kind: K }> =>
        reason.kind === kind && test(reason as Extract<ActivityReason, { kind: K }>),
    );
  const runOf = (id: RunId | null | undefined) =>
    id ? runs.find((run) => run.id === id) : undefined;
  const also = [
    ...new Set(
      reasons
        .filter((reason) => !SHOWN_BY[shown.state].includes(reason.kind))
        .map(alsoPhrase)
        .filter((phrase): phrase is string => phrase !== null),
    ),
  ];
  const base = { kind: STATE_KIND[shown.state], tone: shown.tone, working, also };

  switch (shown.state) {
    case 'failed': {
      const reason = first('failed', (item) => !item.seen);
      const run = runOf(reason?.runId);
      const failure = run ? classifyRunFailure(run, state.executions) : null;
      const task = reason?.taskId ? state.tasks[reason.taskId] : undefined;
      return {
        ...base,
        label: 'Run failed',
        detail: [failure?.label ?? 'The run did not finish', task?.title]
          .filter(Boolean)
          .join(' · '),
        runId: reason?.runId ?? null,
      };
    }
    case 'waiting_for_approval': {
      const reason = first('waiting_for_approval', (item) => !item.expired);
      const approval = state.approvals.find((item) => item.id === reason?.approvalId);
      return {
        ...base,
        label: 'Waiting for your approval',
        detail: approval?.summary ?? null,
        runId: reason?.runId ?? null,
      };
    }
    case 'blocked': {
      const reason = first('blocked');
      if (reason?.source === 'task') {
        const task = state.tasks[reason.taskId];
        return {
          ...base,
          label: 'Blocked task',
          detail: task
            ? task.blockedReason
              ? `${task.title} · ${task.blockedReason}`
              : task.title
            : null,
          runId: null,
        };
      }
      const plan = state.plans.find((item) => item.id === reason?.planId);
      const assignment = plan?.assignments.find((item) => item.id === reason?.assignmentId);
      return {
        ...base,
        label: 'Blocked assignment',
        detail: `${assignment?.title ?? 'An assignment'} · an earlier assignment failed or was cancelled`,
        runId: null,
      };
    }
    case 'running': {
      const reason = first('running');
      const run = runOf(reason?.runId);
      const described = run ? describeRunActivity(run) : null;
      const step = described?.currentStep ? ` · step “${described.currentStep.title}”` : '';
      return {
        ...base,
        label: 'Working now',
        detail: described ? `${RUN_PHASE[described.phase].label}${step}` : null,
        runId: reason?.runId ?? null,
      };
    }
    case 'suspended':
      return { ...base, label: 'Suspended', detail: 'AI access is suspended', runId: null };
    case 'in_meeting': {
      const reason = first('in_meeting');
      return {
        ...base,
        label: 'In a meeting',
        detail: reason ? (state.meetings[reason.meetingId]?.title ?? null) : null,
        runId: null,
      };
    }
    case 'assigned': {
      const reason = first('assigned');
      if (reason) {
        const task = state.tasks[reason.taskId];
        return {
          ...base,
          label: reason.taskStatus === 'in_review' ? 'Task in review' : 'Task in progress',
          detail: task ? `${task.title} · no AI run right now` : 'no AI run right now',
          runId: null,
        };
      }
      // A run exists but is paused (its request was decided; it has not resumed yet).
      const paused = first('run_waiting');
      return {
        ...base,
        label: 'Run paused',
        detail: 'Not executing: it continues once the runtime picks up your decision',
        runId: paused?.runId ?? null,
      };
    }
    case 'available': {
      const queued = reasons.filter((reason) => reason.kind === 'queued').length;
      const waiting = first('waiting_on_dependencies');
      return {
        ...base,
        label: waiting
          ? 'Waiting on earlier work'
          : queued > 0
            ? 'Not started yet'
            : 'No open work',
        detail: waiting
          ? (state.plans
              .find((item) => item.id === waiting.planId)
              ?.assignments.find((item) => item.id === waiting.assignmentId)?.title ?? null)
          : queued > 0
            ? `${String(queued)} task${queued === 1 ? '' : 's'} to do`
            : null,
        runId: null,
      };
    }
  }
}

/* ───────────────────────── Readiness ───────────────────────── */

/** What the founder can do about a readiness item (the UI decides how). */
export type ReadinessAction =
  | { readonly kind: 'access' }
  | { readonly kind: 'config' }
  | { readonly kind: 'provider-settings' }
  | { readonly kind: 'approval'; readonly approvalId: ApprovalId }
  | { readonly kind: 'run'; readonly runId: RunId }
  | { readonly kind: 'work' };

export interface ReadinessItem {
  readonly key: string;
  /** `blocker`: they cannot run until it is fixed. `note`: worth knowing first. */
  readonly level: 'blocker' | 'note';
  readonly text: string;
  readonly action: ReadinessAction | null;
  readonly actionLabel: string | null;
}

export interface Readiness {
  readonly verdict: 'ready' | 'ready_with_notes' | 'not_ready';
  readonly headline: string;
  readonly items: readonly ReadinessItem[];
}

/** The provider service as the browser sees it right now (not persisted). */
export interface ProviderServiceState {
  /** null while it is being checked. */
  readonly reachable: boolean | null;
  readonly message: string | null;
  /** The employee's provider needs a key the service does not hold. */
  readonly keyMissing: boolean;
}

/**
 * Whether an employee can receive AI work, and why not. A summary of existing
 * checks (`agentReadiness`, `deriveWorkload`, pending approvals, the provider
 * service); the runtime checks everything again when a run starts. It says
 * nothing about how good the results will be.
 */
export function employeeReadiness(
  employeeId: EmployeeId,
  state: WorkspaceState,
  runs: readonly Run[],
  today: string,
  registered: (providerId: string) => boolean,
  service: ProviderServiceState,
  /** ISO time: a request past its expiry is no longer waiting (R7.7). */
  now: string = systemClock.now(),
): Readiness {
  const items: ReadinessItem[] = [];
  const setup = agentReadiness(state, employeeId, registered);
  for (const issue of setup.issues) {
    items.push({
      key: `${issue.kind}:${issue.text}`,
      level: 'blocker',
      text: issue.text,
      action: { kind: issue.kind },
      actionLabel: issue.kind === 'access' ? 'Manage AI access' : 'Configure AI',
    });
  }
  const configured = setup.issues.every((issue) => issue.kind !== 'config');
  if (configured && service.reachable === false) {
    items.push({
      key: 'service',
      level: 'blocker',
      text: service.message ?? 'The provider service cannot be reached.',
      action: { kind: 'provider-settings' },
      actionLabel: 'Open AI provider settings',
    });
  } else if (configured && service.keyMissing) {
    items.push({
      key: 'key',
      level: 'blocker',
      text: 'No Gemini API key is configured in the provider service.',
      action: { kind: 'provider-settings' },
      actionLabel: 'Open AI provider settings',
    });
  }

  const workload = deriveWorkload(employeeId, state, runs, today, now);
  const pending = state.approvals.filter(
    (approval) => approval.requesterId === employeeId && awaitsDecision(approval, now),
  );
  const first = pending[0];
  if (first) {
    items.push({
      key: 'approvals',
      level: 'note',
      text:
        pending.length === 1
          ? 'One proposal of theirs is waiting for your decision.'
          : `${String(pending.length)} proposals of theirs are waiting for your decision.`,
      action: { kind: 'approval', approvalId: first.id },
      actionLabel: 'Review',
    });
  }
  if (workload.activeRun && workload.activeRun.status !== 'waiting_for_approval') {
    items.push({
      key: 'running',
      level: 'note',
      text: 'A run is in progress. They take one instruction at a time.',
      action: { kind: 'run', runId: workload.activeRun.id },
      actionLabel: 'Open the run',
    });
  }
  if (workload.openAssignments >= workload.capacity) {
    items.push({
      key: 'capacity',
      level: 'note',
      text: `At capacity: ${String(workload.openAssignments)} open assignments (limit ${String(workload.capacity)}).`,
      action: { kind: 'config' },
      actionLabel: 'Change the limit',
    });
  }
  const blockedAssignments = openAssignmentsOf(employeeId, state, runs).filter(
    ({ plan, assignment }) => assignmentStatus(plan, assignment, state, runs) === 'blocked',
  ).length;
  if (blockedAssignments > 0) {
    items.push({
      key: 'blocked-assignments',
      level: 'note',
      text: `${String(blockedAssignments)} assignment${blockedAssignments === 1 ? ' is' : 's are'} blocked by a failed or cancelled prerequisite.`,
      action: { kind: 'work' },
      actionLabel: 'See their work',
    });
  }
  if (workload.blockedTasks > 0) {
    items.push({
      key: 'blocked-tasks',
      level: 'note',
      text: `${String(workload.blockedTasks)} of their tasks ${workload.blockedTasks === 1 ? 'is' : 'are'} blocked.`,
      action: { kind: 'work' },
      actionLabel: 'See their work',
    });
  }

  const blockers = items.filter((item) => item.level === 'blocker').length;
  const verdict = blockers > 0 ? 'not_ready' : items.length > 0 ? 'ready_with_notes' : 'ready';
  return {
    verdict,
    headline:
      verdict === 'not_ready'
        ? 'Cannot receive AI work yet'
        : verdict === 'ready_with_notes'
          ? 'Can receive work, with things to know'
          : 'Ready to receive work',
    items,
  };
}
