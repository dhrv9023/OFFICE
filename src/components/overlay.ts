import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function focusableIn(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE)];
}

/* ───────────────────────── Escape: one layer at a time (R2) ───────────────────────── */

/**
 * How a layer ranks for Escape. A sheet (a page above the office) is below every
 * dialog, drawer, popover and menu, whatever order they were opened in, so Escape
 * in a menu inside a sheet closes the menu only.
 */
export type EscapeLevel = 'sheet' | 'overlay';

interface EscapeLayer {
  readonly level: EscapeLevel;
  readonly order: number;
  readonly onEscape: () => void;
  /** Lets the event through (for example, Escape typed in a form field of a sheet). */
  readonly ignore: (event: KeyboardEvent) => boolean;
}

const layers: EscapeLayer[] = [];
let opened = 0;

function topLayer(): EscapeLayer | undefined {
  let top: EscapeLayer | undefined;
  for (const layer of layers) {
    if (
      !top ||
      (layer.level === 'overlay' && top.level === 'sheet') ||
      (layer.level === top.level && layer.order > top.order)
    ) {
      top = layer;
    }
  }
  return top;
}

function onDocumentKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  const top = topLayer();
  if (!top || top.ignore(event)) return;
  // Exactly one layer is dismissed per key press.
  event.preventDefault();
  top.onEscape();
}

const never = () => false;

/**
 * Registers a dismissible layer while `open`. Escape closes only the topmost
 * layer: overlays above sheets, then the most recently opened.
 */
export function useEscapeLayer(
  open: boolean,
  onEscape: () => void,
  level: EscapeLevel = 'overlay',
  ignore: (event: KeyboardEvent) => boolean = never,
): void {
  const latest = useRef({ onEscape, ignore });
  useEffect(() => {
    latest.current = { onEscape, ignore };
  });
  useEffect(() => {
    if (!open) return;
    const layer: EscapeLayer = {
      level,
      order: ++opened,
      onEscape: () => {
        latest.current.onEscape();
      },
      ignore: (event) => latest.current.ignore(event),
    };
    if (layers.length === 0) document.addEventListener('keydown', onDocumentKeyDown);
    layers.push(layer);
    return () => {
      const index = layers.indexOf(layer);
      if (index >= 0) layers.splice(index, 1);
      if (layers.length === 0) document.removeEventListener('keydown', onDocumentKeyDown);
    };
  }, [open, level]);
}

/** Whether a key event comes from a field the user is typing in. */
export function isEditableTarget(event: Event): boolean {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

/* ───────────────────────── Body scroll lock (R2: counted) ───────────────────────── */

let scrollLocks = 0;
let savedOverflow = '';

/**
 * Locks page scroll until every holder has released it, then restores the value
 * from before the first lock. Counted, so overlays may close in any order.
 */
export function lockBodyScroll(): () => void {
  if (scrollLocks === 0) {
    savedOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  scrollLocks += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    scrollLocks -= 1;
    if (scrollLocks === 0) document.body.style.overflow = savedOverflow;
  };
}

/* ───────────────────────── Modal and non-modal overlays ───────────────────────── */

/**
 * Open modal containers, oldest first. Only the last one (the topmost) enforces
 * its focus trap, so a dialog opened from a drawer keeps focus in the dialog.
 */
const modalStack: HTMLElement[] = [];

/** Whether a modal surface is open (R5: other focus management must not fight it). */
export const isModalOpen = (): boolean => modalStack.length > 0;

/**
 * For modal surfaces (dialog, drawer): moves focus inside on open, keeps Tab
 * cycling within, closes on Escape (when topmost), locks page scroll, and returns
 * focus to whatever was focused before when it closes.
 *
 * R5: the trap is enforced, not only cycled: if focus lands outside the topmost
 * modal (code elsewhere focusing a page region, a click on the page behind), it
 * is brought back, so nothing behind a modal can be operated by keyboard.
 */
export function useModalFocus(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
  onClose: () => void,
): void {
  useEscapeLayer(open, onClose, 'overlay');

  useEffect(() => {
    const container = ref.current;
    if (!open || !container) return;

    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Topmost before taking focus, so a modal under this one does not take it back.
    modalStack.push(container);
    const initial =
      container.querySelector<HTMLElement>('[data-autofocus]') ?? focusableIn(container)[0];
    (initial ?? container).focus();

    const releaseScroll = lockBodyScroll();
    const onFocusIn = (event: FocusEvent) => {
      if (modalStack.at(-1) !== container) return;
      const target = event.target;
      if (target instanceof Node && container.contains(target)) return;
      (focusableIn(container)[0] ?? container).focus();
    };
    document.addEventListener('focusin', onFocusIn);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const items = focusableIn(container);
      const first = items[0];
      const last = items.at(-1);
      if (!first || !last) {
        event.preventDefault();
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    container.addEventListener('keydown', onKeyDown);

    return () => {
      container.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
      const index = modalStack.lastIndexOf(container);
      if (index >= 0) modalStack.splice(index, 1);
      releaseScroll();
      if (previous?.isConnected) previous.focus();
    };
  }, [ref, open]);
}

/** For non-modal popups (menus, popovers): close on Escape (when topmost) or a click outside `ref`. */
export function useDismiss(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
  onDismiss: (reason: 'escape' | 'outside') => void,
): void {
  const onDismissRef = useRef(onDismiss);
  useEffect(() => {
    onDismissRef.current = onDismiss;
  });
  useEscapeLayer(open, () => {
    onDismissRef.current('escape');
  });

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        onDismissRef.current('outside');
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [ref, open]);
}
