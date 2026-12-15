import { useSyncExternalStore } from 'react';

/*
 * Route presentation (R2). Every route declares, in its React Router `handle`,
 * how it appears above the persistent office:
 *  - `null`:   no sheet; the office itself is the page (/office);
 *  - `'side'`: a SideSheet beside the office (the office stays visible and live);
 *  - `'full'`: a FullSheet covering the office (the office is paused and inert).
 * URLs and page content are unchanged; only where the page is drawn changes.
 */
export type SheetKind = 'side' | 'full';

export interface RouteSheet {
  readonly sheet: SheetKind | null;
  /** Accessible name of the sheet. */
  readonly label: string;
  /**
   * R4: the list this page belongs to (a run under Runs), shown as a link in the
   * sheet's header. Replaces the retired top bar's breadcrumb.
   */
  readonly parent?: { readonly path: string; readonly label: string };
}

export const sheet = (
  kind: SheetKind | null,
  label: string,
  parent?: RouteSheet['parent'],
): RouteSheet => ({ sheet: kind, label, ...(parent ? { parent } : {}) });

/** Below this width a side sheet takes the whole width, so it covers the office. */
const WIDE_QUERY = '(min-width: 640px)';

function subscribe(onChange: () => void): () => void {
  if (typeof matchMedia !== 'function') return () => undefined;
  const media = matchMedia(WIDE_QUERY);
  media.addEventListener('change', onChange);
  return () => {
    media.removeEventListener('change', onChange);
  };
}

const wide = () => typeof matchMedia !== 'function' || matchMedia(WIDE_QUERY).matches;

/** Whether side sheets leave part of the office visible at this viewport width. */
export function useSideSheetBeside(): boolean {
  return useSyncExternalStore(subscribe, wide, () => true);
}

/** How the office appears under the current route. */
export type OfficeMode = 'shown' | 'beside' | 'covered';

export function officeModeFor(kind: SheetKind | null, sideBeside: boolean): OfficeMode {
  if (kind === null) return 'shown';
  if (kind === 'side' && sideBeside) return 'beside';
  return 'covered';
}
