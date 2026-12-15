// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  isEditableTarget,
  isModalOpen,
  lockBodyScroll,
  useEscapeLayer,
  useModalFocus,
} from './overlay';

const press = (target: EventTarget = document.body) => {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};

describe('Escape layers (R2)', () => {
  it('closes only the topmost layer, one per key press', () => {
    const first = vi.fn();
    const second = vi.fn();
    const a = renderHook(() => {
      useEscapeLayer(true, first);
    });
    const b = renderHook(() => {
      useEscapeLayer(true, second);
    });
    press();
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    b.unmount();
    press();
    expect(first).toHaveBeenCalledTimes(1);
    a.unmount();
  });

  it('puts every overlay above a sheet, whatever order they opened in', () => {
    const overlay = vi.fn();
    const sheet = vi.fn();
    // The overlay registers first (as a child's effect does on the same commit).
    const o = renderHook(() => {
      useEscapeLayer(true, overlay, 'overlay');
    });
    const s = renderHook(() => {
      useEscapeLayer(true, sheet, 'sheet');
    });
    press();
    expect(overlay).toHaveBeenCalledTimes(1);
    expect(sheet).not.toHaveBeenCalled();
    o.unmount();
    press();
    expect(sheet).toHaveBeenCalledTimes(1);
    s.unmount();
  });

  it('lets a layer ignore Escape typed in a form field', () => {
    const sheet = vi.fn();
    const s = renderHook(() => {
      useEscapeLayer(true, sheet, 'sheet', isEditableTarget);
    });
    const input = document.createElement('input');
    document.body.append(input);
    press(input);
    expect(sheet).not.toHaveBeenCalled();
    press();
    expect(sheet).toHaveBeenCalledTimes(1);
    input.remove();
    s.unmount();
  });

  it('does nothing when closed, and stops listening when the last layer goes', () => {
    const fn = vi.fn();
    const h = renderHook(
      ({ open }) => {
        useEscapeLayer(open, fn);
      },
      { initialProps: { open: false } },
    );
    press();
    expect(fn).not.toHaveBeenCalled();
    h.rerender({ open: true });
    const handled = press();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(handled.defaultPrevented).toBe(true);
    h.unmount();
    expect(press().defaultPrevented).toBe(false);
  });
});

describe('body scroll lock (R2)', () => {
  it('stays locked until every holder releases, in any order, then restores', () => {
    document.body.style.overflow = 'auto';
    const dialog = lockBodyScroll();
    const nested = lockBodyScroll();
    expect(document.body.style.overflow).toBe('hidden');
    dialog();
    expect(document.body.style.overflow).toBe('hidden');
    nested();
    expect(document.body.style.overflow).toBe('auto');
    nested();
    expect(document.body.style.overflow).toBe('auto');
  });
});

describe('modal focus trap (R5: enforced)', () => {
  const modal = (label: string) => {
    const container = document.createElement('div');
    container.tabIndex = -1;
    const button = document.createElement('button');
    button.textContent = label;
    container.append(button);
    document.body.append(container);
    return { container, button };
  };

  it('takes focus back when it lands outside the topmost modal, and only the topmost enforces', () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    const drawer = modal('In the drawer');
    const first = renderHook(() => {
      useModalFocus({ current: drawer.container }, true, () => undefined);
    });
    expect(isModalOpen()).toBe(true);
    expect(drawer.button).toHaveFocus();
    // Something behind the modal is focused (by code, or by a click on the page).
    outside.focus();
    expect(drawer.button).toHaveFocus();

    // A dialog opened from the drawer: it holds the focus, the drawer does not fight it.
    const dialog = modal('In the dialog');
    const second = renderHook(() => {
      useModalFocus({ current: dialog.container }, true, () => undefined);
    });
    expect(dialog.button).toHaveFocus();
    drawer.button.focus();
    expect(dialog.button).toHaveFocus();

    // Closing the dialog hands the trap back to the drawer.
    second.unmount();
    outside.focus();
    expect(drawer.button).toHaveFocus();
    first.unmount();
    expect(isModalOpen()).toBe(false);
    // With no modal open, focus is free again.
    outside.focus();
    expect(outside).toHaveFocus();
    for (const element of [outside, drawer.container, dialog.container]) element.remove();
  });
});
