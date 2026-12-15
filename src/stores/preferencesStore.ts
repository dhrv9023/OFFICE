import { create } from 'zustand';
import {
  loadSeenFailedRuns,
  loadSidebarCollapsed,
  loadThemePreference,
  saveSeenFailedRuns,
  saveSidebarCollapsed,
  saveThemePreference,
  type ThemePreference,
} from '@/services/preferences';

export type { ResolvedTheme, ThemePreference } from '@/services/preferences';

/** Interface preferences. UI may write this store directly; it holds no business data. */
export interface PreferencesState {
  readonly theme: ThemePreference;
  readonly sidebarCollapsed: boolean;
  readonly setTheme: (theme: ThemePreference) => void;
  readonly setSidebarCollapsed: (collapsed: boolean) => void;
  /** R4: failed runs marked as seen in "Needs you" (never changes the run). */
  readonly seenFailedRuns: readonly string[];
  readonly markFailedRunSeen: (runId: string) => void;
}

export const usePreferences = create<PreferencesState>()((set) => ({
  theme: loadThemePreference(),
  sidebarCollapsed: loadSidebarCollapsed(),
  setTheme: (theme) => {
    saveThemePreference(theme);
    set({ theme });
  },
  setSidebarCollapsed: (sidebarCollapsed) => {
    saveSidebarCollapsed(sidebarCollapsed);
    set({ sidebarCollapsed });
  },
  seenFailedRuns: loadSeenFailedRuns(),
  markFailedRunSeen: (runId) => {
    set((state) => {
      if (state.seenFailedRuns.includes(runId)) return state;
      const seenFailedRuns = [...state.seenFailedRuns, runId];
      saveSeenFailedRuns(seenFailedRuns);
      return { seenFailedRuns };
    });
  },
}));
