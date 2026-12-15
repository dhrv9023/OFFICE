import type { OfficeEmployee } from '@/bridge/officeViewModel';

/*
 * R7.2: what an employee sprite shows, from the view model only. Pure, so it is
 * tested without Phaser; the sprite just applies it. Nothing here interprets
 * records: `activity` already comes from the R7.1 rule.
 */

/** One marker per employee; null shows none. Each maps to one texture. */
export type BubbleKind =
  | 'failed'
  | 'waiting_for_approval'
  | 'blocked'
  | 'working'
  | 'suspended'
  | 'meeting'
  | 'assigned'
  | null;

export interface EmployeeVisual {
  readonly bubble: BubbleKind;
  /** The typing animation: only while an AI run of theirs actually executes, at their desk. */
  readonly typing: boolean;
  /** A single attention pulse on entering this state (the approval hourglass only). */
  readonly pulseOnEntry: boolean;
}

const BUBBLE: Readonly<Record<NonNullable<OfficeEmployee['activity']['indicator']>, BubbleKind>> = {
  failed: 'failed',
  waiting_for_approval: 'waiting_for_approval',
  blocked: 'blocked',
  running: 'working',
  suspended: 'suspended',
  in_meeting: 'meeting',
  assigned: 'assigned',
};

export function employeeVisual(
  employee: Pick<OfficeEmployee, 'activity' | 'presence'>,
): EmployeeVisual {
  const { indicator, executing } = employee.activity;
  const bubble = indicator === null ? null : BUBBLE[indicator];
  return {
    bubble,
    // Real execution, and nothing else (not a task label); in a meeting they sit and listen.
    typing: executing && employee.presence === 'at_desk',
    pulseOnEntry: bubble === 'waiting_for_approval',
  };
}
