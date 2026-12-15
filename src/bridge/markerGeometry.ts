import type { EmployeeId } from '@/domain/ids';

/*
 * R7.4: where the office draws people's status markers, told by the scene to the
 * application (the `markers.moved` event). Geometry only: no status, no names, no
 * game objects. Plain immutable data.
 *
 * Coordinates are CANVAS pixels: the game's logical size, origin at the canvas's
 * top left, after camera scroll and zoom. They are not CSS pixels of the page; the
 * receiver maps them through the canvas element's own box (toOverlay), which is
 * where the canvas offset, CSS scaling and browser zoom come in. Device pixels never
 * appear: neither Phaser's logical size nor a DOM box is measured in them.
 */

export interface ScreenRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface MarkerSnapshot {
  /** Rises with every report of one scene. */
  readonly revision: number;
  /** The canvas's logical size. */
  readonly width: number;
  readonly height: number;
  /** The right edge of what nothing covers (a side sheet covers the rest). */
  readonly visibleRight: number;
  /** The asked-for people who are in the office, each marker at its resting size. */
  readonly markers: readonly { readonly employeeId: EmployeeId; readonly rect: ScreenRect }[];
}

/** Rounding (the camera draws on whole pixels) never counts as clipping. */
export const CLIP_TOLERANCE = 0.5;

/** Whether the whole marker is inside the uncovered part of the canvas. */
export function markerFullyVisible(
  rect: ScreenRect,
  view: Pick<MarkerSnapshot, 'visibleRight' | 'height'>,
): boolean {
  return (
    rect.left >= -CLIP_TOLERANCE &&
    rect.top >= -CLIP_TOLERANCE &&
    rect.right <= view.visibleRight + CLIP_TOLERANCE &&
    rect.bottom <= view.height + CLIP_TOLERANCE
  );
}

/**
 * A canvas rectangle in the CSS pixels of an overlay element. `canvas` is the canvas
 * element's box relative to that overlay (from getBoundingClientRect), so its offset
 * and any CSS scaling are included.
 */
export function toOverlay(
  rect: ScreenRect,
  logical: { readonly width: number; readonly height: number },
  canvas: ScreenRect,
): ScreenRect {
  const scaleX = logical.width > 0 ? (canvas.right - canvas.left) / logical.width : 1;
  const scaleY = logical.height > 0 ? (canvas.bottom - canvas.top) / logical.height : 1;
  return {
    left: canvas.left + rect.left * scaleX,
    top: canvas.top + rect.top * scaleY,
    right: canvas.left + rect.right * scaleX,
    bottom: canvas.top + rect.bottom * scaleY,
  };
}

const sameRect = (a: ScreenRect, b: ScreenRect) =>
  a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;

/** Whether two reports say the same (their revision aside). */
export function sameMarkers(a: MarkerSnapshot, b: MarkerSnapshot): boolean {
  return (
    a.width === b.width &&
    a.height === b.height &&
    a.visibleRight === b.visibleRight &&
    a.markers.length === b.markers.length &&
    a.markers.every((marker, index) => {
      const other = b.markers[index];
      if (marker.employeeId !== other?.employeeId) return false;
      return sameRect(marker.rect, other.rect);
    })
  );
}
