import { describe, expect, it } from 'vitest';
import type { ScreenRect } from '@/bridge/markerGeometry';
import {
  angleTo,
  layoutAttention,
  MAX_BUTTONS,
  type AttentionTarget,
  type LayoutInput,
} from './attentionLayout';

const area = { left: 0, top: 0, right: 1000, bottom: 700 };
const target = (id: string, x: number, y: number, width = 100): AttentionTarget => ({
  employeeId: id as never,
  x,
  y,
  width,
});
const run = (targets: AttentionTarget[], extra: Partial<LayoutInput> = {}) =>
  layoutAttention({ targets, area, obstacles: [], height: 32, moreWidth: 64, ...extra });
type Result = ReturnType<typeof run>;
const boxes = ({ buttons, moreBox }: Result): ScreenRect[] => [
  ...buttons.map((b) => ({
    left: b.left,
    top: b.top,
    right: b.left + b.width,
    bottom: b.top + b.height,
  })),
  ...(moreBox ? [moreBox] : []),
];
const hit = (a: ScreenRect, b: ScreenRect) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
/** What must hold of every layout, whoever is in it. */
const sound = (result: Result, targets: AttentionTarget[], input: Partial<LayoutInput> = {}) => {
  const { area: within = area, obstacles = [] } = input;
  const all = boxes(result);
  for (const [i, box] of all.entries()) {
    expect(box.left).toBeGreaterThanOrEqual(within.left);
    expect(box.top).toBeGreaterThanOrEqual(within.top);
    expect(box.right).toBeLessThanOrEqual(within.right);
    expect(box.bottom).toBeLessThanOrEqual(within.bottom);
    for (const other of [...all.slice(i + 1), ...obstacles]) expect(hit(box, other)).toBe(false);
  }
  // Nobody lost, nobody twice.
  const shown = [...result.buttons.map((b) => b.employeeId), ...result.more];
  expect([...shown].sort()).toEqual(targets.map((t) => t.employeeId).sort());
  if (result.more.length > 0) expect(result.moreBox).not.toBeNull();
};

