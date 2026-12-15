import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { IconButton } from './Button';
import { cn } from './cn';
import { isEditableTarget, useEscapeLayer } from './overlay';

/*
 * Sheets (R2): application pages shown above the persistent office instead of
 * replacing it. Two kinds, one behaviour:
 *
 *  - SideSheet: a panel at the right of the office; the office stays visible and
 *    usable beside it. Full width on small screens.
 *  - FullSheet: covers the office (which is then paused and inert behind it).
 *
 * Both are page-level regions, not modals: the app's navigation stays reachable.
 * They scroll internally, show a close control, and close on Escape unless a
 * dialog, drawer, popover or menu above them is open (it closes first) or the
 * user is typing in a form field (so Escape never discards a half-filled page).
 * Focus handling across route changes is the host's job (app/shell/SheetHost).
 */

interface SheetProps {
  /** Accessible name, e.g. "Projects". */
  label: string;
  /** Close the sheet (back to the office). */
  onClose: () => void;
  children: ReactNode;
  /** Called with the panel element (focus management, measuring). */
  panelRef?: (element: HTMLDivElement | null) => void;
  /** Changes when the shown page changes: scrolls the sheet back to the top. */
  pageKey?: string;
  /** R4: shown at the start of the header (e.g. a link to the parent list). */
  start?: ReactNode;
}

function Header({ label, onClose, start }: Pick<SheetProps, 'label' | 'onClose' | 'start'>) {
  return (
    <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-line px-2">
      <div className="min-w-0 flex-1 pl-1">{start}</div>
      <CloseButton label={label} onClose={onClose} />
    </div>
  );
}

function useSheetBehaviour(onClose: () => void, pageKey: string | undefined) {
  const scroller = useRef<HTMLDivElement>(null);
  useEscapeLayer(true, onClose, 'sheet', isEditableTarget);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [pageKey]);
  return scroller;
}

function CloseButton({ label, onClose }: { label: string; onClose: () => void }) {
  return <IconButton icon={X} label={`Close ${label}`} onClick={onClose} data-sheet-close="" />;
}

/** A page beside the office: right-hand panel, full width below `sm`. */
export function SideSheet({ label, onClose, children, panelRef, pageKey, start }: SheetProps) {
  const scroller = useSheetBehaviour(onClose, pageKey);
  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="false"
      aria-label={label}
      tabIndex={-1}
      data-sheet="side"
      className={cn(
        'absolute inset-y-0 right-0 z-20 flex w-full animate-fade-in flex-col border-line bg-surface shadow-overlay outline-none sm:w-[min(40rem,calc(100%-4rem))] sm:border-l',
      )}
    >
      <Header label={label} onClose={onClose} start={start} />
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {children}
      </div>
    </div>
  );
}

/** A page covering the office. */
export function FullSheet({ label, onClose, children, panelRef, pageKey, start }: SheetProps) {
  const scroller = useSheetBehaviour(onClose, pageKey);
  return (
    <div
      ref={panelRef}
      role="region"
      aria-label={label}
      tabIndex={-1}
      data-sheet="full"
      className="absolute inset-0 z-20 flex animate-fade-in flex-col bg-surface outline-none"
    >
      <Header label={label} onClose={onClose} start={start} />
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {children}
      </div>
    </div>
  );
}
