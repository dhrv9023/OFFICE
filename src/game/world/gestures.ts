/**
 * Office pointer gestures (R3), as a pure state machine fed with pointer events,
 * so the rules are unit-tested without Phaser or a browser.
 *
 * Priority, per gesture (a gesture lasts from the first pointer down to the last up):
 *  - one pointer that stays within the movement threshold and is released is a
 *    TAP (selects what is under it);
 *  - one pointer that moves past the threshold PANS the camera; that gesture can
 *    no longer tap;
 *  - a second pointer starts a PINCH: the distance between the two zooms in whole
 *    steps around their midpoint, and moving the midpoint pans. A gesture that
 *    pinched can never tap, not even with the finger left after the other lifts;
 *  - a cancelled pointer (the browser took the touch, e.g. for a system gesture)
 *    ends the gesture without a tap.
 * The mouse wheel zooms in whole steps once enough scrolling has accumulated, so a
 * trackpad's many small deltas do not race through the zoom levels.
 * Coordinates are screen pixels (CSS px within the canvas).
 */

export type PointerKind = 'mouse' | 'touch' | 'pen';

export type GestureAction =
  | { readonly kind: 'pan'; readonly dx: number; readonly dy: number }
  | { readonly kind: 'zoom'; readonly step: 1 | -1; readonly x: number; readonly y: number };

export interface GestureOptions {
  /** Movement (px) before a press becomes a drag. */
  readonly dragThreshold: { readonly mouse: number; readonly touch: number; readonly pen: number };
  /** Pinch distance ratio for one zoom step (e.g. 1.25: 25 % apart or closer). */
  readonly pinchStep: number;
  /** Accumulated wheel delta (px) for one zoom step. */
  readonly wheelStep: number;
  /** Wheel scrolling this long apart starts a new accumulation (ms). */
  readonly wheelReset: number;
}

export const DEFAULT_GESTURES: GestureOptions = {
  dragThreshold: { mouse: 6, touch: 10, pen: 8 },
  pinchStep: 1.25,
  wheelStep: 100,
  wheelReset: 250,
};

interface Tracked {
  x: number;
  y: number;
  readonly startX: number;
  readonly startY: number;
  readonly kind: PointerKind;
}

type Mode = 'idle' | 'pressed' | 'panning' | 'pinching';

export interface Gestures {
  down(id: number, x: number, y: number, kind: PointerKind): void;
  move(id: number, x: number, y: number): GestureAction[];
  /** Ends a pointer. Returns whether it was a tap. */
  up(id: number): boolean;
  /** The browser cancelled a pointer: never a tap. */
  cancel(id: number): void;
  /** Whether releasing `id` now would be a tap (asked before `up`). */
  wouldTap(id: number): boolean;
  wheel(deltaY: number, x: number, y: number, time: number): GestureAction[];
  /** Drops every pointer (focus lost, game paused). */
  reset(): void;
  readonly mode: Mode;
}

const distance = (a: Tracked, b: Tracked) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a: Tracked, b: Tracked) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function createGestures(options: GestureOptions = DEFAULT_GESTURES): Gestures {
  const pointers = new Map<number, Tracked>();
  let mode: Mode = 'idle';
  /** Once a gesture has dragged, pinched or been cancelled it cannot tap. */
  let tapRuledOut = false;
  let pinchBase = 0;
  let pinchMid = { x: 0, y: 0 };
  let wheelSum = 0;
  let wheelLast = -Infinity;

  const pair = (): [Tracked, Tracked] | null => {
    const [a, b] = [...pointers.values()];
    return a && b ? [a, b] : null;
  };
  const startPinch = () => {
    const both = pair();
    if (!both) return;
    mode = 'pinching';
    tapRuledOut = true;
    pinchBase = Math.max(1, distance(...both));
    pinchMid = midpoint(...both);
  };
  const afterRemoval = () => {
    if (pointers.size === 0) {
      mode = 'idle';
      return;
    }
    if (pointers.size >= 2) {
      startPinch();
      return;
    }
    // One finger left after a pinch: it pans from where it is now, never taps.
    mode = 'panning';
  };

  return {
    get mode() {
      return mode;
    },

    down(id, x, y, kind) {
      if (pointers.size === 0) tapRuledOut = false;
      pointers.set(id, { x, y, startX: x, startY: y, kind });
      if (pointers.size === 1) mode = 'pressed';
      else startPinch();
    },

    move(id, x, y) {
      const pointer = pointers.get(id);
      if (!pointer) return [];
      const dx = x - pointer.x;
      const dy = y - pointer.y;
      pointer.x = x;
      pointer.y = y;
      if (mode === 'pressed') {
        const moved = Math.hypot(x - pointer.startX, y - pointer.startY);
        if (moved <= options.dragThreshold[pointer.kind]) return [];
        mode = 'panning';
        tapRuledOut = true;
        // Pan by the whole distance from the press, so the drag does not lag.
        return [{ kind: 'pan', dx: x - pointer.startX, dy: y - pointer.startY }];
      }
      if (mode === 'panning') return dx === 0 && dy === 0 ? [] : [{ kind: 'pan', dx, dy }];
      if (mode !== 'pinching') return [];
      const both = pair();
      if (!both) return [];
      const actions: GestureAction[] = [];
      const mid = midpoint(...both);
      const panX = mid.x - pinchMid.x;
      const panY = mid.y - pinchMid.y;
      pinchMid = mid;
      if (panX !== 0 || panY !== 0) actions.push({ kind: 'pan', dx: panX, dy: panY });
      const ratio = distance(...both) / pinchBase;
      if (ratio >= options.pinchStep) {
        actions.push({ kind: 'zoom', step: 1, x: mid.x, y: mid.y });
        pinchBase = distance(...both);
      } else if (ratio <= 1 / options.pinchStep) {
        actions.push({ kind: 'zoom', step: -1, x: mid.x, y: mid.y });
        pinchBase = Math.max(1, distance(...both));
      }
      return actions;
    },

    wouldTap(id) {
      return mode === 'pressed' && !tapRuledOut && pointers.size === 1 && pointers.has(id);
    },

    up(id) {
      const tap = this.wouldTap(id);
      if (!pointers.delete(id)) return false;
      afterRemoval();
      return tap;
    },

    cancel(id) {
      tapRuledOut = true;
      if (pointers.delete(id)) afterRemoval();
    },

    wheel(deltaY, x, y, time) {
      if (time - wheelLast > options.wheelReset) wheelSum = 0;
      wheelLast = time;
      wheelSum += deltaY;
      if (Math.abs(wheelSum) < options.wheelStep) return [];
      // Scrolling down (positive delta) zooms out, as in maps.
      const step: 1 | -1 = wheelSum > 0 ? -1 : 1;
      wheelSum = 0;
      return [{ kind: 'zoom', step, x, y }];
    },

    reset() {
      pointers.clear();
      mode = 'idle';
      tapRuledOut = true;
    },
  };
}