describe('where the attention buttons go (R7.4)', () => {
  it.each([
    ['right', 3000, 350, { left: 892 }, 0],
    ['left', -3000, 350, { left: 8 }, 180],
    ['top', 500, -3000, { top: 8 }, -90],
    ['bottom', 500, 3000, { top: 660 }, 90],
  ])('someone straight beyond the %s edge: at that edge, pointing there', (_, x, y, at, angle) => {
    const targets = [target('a', x, y)];
    const result = run(targets);
    expect(result.buttons[0]).toMatchObject({ ...at, angle });
    sound(result, targets);
  });

  it('points diagonally at someone beyond a corner', () => {
    const result = run([target('a', 4000, 4000)]);
    const [button] = result.buttons;
    expect(button?.angle).toBeGreaterThan(40);
    expect(button?.angle).toBeLessThan(50);
  });

  it('the arrow is right from where the button ended up, not from where it wanted to be', () => {
    const targets = ['a', 'b', 'c', 'd', 'e'].map((id) => target(id, 1030, 350));
    const result = run(targets);
    for (const button of result.buttons) {
      const dx = 1030 - (button.left + button.width / 2);
      const dy = 350 - (button.top + button.height / 2);
      expect(button.angle).toBe(Math.round((Math.atan2(dy, dx) * 180) / Math.PI));
    }
  });

  it('angles: the four ways, and no 180/−180 flicker', () => {
    const box = { left: -10, top: -10, right: 10, bottom: 10 };
    expect(angleTo(box, 50, 0)).toBe(0);
    expect(angleTo(box, 0, 50)).toBe(90);
    expect(angleTo(box, -50, 0)).toBe(180);
    expect(angleTo(box, -5000, -0.001)).toBe(180);
    expect(angleTo(box, 0, -50)).toBe(-90);
  });

  it('five people beyond the same edge: all five shown, beside each other, most pressing nearest', () => {
    const targets = ['a', 'b', 'c', 'd', 'e'].map((id) => target(id, 3000, 350));
    const result = run(targets);
    expect(result.buttons).toHaveLength(5);
    expect(result.more).toEqual([]);
    const away = result.buttons.map((b) => Math.abs(b.top + 16 - 350));
    expect(away[0]).toBeLessThan(2);
    expect(Math.max(...away)).toBe(Math.max(...away.slice(3)));
    sound(result, targets);
  });

  it('people beyond every edge at once', () => {
    const targets = [
      target('r', 3000, 300),
      target('l', -3000, 300),
      target('t', 400, -3000),
      target('b', 400, 3000),
    ];
    const result = run(targets);
    expect(result.buttons).toHaveLength(4);
    sound(result, targets);
  });

  it('keeps clear of every control, also when one lies exactly where a button wants to be', () => {
    const obstacles = [
      { left: 880, top: 300, right: 1000, bottom: 420 },
      { left: 12, top: 12, right: 110, bottom: 48 },
      { left: 860, top: 12, right: 988, bottom: 50 },
    ];
    const targets = [
      target('a', 3000, 350),
      target('b', 3000, 350),
      target('c', -2000, -1400),
      target('d', 2000, -1400),
    ];
    const result = run(targets, { obstacles });
    expect(result.buttons).toHaveLength(4);
    sound(result, targets, { obstacles });
  });

  it('someone whose marker is inside but under a side sheet gets a button in the part left', () => {
    const left = { left: 0, top: 0, right: 500, bottom: 700 };
    const targets = [target('a', 800, 350)];
    const result = run(targets, { area: left });
    expect(result.buttons[0]).toMatchObject({ left: 392, angle: 0 });
    sound(result, targets, { area: left });
  });

  it(`more than ${String(MAX_BUTTONS)}: the most pressing keep a button, the rest are behind "+N", in order`, () => {
    const targets = Array.from({ length: 10 }, (_, i) => target(`p${String(i)}`, 3000, i * 70));
    const result = run(targets);
    expect(result.buttons.map((b) => b.employeeId)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5']);
    expect(result.more).toEqual(['p6', 'p7', 'p8', 'p9']);
    sound(result, targets);
  });

  it('a phone: no room for everyone means "+N", never an overlap or someone left out', () => {
    const phone = { left: 0, top: 0, right: 360, bottom: 396 };
    const obstacles = [
      { left: 12, top: 12, right: 110, bottom: 48 },
      { left: 173, top: 12, right: 348, bottom: 62 },
      { left: 12, top: 200, right: 152, bottom: 340 },
      { left: 229, top: 280, right: 348, bottom: 324 },
      { left: 12, top: 330, right: 348, bottom: 384 },
    ];
    const targets = ['a', 'b', 'c', 'd', 'e'].map((id) => target(id, 900, 200, 250));
    const result = run(targets, { area: phone, obstacles, height: 44 });
    expect(result.more.length).toBeGreaterThan(0);
    sound(result, targets, { area: phone, obstacles });
  });

  it.each([24, 100])(
    '%i synthetic people all around: sound at four sizes, and everyone reachable',
    (count) => {
      const targets = Array.from({ length: count }, (_, i) => {
        const around = (i / count) * 2 * Math.PI;
        return target(
          `p${String(i).padStart(3, '0')}`,
          500 + 2500 * Math.cos(around),
          350 + 2500 * Math.sin(around),
          80 + ((i * 37) % 120),
        );
      });
      for (const [right, bottom] of [
        [1070, 843],
        [844, 390],
        [390, 525],
        [360, 396],
      ] as const) {
        const size = { left: 0, top: 0, right, bottom };
        const result = run(targets, { area: size, height: 44 });
        expect(result.buttons.length).toBeLessThanOrEqual(MAX_BUTTONS);
        expect(result.buttons.length).toBeGreaterThan(0);
        sound(result, targets, { area: size });
      }
    },
  );

  it('is deterministic, and a step of one pixel never makes a lone button jump', () => {
    const targets = ['a', 'b', 'c'].map((id, i) => target(id, 3000, 200 + i * 10));
    expect(run(targets)).toEqual(run(targets));
    let previous = run([target('a', 1500, 0)]).buttons[0];
    for (let y = 1; y < 700; y++) {
      const next = run([target('a', 1500, y)]).buttons[0];
      expect(
        Math.hypot(
          (next?.left ?? 0) - (previous?.left ?? 0),
          (next?.top ?? 0) - (previous?.top ?? 0),
        ),
      ).toBeLessThanOrEqual(3);
      previous = next;
    }
  });

  it('nobody: nothing at all', () => {
    expect(run([])).toEqual({ buttons: [], more: [], moreBox: null });
  });
});
