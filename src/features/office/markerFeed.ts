import { sameMarkers, type MarkerSnapshot } from '@/bridge/markerGeometry';

/**
 * R7.4: the latest marker report of the running office, for the attention overlay
 * alone (useSyncExternalStore), so the office page and shell never render for it. A
 * report that says the same as the last one is dropped. Cleared when the game goes,
 * so nothing is ever placed from a previous scene's coordinates.
 */
export interface MarkerFeed {
  readonly read: () => MarkerSnapshot | null;
  readonly subscribe: (listener: () => void) => () => void;
  readonly report: (snapshot: MarkerSnapshot) => void;
  readonly clear: () => void;
}

export function createMarkerFeed(): MarkerFeed {
  let current: MarkerSnapshot | null = null;
  const listeners = new Set<() => void>();
  const set = (next: MarkerSnapshot | null) => {
    if (next === current) return;
    current = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    read: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    report: (snapshot) => {
      if (current && sameMarkers(current, snapshot)) return;
      set(snapshot);
    },
    clear: () => {
      set(null);
    },
  };
}
