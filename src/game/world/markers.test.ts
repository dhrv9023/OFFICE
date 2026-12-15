import { describe, expect, it } from 'vitest';
import { createReportGate, REPORT_GAP_MS, worldToCanvas, type CameraPose } from './markers';

const pose = (extra: Partial<CameraPose> = {}): CameraPose => ({
  scrollX: 100,
  scrollY: 50,
  zoom: 1,
  width: 800,
  height: 600,
  covered: 0,
  layout: 1,
  ...extra,
});
const rect = { left: 500, top: 350, right: 520, bottom: 370 }; // its top left is the view's middle

describe('world → canvas (R7.4)', () => {
  it('subtracts the scroll at 1×', () => {
    expect(worldToCanvas(rect, pose())).toEqual({ left: 400, top: 300, right: 420, bottom: 320 });
  });
  it('zooms about the middle of the view', () => {
    expect(worldToCanvas(rect, pose({ zoom: 3 }))).toEqual({
      left: 400,
      top: 300,
      right: 460,
      bottom: 360,
    });
    expect(
      worldToCanvas({ left: 100, top: 50, right: 110, bottom: 60 }, pose({ zoom: 2 })),
    ).toEqual({ left: -400, top: -300, right: -380, bottom: -280 });
  });
});

describe('when the scene reports (R7.4)', () => {
  it('reports once, then never again while nothing changes', () => {
    const gate = createReportGate();
    expect(gate.due(pose(), 0)).toBe(true);
    const later = Array.from({ length: 600 }, (_, i) => gate.due(pose(), (i + 1) * 16));
    expect(later.filter(Boolean)).toEqual([]);
  });

  it('a moving camera: at most ten a second, and the last position always arrives', () => {
    const gate = createReportGate();
    let reports = 0;
    let reported = NaN;
    let now = 0;
    let scrollX = 0;
    const draw = () => {
      if (gate.due(pose({ scrollX }), now)) {
        reports += 1;
        reported = scrollX;
      }
    };
    draw();
    for (let frame = 0; frame < 125; frame++) {
      now += 8;
      scrollX += 3;
      draw();
    }
    expect(now).toBe(1000);
    expect(reports).toBeLessThanOrEqual(1 + 1000 / REPORT_GAP_MS);
    expect(reports).toBeGreaterThanOrEqual(9);
    // The camera stops here. The frames that follow (the loop is running anyway) finish it.
    for (let frame = 0; frame < 20; frame++) {
      now += 8;
      draw();
    }
    expect(reported).toBe(scrollX);
    const settled = reports;
    for (let frame = 0; frame < 100; frame++) {
      now += 8;
      draw();
    }
    expect(reports).toBe(settled);
  });

  it.each<[string, Partial<CameraPose>]>([
    ['zoom', { zoom: 2 }],
    ['width', { width: 500 }],
    ['height', { height: 300 }],
    ['cover', { covered: 200 }],
    ['people', { layout: 2 }],
  ])('a change of %s is reported in the next frame', (_, extra) => {
    const gate = createReportGate();
    gate.due(pose(), 0);
    expect(gate.due(pose(extra), 1)).toBe(true);
    expect(gate.due(pose(extra), 2)).toBe(false);
  });
});
