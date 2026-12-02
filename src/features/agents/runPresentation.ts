import type { Tone } from '@/components/Badge';
import type { RunStatus, RunStepKind, RunStepStatus } from '@/domain/types';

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
