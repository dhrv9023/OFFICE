import type { Tone } from '@/components/Badge';
import type { AssignmentStatus, WorkloadState } from '@/domain/rules/coordination';
import type { PlanStatus } from '@/domain/types';

/** Workload states (Phase 2.7), always written out. */
export const WORKLOAD: Record<WorkloadState, { label: string; tone: Tone }> = {
  available: { label: 'Available', tone: 'success' },
  busy: { label: 'Busy', tone: 'accent' },
  at_capacity: { label: 'At capacity', tone: 'warning' },
  waiting: { label: 'Waiting for you', tone: 'warning' },
  blocked: { label: 'Blocked', tone: 'danger' },
  unavailable: { label: 'Unavailable', tone: 'neutral' },
};

export const ASSIGNMENT_STATUS: Record<AssignmentStatus, { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  waiting_on_dependencies: { label: 'Waiting on earlier work', tone: 'neutral' },
  ready: { label: 'Ready to start', tone: 'info' },
  running: { label: 'In progress', tone: 'accent' },
  waiting_for_approval: { label: 'Waiting for your approval', tone: 'warning' },
  completed: { label: 'Completed', tone: 'success' },
  failed: { label: 'Needs you', tone: 'danger' },
  blocked: { label: 'Blocked', tone: 'danger' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
};

export const PLAN_STATUS: Record<PlanStatus, { label: string; tone: Tone }> = {
  draft: { label: 'Draft — not launched', tone: 'neutral' },
  launched: { label: 'Launched', tone: 'accent' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  closed: { label: 'Closed', tone: 'success' },
};
