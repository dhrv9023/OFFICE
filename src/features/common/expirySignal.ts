import { useSyncExternalStore } from 'react';

/*
 * R7.4 (gate A): "a waiting request has just expired", as a nudge to re-render.
 *
 * Everything that shows approvals derives them from the records and the current
 * time (`isExpired`, the rule that also refuses a late decision), but time
 * passing changes no record, so nothing re-rendered until the runtime's minute
 * sweep. The office's own render loop, which runs whenever the office is
 * visible, notices that the view model it was given has passed its `validUntil`
 * and reports it once; that arrives here. It carries no data and decides
 * nothing: subscribers simply derive again. No timer, no polling, no record
 * written. While the office is covered (its loop is stopped) a page derives at
 * its next render, or when the sweep records the expiry, as in R7.3.
 */
let revision = 0;
const listeners = new Set<() => void>();

export function signalApprovalExpiry(): void {
  revision += 1;
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const read = () => revision;

/** Re-renders the caller when a waiting request expires while the office is visible. */
export function useApprovalExpirySignal(): number {
  return useSyncExternalStore(subscribe, read, read);
}
