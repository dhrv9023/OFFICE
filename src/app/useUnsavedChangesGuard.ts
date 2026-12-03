import { useEffect } from 'react';
import { getAppStatus, type AppState } from '@/stores/appStatus';

/**
 * Asks the browser to confirm leaving the page while changes are not on disk:
 * a save (of the workspace or of agent runs) is in flight, the last one failed,
 * or storage is unavailable. Never
 * prompts when everything is saved.
 */
export function useUnsavedChangesGuard(read: () => AppState = getAppStatus): void {
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const { phase, save, runSave } = read();
      const temporary = phase.status === 'ready' && phase.storage === 'memory';
      const pending = (status: AppState['save']) =>
        status.state === 'saving' || status.state === 'error';
      // Phase 2.3: agent runs are saved separately; they count as unsaved changes too.
      if (pending(save) || pending(runSave) || temporary) {
        event.preventDefault();
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [read]);
}
