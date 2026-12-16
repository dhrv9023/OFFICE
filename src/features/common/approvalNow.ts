import { useEffect } from 'react';
import { isExpired } from '@/domain/rules/runs';
import type { ApprovalRequest } from '@/domain/types';
import { systemClock } from '@/services/clock';
import { useWorkspace } from '@/stores/workspace';
import { signalApprovalExpiry, useApprovalExpirySignal } from './expirySignal';
import { nextApprovalExpiry } from './workforceActivity';

/*
 * R7.7: one time for every screen that shows requests. Whether a request still waits is
 * the domain's question (`awaitsDecision`); this only gives it "now", as a value that
 * stays the same until a request really expires, so it can be used in memos.
 */

interface Reading {
  readonly approvals: readonly ApprovalRequest[];
  readonly now: string;
  /** The next expiry after `now` (null: none). Until then `now` answers the same. */
  readonly until: string | null;
}
let reading: Reading | null = null;

export function readApprovalNow(approvals: readonly ApprovalRequest[], now: string): string {
  if (
    reading?.approvals !== approvals ||
    now < reading.now ||
    (reading.until !== null && isExpired(reading.until, now))
  ) {
    reading = { approvals, now, until: nextApprovalExpiry(approvals, now) };
  }
  return reading.now;
}

/** The time to judge requests by; re-renders the caller when one expires. */
export function useApprovalNow(): string {
  const approvals = useWorkspace((state) => state.approvals);
  useApprovalExpirySignal();
  return readApprovalNow(approvals, systemClock.now());
}

/** The longest delay a browser timer takes; a later expiry is simply armed again. */
const MAX_DELAY_MS = 2 ** 31 - 1;

/**
 * Tells every screen when the next request expires, with one timer for the whole app set
 * to that moment: nothing runs in between, nothing runs when nothing waits, and no record
 * is written (the minute sweep still does that). The visible office's render loop notices
 * an expiry too (R7.4); this covers the pages that cover it.
 */
export function useApprovalExpiryTimer(): void {
  const approvals = useWorkspace((state) => state.approvals);
  const revision = useApprovalExpirySignal();
  useEffect(() => {
    const now = systemClock.now();
    const next = nextApprovalExpiry(approvals, now);
    if (next === null) return;
    const delay = Math.max(0, Date.parse(next) - Date.parse(now));
    const timer = setTimeout(signalApprovalExpiry, Math.min(delay, MAX_DELAY_MS));
    return () => {
      clearTimeout(timer);
    };
  }, [approvals, revision]);
}
