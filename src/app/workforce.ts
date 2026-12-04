import { commands } from '@/commands';
import { USER_ACTOR, type Notification } from '@/domain/types';
import { createWorkforceDriver } from '@/runtime/workforceDriver';
import { systemClock } from '@/services/clock';
import { getRuns, subscribeRuns } from '@/stores/runs';
import { getWorkspace, subscribeWorkspace } from '@/stores/workspace';
import { agentRuntime } from './agentRuntime';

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

let started = false;

export function startWorkforceServices(): () => void {
  if (started) return () => undefined;
  started = true;
  let scheduled = false;
  const tick = () => {
    if (scheduled) return;
    scheduled = true;
    // One pass per burst of changes.
    setTimeout(() => {
      scheduled = false;
      void workforceDriver.drive();
      for (const notification of workforceDriver.notify()) alertDesktop(notification);
    }, 50);
  };
  const stopWorkspace = subscribeWorkspace(() => {
    workforceDriver.reset();
    tick();
  });
  const stopRuns = subscribeRuns(tick);
  const timer = setInterval(tick, 60_000);
  tick();
  return () => {
    stopWorkspace();
    stopRuns();
    clearInterval(timer);
    started = false;
  };
}
