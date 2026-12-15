import type { EmployeeId } from '@/domain/ids';
import type { ScreenRect } from '@/bridge/markerGeometry';

/*
 * R7.4: where the off-screen attention buttons go. Pure and deterministic: the same
 * input always gives the same result, so nothing moves while nothing changed.
 *
 *  1. Each button starts where the line from the middle of the free area to the
 *     person's marker meets the area's edge: on the side where they really are.
 *  2. In priority order, each takes the nearest free place along the perimeter
 *     (round corners too) that touches no control and no other button. The arrow
 *     is worked out from where the button ended up, so it always points at them.
 *  3. Whoever has no place (or is beyond `max`) goes into one "+N" button, which
 *     gets its place first, so nobody who needs the founder is ever dropped.
 *
 * All values are CSS pixels of the overlay.
 */

export interface AttentionTarget {
  readonly employeeId: EmployeeId;
  /** The middle of their marker. */
  readonly x: number;
  readonly y: number;
  /** The button's width for their name. */
  readonly width: number;
}

export interface PlacedButton {
  readonly employeeId: EmployeeId;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  /** Whole degrees, clockwise from pointing right. */
  readonly angle: number;
}

export interface AttentionLayout {
  readonly buttons: readonly PlacedButton[];
  /** People listed behind "+N", in priority order. */
  readonly more: readonly EmployeeId[];
  readonly moreBox: ScreenRect | null;
}

export interface LayoutInput {
  /** In priority order. */
  readonly targets: readonly AttentionTarget[];
  /** The part of the office nothing covers. */
  readonly area: ScreenRect;
  /** Controls lying over the office. */
  readonly obstacles: readonly ScreenRect[];
  readonly height: number;
  readonly moreWidth: number;
  readonly max?: number;
}

/** At most this many buttons; more would hide the office they are meant to serve. */
export const MAX_BUTTONS = 6;
const EDGE = 8;
const GAP = 8;
const STEP = 4;

const overlaps = (a: ScreenRect, b: ScreenRect, gap: number) =>
  a.left < b.right + gap &&
  b.left < a.right + gap &&
  a.top < b.bottom + gap &&
  b.top < a.bottom + gap;

/** The rectangle the middle of a button of this size can travel along. */
interface Track {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

function trackFor(area: ScreenRect, width: number, height: number): Track | null {
  const track = {
    left: area.left + EDGE + width / 2,
    top: area.top + EDGE + height / 2,
    width: area.right - area.left - 2 * EDGE - width,
    height: area.bottom - area.top - 2 * EDGE - height,
  };
  return track.width < 0 || track.height < 0 ? null : track;
}

/** The point at `distance` clockwise from the track's top left corner. */
function pointAt(track: Track, distance: number): { x: number; y: number } {
  const { left, top, width: w, height: h } = track;
  const length = 2 * (w + h);
  let d = length === 0 ? 0 : ((distance % length) + length) % length;
  if (d <= w) return { x: left + d, y: top };
  d -= w;
  if (d <= h) return { x: left + w, y: top + d };
  d -= h;
  if (d <= w) return { x: left + w - d, y: top + h };
  d -= w;
  return { x: left, y: top + h - d };
}

/** Where the line from the track's middle towards (x, y) meets it, as such a distance. */
function distanceTowards(track: Track, x: number, y: number): number {
  const { left, top, width: w, height: h } = track;
  const cx = left + w / 2;
  const cy = top + h / 2;
  const dx = x - cx;
  const dy = y - cy;
  const toX = dx === 0 ? Infinity : w / 2 / Math.abs(dx);
  const toY = dy === 0 ? Infinity : h / 2 / Math.abs(dy);
  if (toX === Infinity && toY === Infinity) return w / 2; // exactly in the middle: the top
  if (toX <= toY) {
    const py = cy + dy * toX - top;
    return dx > 0 ? w + py : 2 * w + h + (h - py);
  }
  const px = cx + dx * toY - left;
  return dy < 0 ? px : w + h + (w - px);
}

function findPlace(
  area: ScreenRect,
  size: { readonly width: number; readonly height: number },
  start: (track: Track) => number,
  taken: readonly ScreenRect[],
): ScreenRect | null {
  const track = trackFor(area, size.width, size.height);
  if (!track) return null;
  const from = start(track);
  const half = track.width + track.height;
  for (let offset = 0; offset <= half; offset += STEP) {
    for (const signed of offset === 0 ? [0] : [offset, -offset]) {
      const middle = pointAt(track, from + signed);
      const left = Math.round(middle.x - size.width / 2);
      const top = Math.round(middle.y - size.height / 2);
      const rect = { left, top, right: left + size.width, bottom: top + size.height };
      if (!taken.some((other) => overlaps(rect, other, GAP))) return rect;
    }
  }
  return null;
}

/** Degrees clockwise from pointing right, from the middle of `rect` to (x, y). */
export function angleTo(rect: ScreenRect, x: number, y: number): number {
  const dx = x - (rect.left + rect.right) / 2;
  const dy = y - (rect.top + rect.bottom) / 2;
  const degrees = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
  return degrees === -180 ? 180 : degrees === 0 ? 0 : degrees;
}

function place(input: LayoutInput, moreBox: ScreenRect | null): AttentionLayout {
  const { targets, area, obstacles, height, max = MAX_BUTTONS } = input;
  const taken = moreBox ? [...obstacles, moreBox] : [...obstacles];
  const buttons: PlacedButton[] = [];
  const more: EmployeeId[] = [];
  for (const { employeeId, x, y, width } of targets) {
    const rect =
      buttons.length < max
        ? findPlace(area, { width, height }, (track) => distanceTowards(track, x, y), taken)
        : null;
    if (!rect) {
      more.push(employeeId);
      continue;
    }
    taken.push(rect);
    const { left, top } = rect;
    buttons.push({ employeeId, left, top, width, height, angle: angleTo(rect, x, y) });
  }
  return { buttons, more, moreBox };
}

export function layoutAttention(input: LayoutInput): AttentionLayout {
  const everyone = place(input, null);
  if (everyone.more.length === 0) return everyone;
  // "+N" comes first: from the middle of the left edge, wherever it fits.
  const size = { width: input.moreWidth, height: input.height };
  const moreBox = findPlace(
    input.area,
    size,
    (track) => 2 * track.width + track.height + track.height / 2,
    input.obstacles,
  );
  return moreBox ? place(input, moreBox) : everyone;
}
