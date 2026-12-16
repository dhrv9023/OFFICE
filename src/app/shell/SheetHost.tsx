import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft } from 'lucide-react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { isModalOpen } from '@/components/overlay';
import { FullSheet, SideSheet } from '@/components/Sheet';
import { ROUTES } from '../navigation';
import type { RouteSheet } from '../sheets';

/**
 * Shows the current route's page in its sheet above the office (R2), and owns
 * focus across in-app route changes (a fresh page load leaves focus alone):
 *  - when a sheet opens or its page changes, focus moves into the sheet, and the
 *    element outside it that had focus (a navigation link, an office button) is
 *    remembered;
 *  - when the sheet closes (close button, Escape, browser back, a link to the
 *    office), focus returns to that element if it still exists and can take
 *    focus, otherwise to the office.
 * Each page has its own error boundary (reset on navigation): a failing page
 * never takes down the office or the rest of the shell.
 */
export function SheetHost({
  route,
  onCoverLeft,
}: {
  route: RouteSheet;
  /** Left edge of a side sheet in viewport pixels, or null when there is none. */
  onCoverLeft: (left: number | null) => void;
}) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const hadSheet = useRef(false);
  /**
   * The page loaded with: focus is left alone until the first in-app navigation,
   * so a fresh load starts at the top of the document (skip link first), as on
   * any page; only opening a page from within the app moves focus into it.
   */
  const loadedAt = useRef(pathname);
  const navigated = useRef(false);
  const kind = route.sheet;

  const close = useCallback(() => {
    void navigate(ROUTES.office);
  }, [navigate]);

  // Focus: into the sheet on every page change; back out when it closes.
  useEffect(() => {
    if (!navigated.current) {
      if (pathname === loadedAt.current) {
        hadSheet.current = kind !== null;
        return;
      }
      navigated.current = true;
    }
    if (kind === null) {
      if (hadSheet.current) {
        hadSheet.current = false;
        const target = returnTo.current;
        returnTo.current = null;
        if (target?.isConnected && !target.closest('[inert]')) {
          target.focus({ preventScroll: true });
        } else {
          document
            .querySelector<HTMLElement>('[aria-label="Virtual office"]')
            ?.focus({ preventScroll: true });
        }
      }
      return;
    }
    hadSheet.current = true;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      !panel?.contains(active) &&
      !active.closest('[inert]')
    ) {
      returnTo.current = active;
    }
    // R5: a modal opened by the same navigation (a task link) keeps the focus.
    if (!isModalOpen()) panel?.focus({ preventScroll: true });
  }, [kind, pathname, panel]);

  // The office keeps the founder in the part a side sheet leaves visible.
  useEffect(() => {
    if (kind !== 'side' || !panel) {
      onCoverLeft(null);
      return;
    }
    const report = () => {
      onCoverLeft(panel.getBoundingClientRect().left);
    };
    report();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(report);
    observer.observe(panel);
    window.addEventListener('resize', report);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', report);
    };
  }, [kind, panel, onCoverLeft]);

  const page: ReactNode = (
    <ErrorBoundary key={pathname} title="This page hit a problem">
      <Outlet />
    </ErrorBoundary>
  );

  if (kind === null) return page;
  const Sheet = kind === 'side' ? SideSheet : FullSheet;
  return (
    <Sheet
      key={kind}
      label={route.label}
      onClose={close}
      panelRef={setPanel}
      pageKey={pathname}
      start={
        route.parent ? (
          <Link
            to={route.parent.path}
            className="inline-flex h-8 items-center gap-1 rounded-md pr-2 text-sm font-medium text-muted transition-colors hover:text-content focus-visible:outline-2 focus-visible:outline-focus"
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
            {route.parent.label}
          </Link>
        ) : null
      }
    >
      {page}
    </Sheet>
  );
}
