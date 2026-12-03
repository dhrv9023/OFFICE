import { createStore, type StoreApi } from 'zustand/vanilla';
import type { Run } from '@/domain/types';

/**
 * INTERNAL — this tab's view of the agent run store (Phase 2.3), oldest first.
 *
 * Not a second source of truth: the IndexedDB run store is authoritative. This
 * holds what this tab loaded from it or wrote to it, and is written only by the
 * run recorder (validated, lifecycle-checked) and by the workspace lifecycle when
 * it reads newer copies from disk. Writes reach disk through the run persister,
 * version-checked per run. Only `commands/` may import this module; everything
 * else reads through `stores/runs.ts`.
 */
export type RunStore = StoreApi<{ readonly runs: readonly Run[] }>;

export function createRunStore(initial: readonly Run[] = []): RunStore {
  return createStore<{ readonly runs: readonly Run[] }>()(() => ({ runs: initial }));
}

export const runStore: RunStore = createRunStore();
