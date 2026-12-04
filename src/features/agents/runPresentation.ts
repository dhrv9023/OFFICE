import type { Tone } from '@/components/Badge';
import type {
  DeliverableStatus,
  PlanStepStatus,
  RunStatus,
  RunStepKind,
  RunStepStatus,
} from '@/domain/types';
import type { PlanStatus } from '@/domain/rules/plans';
import type { RunPhase } from '@/domain/rules/runInsight';

/** How run states are shown: always written out, never colour alone. */
export const RUN_STATUS: Record<RunStatus, { label: string; tone: Tone; live: boolean }> = {
  preparing: { label: 'Preparing', tone: 'info', live: true },
  running: { label: 'Working', tone: 'accent', live: true },
  waiting_for_approval: { label: 'Waiting for your approval', tone: 'warning', live: true },
  completed: { label: 'Completed', tone: 'success', live: false },
  failed: { label: 'Failed', tone: 'danger', live: false },
  cancelled: { label: 'Cancelled', tone: 'neutral', live: false },
  timed_out: { label: 'Timed out', tone: 'warning', live: false },
};

export const STEP_KIND: Record<RunStepKind, string> = {
  read: 'Read',
  action: 'Proposed',
  reply: 'Replied',
  note: 'Note',
};

export const STEP_STATUS: Record<RunStepStatus, { label: string; tone: Tone }> = {
  ok: { label: 'Read', tone: 'neutral' },
  refused: { label: 'Refused', tone: 'danger' },
  awaiting_approval: { label: 'Waiting for you', tone: 'warning' },
  succeeded: { label: 'Succeeded', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  denied: { label: 'Denied', tone: 'danger' },
  rejected: { label: 'Rejected', tone: 'warning' },
  cancelled: { label: 'Withdrawn', tone: 'neutral' },
  expired: { label: 'Expired', tone: 'neutral' },
};

/** Plan step states (Phase 2.4), written out. */
export const PLAN_STEP_STATUS: Record<PlanStepStatus, { label: string; tone: Tone }> = {
  pending: { label: 'Waiting on earlier steps', tone: 'neutral' },
  ready: { label: 'Ready', tone: 'info' },
  running: { label: 'In progress', tone: 'accent' },
  awaiting_approval: { label: 'Waiting for you', tone: 'warning' },
  completed: { label: 'Completed', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  skipped: { label: 'Skipped', tone: 'neutral' },
  cancelled: { label: 'Not done', tone: 'neutral' },
};

export const PLAN_STATUS: Record<PlanStatus, { label: string; tone: Tone }> = {
  in_progress: { label: 'In progress', tone: 'accent' },
  waiting_for_approval: { label: 'Waiting for you', tone: 'warning' },
  completed: { label: 'Completed', tone: 'success' },
  partially_completed: { label: 'Partly done', tone: 'warning' },
  failed: { label: 'Failed', tone: 'danger' },
  cancelled: { label: 'Not done', tone: 'neutral' },
};

export const DELIVERABLE_STATUS: Record<DeliverableStatus, { label: string; tone: Tone }> = {
  completed: { label: 'Completed', tone: 'success' },
  partially_completed: { label: 'Partially completed', tone: 'warning' },
  failed: { label: 'Not achieved', tone: 'danger' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  waiting_for_approval: { label: 'Blocked: waiting for your decision', tone: 'warning' },
};

/** Tool names as the founder reads them. */
export function toolLabel(name: string): string {
  const known: Record<string, string> = {
    read_my_profile: 'Own profile',
    read_my_tasks: 'Own tasks',
    read_task: 'A task',
    read_task_dependencies: 'Task dependencies',
    list_projects: 'Projects',
    read_project: 'A project',
    list_project_tasks: 'A project’s tasks',
    read_project_activity: 'A project’s history',
    updateProject: 'Update a project',
    submit_plan: 'Plan',
    begin_step: 'Begin step',
    complete_step: 'Complete step',
    fail_step: 'Fail step',
    skip_step: 'Skip step',
    submit_report: 'Report',
    limit: 'Limit reached',
    propose_create_task: 'Create a task',
    propose_update_task: 'Edit a task',
    propose_change_task_status: 'Move a task',
    propose_assign_task: 'Assign a task',
    propose_delete_task: 'Delete a task',
    propose_update_project: 'Update a project',
    list_employees: 'Colleagues',
    read_employee: 'A colleague',
    read_meetings: 'Meetings',
    read_messages: 'Messages',
    createTask: 'Create a task',
    updateTask: 'Edit a task',
    changeTaskStatus: 'Move a task',
    assignTask: 'Assign a task',
    deleteTask: 'Delete a task',
    sendMessage: 'Message to you',
    approval: 'Your decision',
    withdraw: 'Withdrawn',
    iteration_limit: 'Iteration limit',
    max_tokens: 'Output limit',
    provider_retry: 'Provider busy',
    empty_reply: 'Empty reply',
  };
  return known[name] ?? name.replaceAll('_', ' ');
}

export function formatTokens(count: number): string {
  return count >= 10_000 ? `${String(Math.round(count / 1000))}k` : count.toLocaleString('en-US');
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${String(ms)} ms`;
  const seconds = Math.round(ms / 1000);
  return seconds < 60
    ? `${String(seconds)} s`
    : `${String(Math.floor(seconds / 60))} min ${String(seconds % 60)} s`;
}

/** What a run is doing (Phase 2.6), derived by describeRunActivity; always written out. */
export const RUN_PHASE: Record<RunPhase, { label: string; tone: Tone }> = {
  starting: { label: 'Starting', tone: 'info' },
  planning: { label: 'Reading and planning', tone: 'accent' },
  executing: { label: 'Executing its plan', tone: 'accent' },
  working: { label: 'Working on your message', tone: 'accent' },
  waiting_for_approval: { label: 'Waiting for your approval', tone: 'warning' },
  waiting_for_provider: { label: 'Waiting for the provider', tone: 'warning' },
  recovering: { label: 'Recovering from an empty reply', tone: 'warning' },
  completed: { label: 'Completed', tone: 'success' },
  partially_completed: { label: 'Partially completed', tone: 'warning' },
  failed: { label: 'Failed', tone: 'danger' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  timed_out: { label: 'Timed out', tone: 'warning' },
};
