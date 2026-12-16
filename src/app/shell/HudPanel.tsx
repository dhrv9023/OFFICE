import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useDismiss } from '@/components/overlay';

/** Shared look of the four triggers: quiet, 36 px (44 px on touch screens). */
export const HUD_TRIGGER =
  'relative inline-flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-lg px-2 text-sm font-medium text-muted transition-colors hover:bg-surface-hover hover:text-content aria-expanded:bg-surface-hover aria-expanded:text-content focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus pointer-coarse:h-11 pointer-coarse:min-w-11 sm:px-2.5';

/**
 * A HUD control that discloses a panel below the row (non-modal). The panel is
 * anchored to the HUD row, not the button, so it fits a 390 px phone. Escape or
 * a click outside closes it; Escape returns focus to the button. Focus moves into
 * the panel when it opens (its first field or control).
 */
export function HudPanel({
  label,
  trigger,
  open,
  onOpenChange,
  children,
  panelLabel = label,
}: {
  /** Accessible name of the button. */
  label: string;
  /** Accessible name of the panel (defaults to the button's). */
  panelLabel?: string;
  trigger: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: (close: (returnFocus?: boolean) => void) => ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  // Focus goes back to the button after the panel has closed (a counter, so it
  // also works when closing twice in a row).
  const [refocus, setRefocus] = useState(0);
  useEffect(() => {
    if (refocus > 0) button.current?.focus();
  }, [refocus]);
  const close = (returnFocus = true) => {
    onOpenChange(false);
    if (returnFocus) {
      setRefocus((count) => count + 1);
    }
  };
  useDismiss(root, open, (reason) => {
    close(reason === 'escape');
  });
  useEffect(() => {
    if (!open) return;
    const first = panel.current?.querySelector<HTMLElement>(
      'input, button:not([disabled]), a[href]',
    );
    (first ?? panel.current)?.focus();
  }, [open]);

  return (
    <div ref={root}>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          onOpenChange(!open);
        }}
        className={HUD_TRIGGER}
      >
        {trigger}
      </button>
      {open ? (
        <div
          ref={panel}
          id={panelId}
          role="dialog"
          aria-modal="false"
          aria-label={panelLabel}
          tabIndex={-1}
          className="absolute top-full right-[max(0.5rem,env(safe-area-inset-right))] left-[max(0.5rem,env(safe-area-inset-left))] z-40 flex max-h-[min(36rem,calc(100dvh-4.5rem))] animate-pop-in flex-col overflow-hidden rounded-xl border border-line bg-popover shadow-overlay outline-none sm:left-auto sm:w-[26rem]"
        >
          {children(close)}
        </div>
      ) : null}
    </div>
  );
}
