import type { ScreenRect } from '@/bridge/markerGeometry';

/** The camera as far as it decides where things appear on the canvas. */
export interface CameraPose {
  readonly scrollX: number;
  readonly scrollY: number;
  readonly zoom: number;
  readonly width: number;
  readonly height: number;
  /** Canvas pixels covered on the right by a side sheet. */
  readonly covered: number;
  /** Rises when people, seats or the list of people to report change. */
  readonly layout: number;
}

/**
 * World → canvas pixels. Phaser zooms about the middle of the view: the world point
 * `scroll + size/2` is always in the centre (see also scrollForZoomAt).
 */
export function worldToCanvas(rect: ScreenRect, pose: CameraPose): ScreenRect {
  const x = (value: number) => (value - pose.scrollX - pose.width / 2) * pose.zoom + pose.width / 2;
  const y = (value: number) =>
    (value - pose.scrollY - pose.height / 2) * pose.zoom + pose.height / 2;
  return { left: x(rect.left), top: y(rect.top), right: x(rect.right), bottom: y(rect.bottom) };
}

/**
 * The least time between two reports while the camera is moving (ms). R7.7: about 30 a
 * second, which the overlay writes straight to its buttons without rendering. Measured
 * against R7.4's ten a second with a glide in between, it costs less and does not trail.
 */
export const REPORT_GAP_MS = 33;

/**
 * Decides, once per drawn frame, whether the markers must be reported again.
 * Nothing changed since the last report: never. Something other than the scroll
 * changed (zoom, size, cover, people): at once. Only the scroll changed: at most
 * every `gap` ms. A change held back stays different from what was reported, so
 * the frame that ends the gap reports the final position: no timer is needed, and
 * a still camera reports nothing.
 */
export function createReportGate(gap: number = REPORT_GAP_MS) {
  let last: CameraPose | null = null;
  let at = 0;
  return {
    due(pose: CameraPose, now: number): boolean {
      if (last) {
        const jumped =
          pose.zoom !== last.zoom ||
          pose.width !== last.width ||
          pose.height !== last.height ||
          pose.covered !== last.covered ||
          pose.layout !== last.layout;
        const scrolled = pose.scrollX !== last.scrollX || pose.scrollY !== last.scrollY;
        if (!jumped && (!scrolled || now - at < gap)) return false;
      }
      last = pose;
      at = now;
      return true;
    },
  };
}
