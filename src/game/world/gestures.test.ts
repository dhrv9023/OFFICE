import { describe, expect, it } from 'vitest';
import { createGestures, DEFAULT_GESTURES } from './gestures';

describe('office gestures (R3)', () => {
  it('a press released without moving is a tap', () => {
    const g = createGestures();
    g.down(0, 100, 100, 'mouse');
    expect(g.wouldTap(0)).toBe(true);
    expect(g.up(0)).toBe(true);
    expect(g.mode).toBe('idle');
  });

  it('small jitter within the threshold is still a tap (mouse 6 px, touch 10 px)', () => {
    const g = createGestures();
    g.down(0, 100, 100, 'mouse');
    expect(g.move(0, 104, 103)).toEqual([]);
    expect(g.up(0)).toBe(true);

    g.down(1, 100, 100, 'touch');
    expect(g.move(1, 108, 104)).toEqual([]);
    expect(g.up(1)).toBe(true);
  });

  it('moving past the threshold pans by the whole distance, then follows the pointer', () => {
    const g = createGestures();
    g.down(0, 100, 100, 'mouse');
    expect(g.move(0, 110, 100)).toEqual([{ kind: 'pan', dx: 10, dy: 0 }]);
    expect(g.mode).toBe('panning');
    expect(g.move(0, 113, 95)).toEqual([{ kind: 'pan', dx: 3, dy: -5 }]);
    expect(g.move(0, 113, 95)).toEqual([]);
  });

  it('a drag never taps, even if it comes back to where it started', () => {
    const g = createGestures();
    g.down(0, 100, 100, 'mouse');
    g.move(0, 140, 100);
    g.move(0, 100, 100);
    expect(g.wouldTap(0)).toBe(false);
    expect(g.up(0)).toBe(false);
  });

  it('a cancelled touch never taps and ends the gesture', () => {
    const g = createGestures();
    g.down(1, 50, 50, 'touch');
    g.cancel(1);
    expect(g.wouldTap(1)).toBe(false);
    expect(g.up(1)).toBe(false);
    expect(g.mode).toBe('idle');
    // The next gesture is fresh.
    g.down(1, 50, 50, 'touch');
    expect(g.up(1)).toBe(true);
  });

  it('two fingers pinch: spreading zooms in a whole step at the midpoint', () => {
    const g = createGestures();
    g.down(1, 100, 100, 'touch');
    g.down(2, 200, 100, 'touch');
    expect(g.mode).toBe('pinching');
    // 100 → 120 apart (×1.2): not a step yet; the midpoint moved 10 px right.
    expect(g.move(2, 220, 100)).toEqual([{ kind: 'pan', dx: 10, dy: 0 }]);
    // 120 → 130 (×1.3 of the start): one step in, around the new midpoint.
    const actions = g.move(2, 230, 100);
    expect(actions).toContainEqual({ kind: 'zoom', step: 1, x: 165, y: 100 });
    // The base resets: a little more spreading is not another step.
    expect(g.move(2, 240, 100).filter((a) => a.kind === 'zoom')).toEqual([]);
  });

  it('pinching closer zooms out', () => {
    const g = createGestures();
    g.down(1, 0, 0, 'touch');
    g.down(2, 200, 0, 'touch');
    const actions = g.move(2, 150, 0); // 200 → 150 apart: ×0.75 ≤ 1/1.25
    expect(actions).toContainEqual({ kind: 'zoom', step: -1, x: 75, y: 0 });
  });

  it('after a pinch the remaining finger pans and can never tap', () => {
    const g = createGestures();
    g.down(1, 100, 100, 'touch');
    g.down(2, 200, 100, 'touch');
    expect(g.up(2)).toBe(false);
    expect(g.mode).toBe('panning');
    expect(g.move(1, 101, 100)).toEqual([{ kind: 'pan', dx: 1, dy: 0 }]);
    expect(g.wouldTap(1)).toBe(false);
    expect(g.up(1)).toBe(false);
    expect(g.mode).toBe('idle');
  });

  it('a second finger landing on a press turns the would-be tap into a pinch', () => {
    const g = createGestures();
    g.down(1, 100, 100, 'touch');
    expect(g.wouldTap(1)).toBe(true);
    g.down(2, 150, 150, 'touch');
    expect(g.wouldTap(1)).toBe(false);
    expect(g.wouldTap(2)).toBe(false);
  });

  it('cancelling one finger of a pinch leaves a pan, still no tap', () => {
    const g = createGestures();
    g.down(1, 100, 100, 'touch');
    g.down(2, 200, 100, 'touch');
    g.cancel(2);
    expect(g.mode).toBe('panning');
    expect(g.up(1)).toBe(false);
  });

  it('ignores pointers it never saw go down (hover moves)', () => {
    const g = createGestures();
    expect(g.move(0, 10, 10)).toEqual([]);
    expect(g.up(0)).toBe(false);
    expect(g.mode).toBe('idle');
  });

  it('the wheel zooms one whole step per accumulated notch, at the pointer', () => {
    const g = createGestures();
    expect(g.wheel(40, 10, 20, 0)).toEqual([]);
    expect(g.wheel(40, 10, 20, 16)).toEqual([]);
    expect(g.wheel(40, 10, 20, 32)).toEqual([{ kind: 'zoom', step: -1, x: 10, y: 20 }]);
    expect(g.wheel(-100, 30, 40, 48)).toEqual([{ kind: 'zoom', step: 1, x: 30, y: 40 }]);
  });

  it('wheel scrolling that pauses starts a new count (no surprise step later)', () => {
    const g = createGestures();
    expect(g.wheel(60, 0, 0, 0)).toEqual([]);
    expect(g.wheel(60, 0, 0, DEFAULT_GESTURES.wheelReset + 1)).toEqual([]);
  });

  it('reset drops a gesture in progress without a tap', () => {
    const g = createGestures();
    g.down(0, 0, 0, 'mouse');
    g.reset();
    expect(g.mode).toBe('idle');
    expect(g.wouldTap(0)).toBe(false);
    expect(g.up(0)).toBe(false);
    expect(g.move(0, 50, 50)).toEqual([]);
  });
});
