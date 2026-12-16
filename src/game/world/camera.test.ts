import { describe, expect, it } from 'vitest';
import { scrollForZoomAt } from './camera';

/** The world point under a screen point, as Phaser computes it (zoom about the centre). */
const worldAt = (
  scroll: { x: number; y: number },
  view: { width: number; height: number },
  point: { x: number; y: number },
  zoom: number,
) => ({
  x: scroll.x + view.width / 2 + (point.x - view.width / 2) / zoom,
  y: scroll.y + view.height / 2 + (point.y - view.height / 2) / zoom,
});

describe('zoom about a point (R3)', () => {
  const view = { width: 1200, height: 800 };

  it('keeps the world point under the pointer where it was', () => {
    const scroll = { x: 300, y: -120 };
    for (const point of [
      { x: 0, y: 0 },
      { x: 1200, y: 800 },
      { x: 333, y: 517 },
    ]) {
      for (const [from, to] of [
        [1, 2],
        [2, 3],
        [3, 2],
        [2, 1],
      ] as const) {
        const before = worldAt(scroll, view, point, from);
        const next = scrollForZoomAt(scroll, view, point, from, to);
        const after = worldAt(next, view, point, to);
        expect(after.x).toBeCloseTo(before.x, 9);
        expect(after.y).toBeCloseTo(before.y, 9);
      }
    }
  });

  it('zooming at the centre leaves the scroll alone (same as the zoom buttons)', () => {
    const scroll = { x: 40, y: 50 };
    expect(scrollForZoomAt(scroll, view, { x: 600, y: 400 }, 1, 3)).toEqual(scroll);
  });
});
