import { LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import { useMatches } from 'react-router';
import { ModalNoticeContext } from '@/components/modalNoticeContext';
import { Toaster } from '@/components/toast/Toaster';
import { useApprovalExpiryTimer } from '@/features/common/approvalNow';
import { TaskDetailsDrawer } from '@/features/tasks/TaskDetailsDrawer';
import { BlockTaskDialog } from '@/features/tasks/BlockTaskDialog';
import { useUnsavedChangesGuard } from './useUnsavedChangesGuard';
import { useAppStatus } from '@/stores/appStatus';
import { SaveStatusBanner } from './SaveStatusBanner';
import { officeModeFor, useSideSheetBeside, type RouteSheet } from './sheets';
import { OfficeHost } from './shell/OfficeHost';
import { SheetHost } from './shell/SheetHost';
import { HudBar, type HudPanelId } from './shell/Hud';
import { LaunchNotice } from './shell/LaunchNotice';
import { PendingApprovalsNotice } from './shell/PendingApprovalsNotice';

/** A route without a declared presentation (should not happen) is shown as a full sheet. */
const FALLBACK: RouteSheet = { sheet: 'full', label: 'Page' };

/**
 * Persistent application frame. R4: the HUD row (Company, People, Work, Needs
 * you) above the main area, which holds the persistent office (R2) with the
 * routed page shown above it in a sheet. The HUD is outside the area sheets
 * cover, so it stays reachable in every state. The sidebar, the navigation
 * drawer and the top bar were retired (docs/R4_FEATURE_PARITY_CHECKLIST.md).
 */
export function AppShell() {
  useUnsavedChangesGuard();
  const [hudPanel, setHudPanel] = useState<HudPanelId | null>(null);
  const matches = useMatches();
  const route = (matches.at(-1)?.handle as RouteSheet | undefined) ?? FALLBACK;
  const mode = officeModeFor(route.sheet, useSideSheetBeside());
  const [coverLeft, setCoverLeft] = useState<number | null>(null);

  return (
    <ModalNoticeContext.Provider value={PendingApprovalsNotice}>
      <div className="flex h-full flex-col bg-canvas">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[70] focus:rounded-lg focus:bg-accent focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-accent-contrast"
        >
          Skip to content
        </a>

        <HudBar open={hudPanel} onOpenChange={setHudPanel} />

        {/* The office and its sheets: one surface, inset from the frame on desktop. */}
        <div className="flex min-h-0 flex-1 flex-col pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] lg:px-2 lg:pb-2">
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface lg:rounded-2xl lg:border lg:border-line lg:shadow-sheet">
            <SaveStatusBanner />
            <LaunchNotice />
            <main id="main" tabIndex={-1} className="relative min-h-0 flex-1 focus:outline-none">
              <OfficeHost mode={mode} coverLeft={coverLeft} />
              <SheetHost route={route} onCoverLeft={setCoverLeft} />
            </main>
          </div>
        </div>

        <TaskDetailsDrawer />
        <BlockTaskDialog />
        <OperationOverlay />
        <Toaster />
        <ApprovalExpiryTimer />
      </div>
    </ModalNoticeContext.Provider>
  );
}

/** Draws nothing, so that arming the timer never renders the frame. */
function ApprovalExpiryTimer() {
  useApprovalExpiryTimer();
  return null;
}

/** Blocks the interface while the whole workspace is being replaced (import, reset). */
function OperationOverlay() {
  const operation = useAppStatus((state) => state.operation);
  if (operation === null) return null;
  return (
    <div className="fixed inset-0 z-[55] flex animate-fade-in items-center justify-center bg-overlay backdrop-blur-[2px]">
      <div
        role="status"
        className="flex items-center gap-3 rounded-xl border border-line bg-surface px-5 py-4 text-sm shadow-overlay"
      >
        <LoaderCircle className="size-5 animate-spin text-accent" aria-hidden="true" />
        {operation === 'importing' ? 'Importing workspace…' : 'Resetting workspace…'}
      </div>
    </div>
  );
}
