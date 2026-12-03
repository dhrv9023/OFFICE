import { useStore } from 'zustand';
import type { Run } from '@/domain/types';
import { runStore } from './internal/runStore';

/**
 * Read-only access to agent runs (Phase 2.3: their own store, separate from the
 * business workspace, so screens that show runs do not re-render on unrelated
 * business changes and vice versa). There is no setter: the run recorder writes.
 */
export function useRuns<T>(selector: (runs: readonly Run[]) => T): T {
  return useStore(runStore, (state) => selector(state.runs));
}

export function getRuns(): readonly Run[] {
  return runStore.getState().runs;
}

/** Subscribe outside React (the agent runtime). Returns an unsubscribe function. */
export function subscribeRuns(listener: () => void): () => void {
  return runStore.subscribe(() => {
    listener();
  });
}
