import { describe, expect, it } from 'vitest';
import {
  markerFullyVisible,
  sameMarkers,
  toOverlay,
  type MarkerSnapshot,
  type ScreenRect,
} from './markerGeometry';

const view = { visibleRight: 600, height: 400 };
const box = (left: number, top: number): ScreenRect => ({
  left,
  top,
  right: left + 30,
  bottom: top + 28,
});

describe('marker visibility (R7.4)', () => {
  it.each([
    ['in the middle', box(300, 200), true],
    ['touching the left edge', box(0, 200), true],
    ['touching the right edge', box(570, 200), true],
    ['touching the top', box(300, 0), true],
    ['touching the bottom', box(300, 372), true],
    ['half a pixel over (rounding)', box(-0.5, 200), true],
    ['one pixel cut on the left', box(-1, 200), false],
    ['one pixel cut on the right', box(571, 200), false],
    ['one pixel cut at the top', box(300, -1), false],
    ['one pixel cut at the bottom', box(300, 373), false],
    ['nearly gone in a corner', box(-29, -27), false],
    ['far away', box(5000, -3000), false],
  ])('%s: %s', (_, rect, expected) => {
    expect(markerFullyVisible(rect, view)).toBe(expected);
  });

  it('what a side sheet covers is not visible, although it is on the canvas', () => {
    expect(markerFullyVisible(box(580, 200), { visibleRight: 1000, height: 400 })).toBe(true);
    expect(markerFullyVisible(box(580, 200), view)).toBe(false);
  });
});

describe('canvas → overlay (R7.4)', () => {
  const logical = { width: 600, height: 400 };
  it('adds the canvas offset', () => {
    const canvas = { left: 10, top: 20, right: 610, bottom: 420 };
    expect(toOverlay(box(100, 50), logical, canvas)).toEqual({
      left: 110,
      top: 70,
      right: 140,
      bottom: 98,
    });
  });
  it('follows CSS scaling, each axis on its own', () => {
    const canvas = { left: 0, top: 0, right: 300, bottom: 800 };
    expect(toOverlay(box(100, 50), logical, canvas)).toEqual({
      left: 50,
      top: 100,
      right: 65,
      bottom: 156,
    });
  });
  it('never divides by a canvas without a size', () => {
    const point = toOverlay(
      box(1, 1),
      { width: 0, height: 0 },
      { left: 0, top: 0, right: 0, bottom: 0 },
    );
    expect(Object.values(point).every(Number.isFinite)).toBe(true);
  });
});

describe('marker reports (R7.4)', () => {
  const report = (extra: Partial<MarkerSnapshot> = {}): MarkerSnapshot => ({
    revision: 1,
    width: 600,
    height: 400,
    visibleRight: 600,
    markers: [{ employeeId: 'a' as never, rect: box(1, 2) }],
    ...extra,
  });
  it('are the same whatever their revision', () => {
    expect(sameMarkers(report(), report({ revision: 9 }))).toBe(true);
  });
  it.each<[string, Partial<MarkerSnapshot>]>([
    ['width', { width: 601 }],
    ['height', { height: 401 }],
    ['cover', { visibleRight: 500 }],
    ['position', { markers: [{ employeeId: 'a' as never, rect: box(2, 2) }] }],
    ['person', { markers: [{ employeeId: 'b' as never, rect: box(1, 2) }] }],
    ['nobody', { markers: [] }],
  ])('differ when the %s differs', (_, extra) => {
    expect(sameMarkers(report(), report(extra))).toBe(false);
  });
  it('are plain data: they survive a JSON round trip', () => {
    expect(JSON.parse(JSON.stringify(report()))).toEqual(report());
  });
});
