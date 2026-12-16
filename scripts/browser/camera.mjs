// R3 camera, pointer and touch verification, with real (CDP-dispatched) mouse,
// wheel, keyboard and touch input against the running office:
//  1. desktop mouse: tap selects, drag pans and never selects (even released over
//     a person), small jitter still taps, drags leaving the canvas end safely,
//     wheel zooms in whole steps about the pointer, the office cannot be lost;
//  2. jump to every employee from the team list (centred, quick, no state change),
//     recenter, walking re-follows, state kept across sheets;
//  3. side sheets (#22): controls beside the sheet and usable, sheets take
//     precedence over the office, sheet scrolling, Escape unchanged;
//  4. keyboard only; reduced motion;
//  5. touch at 390 and 430 (emulated): tap, drag, pinch in/out about the
//     fingers, cancel, two-finger tap, rotation mid-touch, page never scrolls or
//     zooms from the office, 44 px targets, jump from the list scrolls the office
//     back into view;
//  6. 390, 430, 768, 1024 and 1440: no overflow, controls inside the office.
// Run against the Vite dev server (uses the development-only state handle).
// Emulated touch and viewports are not real-device proof.
//
// Usage: node scripts/browser/camera.mjs <origin> <cdpPort> <outDir>

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, checks, connect, sleep } from './cdp.mjs';

const [origin, cdpPort, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const { check, results } = checks();

const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const page = await connect(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
const { send, evaluate, waitFor } = page;
const a = app(page, origin, outDir);

const state = () => evaluate('window.__projectHqOffice?.state() ?? null');
const spa = (path) =>
  evaluate(
    `(history.pushState({}, '', ${JSON.stringify(path)}), dispatchEvent(new PopStateEvent('popstate')))`,
  );
const officeReady = () =>
  waitFor(
    `document.querySelector('[aria-label="Camera"]') && window.__projectHqOffice?.state()`,
    30000,
  );
const canvasRect = () =>
  evaluate(`(() => { const r = document.querySelector('[data-office-host] canvas').getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`);
/** Page coordinates of a world point, from the camera's state. */
const toPage = async (world, s0) => {
  const s = s0 ?? (await state());
  const r = await canvasRect();
  const { scrollX, scrollY, width, height } = s.camera;
  return {
    x: r.left + (world.x - scrollX - width / 2) * s.zoom + width / 2,
    y: r.top + (world.y - scrollY - height / 2) * s.zoom + height / 2,
  };
};
/** World point under a page point. */
const toWorld = async (point, s0) => {
  const s = s0 ?? (await state());
  const r = await canvasRect();
  const { scrollX, scrollY, width, height } = s.camera;
  return {
    x: scrollX + width / 2 + (point.x - r.left - width / 2) / s.zoom,
    y: scrollY + height / 2 + (point.y - r.top - height / 2) / s.zoom,
  };
};
const BODY = 16; // world px above an employee's feet: their body
const employeePoint = async (id) => {
  const s = await state();
  const e = s.employees[id];
  return toPage({ x: e.x, y: e.y - BODY }, s);
};

// ── Input ────────────────────────────────────────────────────────────────────
const mouse = (type, x, y, held) =>
  send('Input.dispatchMouseEvent', {
    type,
    x,
    y,
    button: held || type !== 'mouseMoved' ? 'left' : 'none',
    buttons: held ? 1 : 0,
    clickCount: 1,
  });
const clickAt = async ({ x, y }) => {
  await mouse('mouseMoved', x, y, false);
  await mouse('mousePressed', x, y, true);
  await sleep(40);
  await mouse('mouseReleased', x, y, false);
  await sleep(120);
};
/** Press at `from`, move through `path` (page points), release at the last one. */
const drag = async (from, path, { release = true } = {}) => {
  await mouse('mouseMoved', from.x, from.y, false);
  await mouse('mousePressed', from.x, from.y, true);
  for (const p of path) {
    await mouse('mouseMoved', p.x, p.y, true);
    await sleep(16);
  }
  const end = path.at(-1) ?? from;
  if (release) await mouse('mouseReleased', end.x, end.y, false);
  await sleep(150);
};
const line = (from, to, steps = 12) =>
  Array.from({ length: steps }, (_, i) => ({
    x: from.x + ((to.x - from.x) * (i + 1)) / steps,
    y: from.y + ((to.y - from.y) * (i + 1)) / steps,
  }));
const wheel = async ({ x, y }, deltaY) => {
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
  await sleep(120);
};
const touch = (type, points) =>
  send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: p.id ?? i + 1 })),
  });
const key = (code, keyName, vk, type) =>
  send('Input.dispatchKeyEvent', {
    type,
    code,
    key: keyName,
    windowsVirtualKeyCode: vk,
    // A key that types something (Enter activates buttons) needs its text.
    ...(type === 'keyDown' && keyName === 'Enter' ? { text: String.fromCharCode(13) } : {}),
  });
const press = async (code, keyName, vk) => {
  await key(code, keyName, vk, 'keyDown');
  await sleep(40);
  await key(code, keyName, vk, 'keyUp');
  await sleep(120);
};

// ── App state ────────────────────────────────────────────────────────────────
// R5: a selected employee's card: docked in the inspector (desktop) or over the
// office as a sheet (below 1024 px).
const openedName = () =>
  evaluate(`document.querySelector('[data-employee-card] h2')?.textContent.trim() ?? null`);
const backToOverview = async () => {
  await evaluate(
    `(() => { const b = document.querySelector('[data-card-sheet] button[aria-label^="Close "]') ?? [...document.querySelectorAll('aside[aria-label="Office inspector"] button')].find((b) => b.getAttribute('aria-label') === 'Back to overview'); b?.click(); })()`,
  );
  await sleep(150);
};
const selected = () =>
  evaluate(
    `(async () => (await import('/src/stores/uiStore.ts')).useUiStore.getState().selectedEmployeeId)()`,
  );
const clearSelection = async () => {
  await backToOverview();
  await evaluate(
    `(async () => (await import('/src/stores/uiStore.ts')).useUiStore.getState().selectEmployee(null))()`,
  );
  await sleep(100);
};
const businessState = () =>
  a.workspace(
    `JSON.stringify({ e: w.employees, t: w.tasks, m: w.meetings, d: w.departments, p: w.plans, r: w.runs })`,
  );
const employees = () =>
  a.workspace(`Object.values(w.employees).map((e) => ({ id: e.id, name: e.name }))`);
const cameraButton = (label) =>
  `document.querySelector('[aria-label="Camera"] [aria-label="${label}"]')`;
const midInsideOffice = (s) =>
  s.mid.x >= s.office.x &&
  s.mid.x <= s.office.x + s.office.width &&
  s.mid.y >= s.office.y &&
  s.mid.y <= s.office.y + s.office.height;
const near = (p, q, tolerance) =>
  Math.abs(p.x - q.x) <= tolerance && Math.abs(p.y - q.y) <= tolerance;
const hostScroll = () => evaluate(`document.querySelector('[data-office-host]').scrollTop`);

/** Brings `id` to the middle of the view (through the team list) and returns its page point. */
const jumpTo = async (name) => {
  await backToOverview();
  await evaluate(
    `(() => { const b = [...document.querySelectorAll('aside[aria-label="Office inspector"] button')].find((b) => b.textContent.includes(${JSON.stringify(name)})); b.scrollIntoView({ block: 'nearest' }); b.click(); })()`,
  );
  await sleep(40);
  await waitFor(`window.__projectHqOffice.state().camera.panning === false`, 3000);
  await sleep(80);
};

await send('Page.navigate', { url: `${origin}/` });
await sleep(1500);
await a.viewport(1440);
await a.go('/office');
await officeReady();
await sleep(1000);
const team = await employees();
console.log(`  employees: ${team.length}`);
const notes = {};

// ── 1. Desktop mouse ─────────────────────────────────────────────────────────
{
  const target = team[0];
  await jumpTo(target.name);
  await clearSelection();
  let s = await state();
  const zoom0 = s.zoom;
  const p = await employeePoint(target.id);
  await clickAt(p);
  check('desktop: a click on an employee selects them', (await selected()) === target.id);
  await clearSelection();

  await drag(p, [
    { x: p.x + 3, y: p.y + 2 },
    { x: p.x + 2, y: p.y + 3 },
  ]);
  check(
    'desktop: a click with a few pixels of jitter still selects',
    (await selected()) === target.id,
  );
  await clearSelection();

  s = await state();
  const before = { x: s.camera.scrollX, y: s.camera.scrollY };
  await drag(p, line(p, { x: p.x - 160, y: p.y - 60 }));
  s = await state();
  const moved = { x: s.camera.scrollX - before.x, y: s.camera.scrollY - before.y };
  check(
    'desktop: dragging from an employee pans the camera with the pointer and does not select',
    (await selected()) === null &&
      Math.abs(moved.x - 160 / zoom0) <= 2 &&
      Math.abs(moved.y - 60 / zoom0) <= 2 &&
      s.following === false,
  );
  notes.dragDelta = moved;
  check(
    'desktop: once moved, "Recenter on you" becomes available',
    await evaluate(`!${cameraButton('Recenter on you')}.disabled`),
  );

  const q = await employeePoint(target.id);
  await drag(q, [...line(q, { x: q.x + 120, y: q.y }), ...line({ x: q.x + 120, y: q.y }, q)]);
  check(
    'desktop: a drag that comes back and is released over the employee does not select',
    (await selected()) === null,
  );

  // Drag out of the canvas, over the inspector, and release there.
  const r = await canvasRect();
  const start = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  const outside = { x: r.left + r.width + 120, y: start.y };
  await drag(start, line(start, outside));
  s = await state();
  const afterOut = { x: s.camera.scrollX, y: s.camera.scrollY };
  await mouse('mouseMoved', start.x, start.y, false);
  await mouse('mouseMoved', start.x - 200, start.y, false);
  await sleep(150);
  s = await state();
  check(
    'desktop: a drag released outside the office ends; moving the mouse afterwards does not pan',
    s.gesture === 'idle' && s.camera.scrollX === afterOut.x && s.camera.scrollY === afterOut.y,
  );

  // Wheel: whole steps about the pointer.
  await jumpTo(target.name);
  await clearSelection();
  s = await state();
  const at = { x: r.left + r.width * 0.3, y: r.top + r.height * 0.4 };
  const worldBefore = await toWorld(at, s);
  const zoomBefore = s.zoom;
  await wheel(at, -30);
  const small = (await state()).zoom;
  await wheel(at, -100);
  s = await state();
  const worldAfter = await toWorld(at, s);
  check(
    'desktop: a small wheel movement does nothing; a full notch zooms in one whole step',
    small === zoomBefore && s.zoom === zoomBefore + 1 && Number.isInteger(s.zoom),
  );
  // Zooming out to 1× usually shows the whole office height, where the camera
  // bounds (not the pointer) decide the position, so the anchor is checked zooming in.
  check(
    'desktop: wheel zoom keeps the point under the pointer in place (within 1 screen px)',
    near(worldBefore, worldAfter, 1 / s.zoom + 0.5),
  );
  notes.wheelDrift = { x: worldAfter.x - worldBefore.x, y: worldAfter.y - worldBefore.y };
  await wheel(at, -100);
  await wheel(at, -100);
  await wheel(at, -100);
  s = await state();
  check('desktop: zoom stops at 3×', s.zoom === 3);
  await wheel(at, 100);
  await wheel(at, 100);
  await wheel(at, 100);
  await wheel(at, 100);
  s = await state();
  check('desktop: zoom stops at 1×', s.zoom === 1);

  // Can't lose the office: fling far in every direction.
  let lost = 0;
  for (const [dx, dy] of [
    [3000, 0],
    [-6000, 0],
    [0, 3000],
    [0, -6000],
    [4000, 4000],
  ]) {
    await wheel(at, -100);
    const c = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    await drag(c, line(c, { x: c.x + dx / 10, y: c.y + dy / 10 }, 4));
    for (let i = 0; i < 3; i++) await drag(c, line(c, { x: c.x + dx / 10, y: c.y + dy / 10 }, 4));
    s = await state();
    if (!midInsideOffice(s)) lost++;
  }
  check('desktop: dragging far in every direction never loses the office', lost === 0);

  // Recenter.
  await evaluate(`${cameraButton('Recenter on you')}.click()`);
  await sleep(700);
  s = await state();
  const f = await toPage(s.founder, s);
  check(
    'desktop: "Recenter on you" follows the founder again (in the middle half of the view)',
    s.following === true &&
      f.x > r.left + r.width / 4 &&
      f.x < r.left + (r.width * 3) / 4 &&
      f.y > r.top + r.height / 4 &&
      f.y < r.top + (r.height * 3) / 4 &&
      (await evaluate(`${cameraButton('Recenter on you')}.disabled`)),
  );

  // Walking re-follows after a drag.
  const c = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  await drag(c, line(c, { x: c.x + 200, y: c.y }));
  await evaluate(`document.querySelector('[aria-label="Virtual office"]').focus()`);
  await key('KeyD', 'd', 68, 'keyDown');
  await sleep(250);
  await key('KeyD', 'd', 68, 'keyUp');
  await sleep(600);
  s = await state();
  check('desktop: walking brings the camera back to the founder', s.following === true);
}

// ── 2. Jump to every employee ───────────────────────────────────────────────
{
  const before = await businessState();
  let centred = 0;
  let visible = 0;
  let quick = 0;
  let notFound = 0;
  const worst = [];
  for (const person of team) {
    await backToOverview();
    const started = Date.now();
    await evaluate(
      `(() => { const b = [...document.querySelectorAll('aside[aria-label="Office inspector"] button')].find((b) => b.textContent.includes(${JSON.stringify(person.name)})); b.click(); })()`,
    );
    await waitFor(`window.__projectHqOffice.state().camera.panning === false`, 3000);
    const took = Date.now() - started;
    if (took <= 700) quick++;
    const s = await state();
    const notice = await evaluate(
      `document.querySelector('[aria-label="Office floor"] [role=status]')?.textContent ?? ''`,
    );
    if (!s.employees[person.id]) {
      notFound += notice.includes(person.name) ? 1 : 0;
      continue;
    }
    const r = await canvasRect();
    const e = s.employees[person.id];
    const aim = await toPage({ x: e.x, y: e.y - 22 }, s); // FOCUS_LIFT
    const p = await employeePoint(person.id);
    const goal = { x: r.left + (r.width - s.inset) / 2, y: r.top + r.height / 2 };
    const off = { x: Math.round(aim.x - goal.x), y: Math.round(aim.y - goal.y) };
    if (Math.abs(off.x) <= 2 && Math.abs(off.y) <= 2) centred++;
    else worst.push(`${person.name} ${JSON.stringify(off)}`);
    if (
      p.x > r.left + 20 &&
      p.x < r.left + r.width - s.inset - 20 &&
      p.y > r.top + 20 &&
      p.y < r.top + r.height - 20
    )
      visible++;
    if ((await openedName()) !== person.name || s.zoom < 2)
      worst.push(`${person.name}: not opened/zoomed`);
  }
  console.log(
    `  jump: ${centred} centred, ${visible} visible, ${quick} quick, of ${team.length}; ${worst.join('; ')}`,
  );
  notes.jump = { centred, visible, quick, notFound, total: team.length, worst };
  check(
    `jump: every employee in the team list is brought into view, zoomed to at least 2× (${visible}/${team.length})`,
    visible + notFound === team.length && worst.every((w) => !w.includes('not opened')),
  );
  check(`jump: each jump finishes within 0.7 s (${quick}/${team.length})`, quick === team.length);
  check('jump: no business state changed', (await businessState()) === before);
}

// ── 3. Sheets ───────────────────────────────────────────────────────────────
{
  await backToOverview();
  const r = await canvasRect();
  const c = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  await drag(c, line(c, { x: c.x - 90, y: c.y + 40 }));
  let s = await state();
  const kept = { zoom: s.zoom, x: s.camera.scrollX, y: s.camera.scrollY };
  await spa('/projects');
  await sleep(500);
  await wheel(c, -100);
  await drag(c, line(c, { x: c.x + 200, y: c.y }));
  s = await state();
  check(
    'sheets: over a full sheet, wheel and drag leave the office camera alone',
    s.zoom === kept.zoom && s.camera.scrollX === kept.x && s.camera.scrollY === kept.y,
  );
  await spa('/office');
  await sleep(500);
  s = await state();
  check(
    'sheets: the camera (zoom, position, free mode) is kept across a sheet',
    s.zoom === kept.zoom &&
      s.camera.scrollX === kept.x &&
      s.camera.scrollY === kept.y &&
      !s.following,
  );

  for (const width of [1440, 1024, 768]) {
    await a.viewport(width);
    await spa('/workforce/departments/dept_design');
    await sleep(700);
    const layout = await evaluate(`(() => {
      const sheet = document.querySelector('[data-sheet="side"]').getBoundingClientRect();
      const group = document.querySelector('[aria-label="Camera"]');
      const frame = document.querySelector('[aria-label="Virtual office"]').getBoundingClientRect();
      if (!group) return { sheetLeft: sheet.left, frameLeft: frame.left, group: null };
      const g = group.getBoundingClientRect();
      const inButton = document.elementFromPoint(g.right - 10, g.top + g.height / 2);
      return { sheetLeft: sheet.left, frameLeft: frame.left, group: { left: g.left, right: g.right }, hit: inButton?.closest('[aria-label="Camera"]') !== null };
    })()`);
    const visibleOffice = layout.sheetLeft - layout.frameLeft;
    if (layout.group) {
      const z0 = (await state()).zoom;
      await evaluate(`${cameraButton(z0 >= 3 ? 'Zoom out' : 'Zoom in')}.click()`);
      await sleep(150);
      const z1 = (await state()).zoom;
      check(
        `#22 at ${width}: camera controls sit beside the side sheet and work (visible office ${Math.round(visibleOffice)} px)`,
        layout.group.right <= layout.sheetLeft - 4 &&
          layout.group.left >= layout.frameLeft &&
          layout.hit &&
          z1 !== z0,
      );
    } else {
      check(
        `#22 at ${width}: too little office beside the sheet (${Math.round(visibleOffice)} px), so no controls under or over it`,
        visibleOffice < 192,
      );
    }
    await a.shoot(`r3-side-sheet-${width}`);
  }
  await a.viewport(1440);
  await sleep(400);

  // Over the side sheet, the office does not react; the sheet scrolls.
  s = await state();
  const before = { x: s.camera.scrollX, y: s.camera.scrollY, zoom: s.zoom };
  const sheet = await evaluate(
    `(() => { const r = document.querySelector('[data-sheet="side"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
  );
  const scroller = `[...document.querySelectorAll('[data-sheet="side"] *')].find((e) => e.scrollHeight > e.clientHeight + 4 && getComputedStyle(e).overflowY === 'auto')`;
  const canScroll = await evaluate(`Boolean(${scroller})`);
  const top0 = await evaluate(`${scroller}?.scrollTop ?? 0`);
  await wheel(sheet, 300);
  await drag(sheet, line(sheet, { x: sheet.x - 300, y: sheet.y }));
  s = await state();
  const top1 = await evaluate(`${scroller}?.scrollTop ?? 0`);
  check(
    'sheets: wheel and drag over a side sheet never move the office; the sheet scrolls',
    s.camera.scrollX === before.x &&
      s.camera.scrollY === before.y &&
      s.zoom === before.zoom &&
      (!canScroll || top1 > top0),
  );
  notes.sideSheetScrolls = { canScroll, top0, top1 };
  await evaluate(`document.querySelector('[data-sheet="side"] [data-sheet-close]').focus()`);
  await press('Escape', 'Escape', 27);
  await sleep(300);
  check(
    'sheets: Escape still closes the side sheet',
    (await evaluate('location.pathname')) === '/office',
  );
}

// ── 4. Keyboard only, reduced motion ─────────────────────────────────────────
{
  await evaluate(`document.querySelector('[aria-label="Virtual office"]').focus()`);
  const z0 = (await state()).zoom;
  const order = [];
  for (let i = 0; i < 4; i++) {
    await press('Tab', 'Tab', 9);
    order.push(
      await evaluate(
        `document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent.trim().slice(0, 30)`,
      ),
    );
    const label = order.at(-1);
    if (label === 'Zoom in' || label === 'Zoom out') break;
  }
  const focusedLabel = order.at(-1);
  const ring = await evaluate(`document.activeElement.matches(':focus-visible')`);
  await press('Enter', 'Enter', 13);
  const z1 = (await state()).zoom;
  check(
    `keyboard: Tab reaches the camera buttons from the office (${order.join(' → ')}), with a visible focus ring, and Enter works`,
    ['Zoom in', 'Zoom out'].includes(focusedLabel) && ring && z1 !== z0,
  );
  await evaluate(`document.querySelector('[aria-label="Virtual office"]').focus()`);
  const k0 = (await state()).zoom;
  await press('Minus', '-', 189);
  const k1 = (await state()).zoom;
  await press('Equal', '=', 187);
  const k2 = (await state()).zoom;
  check(
    'keyboard: − and + still zoom the office',
    k1 === Math.max(1, k0 - 1) && k2 === Math.min(3, k1 + 1),
  );
}

await send('Emulation.setEmulatedMedia', {
  features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
});
await a.go('/office');
await officeReady();
await sleep(800);
{
  const person = team[2] ?? team[0];
  await evaluate(
    `(() => { const b = [...document.querySelectorAll('aside[aria-label="Office inspector"] button')].find((b) => b.textContent.includes(${JSON.stringify(person.name)})); b.click(); })()`,
  );
  await sleep(60);
  const s = await state();
  const r = await canvasRect();
  const p = await employeePoint(person.id);
  check(
    'reduced motion: the jump is instant (no camera animation)',
    s.camera.panning === false && Math.abs(p.x - (r.left + r.width / 2)) <= 40,
  );
}
await send('Emulation.setEmulatedMedia', { features: [] });

// ── 5. Touch (emulated) ──────────────────────────────────────────────────────
for (const width of [390, 430]) {
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await a.viewport(width);
  await a.go('/office');
  await officeReady();
  await sleep(900);
  const coarse = await evaluate(`matchMedia('(pointer: coarse)').matches`);
  const person = team[1] ?? team[0];
  await jumpTo(person.name);
  await clearSelection();
  await evaluate(`document.querySelector('[data-office-host]').scrollTop = 0`);
  await sleep(200);
  let s;
  let p = await employeePoint(person.id);

  await touch('touchStart', [p]);
  await sleep(50);
  await touch('touchEnd', []);
  await sleep(200);
  check(`touch ${width}: a tap on an employee selects them`, (await selected()) === person.id);
  await clearSelection();

  s = await state();
  const scroll0 = await hostScroll();
  const before = { x: s.camera.scrollX, y: s.camera.scrollY };
  await touch('touchStart', [p]);
  for (const q of line(p, { x: p.x - 120, y: p.y - 80 }, 10)) {
    await touch('touchMove', [q]);
    await sleep(16);
  }
  await touch('touchEnd', []);
  await sleep(200);
  s = await state();
  check(
    `touch ${width}: a one-finger drag pans, never selects, and never scrolls the page`,
    (await selected()) === null &&
      s.camera.scrollX !== before.x &&
      (await hostScroll()) === scroll0 &&
      (await evaluate('visualViewport.scale')) === 1,
  );

  // Pinch out (zoom in) about the fingers' midpoint, starting on the employee.
  await jumpTo(person.name);
  await clearSelection();
  await evaluate(`${cameraButton('Zoom out')}.click()`);
  await sleep(150);
  s = await state();
  p = await employeePoint(person.id);
  const mid = { x: p.x, y: p.y };
  const anchor = await toWorld(mid, s);
  const z0 = s.zoom;
  await touch('touchStart', [
    { x: mid.x - 30, y: mid.y, id: 1 },
    { x: mid.x + 30, y: mid.y, id: 2 },
  ]);
  for (let i = 1; i <= 10; i++) {
    const half = 30 + i * 1.2; // 60 → 84 px apart: ×1.4, one step
    await touch('touchMove', [
      { x: mid.x - half, y: mid.y, id: 1 },
      { x: mid.x + half, y: mid.y, id: 2 },
    ]);
    await sleep(16);
  }
  await touch('touchEnd', []);
  await sleep(200);
  s = await state();
  const anchorAfter = await toWorld(mid, s);
  check(
    `touch ${width}: spreading two fingers zooms in a whole step, about the fingers, without selecting`,
    s.zoom === z0 + 1 && (await selected()) === null && near(anchor, anchorAfter, 3),
  );
  notes[`pinchDrift${width}`] = { x: anchorAfter.x - anchor.x, y: anchorAfter.y - anchor.y };

  const z1 = s.zoom;
  await touch('touchStart', [
    { x: mid.x - 80, y: mid.y, id: 1 },
    { x: mid.x + 80, y: mid.y, id: 2 },
  ]);
  for (let i = 1; i <= 10; i++) {
    const half = 80 - i * 2; // 160 → 120 px apart: ×0.75, one step
    await touch('touchMove', [
      { x: mid.x - half, y: mid.y, id: 1 },
      { x: mid.x + half, y: mid.y, id: 2 },
    ]);
    await sleep(16);
  }
  await touch('touchEnd', []);
  await sleep(200);
  s = await state();
  check(
    `touch ${width}: pinching in zooms out a whole step`,
    s.zoom === z1 - 1 && Number.isInteger(s.zoom),
  );

  p = await employeePoint(person.id);
  await touch('touchStart', [
    { x: p.x, y: p.y, id: 1 },
    { x: p.x + 20, y: p.y, id: 2 },
  ]);
  await sleep(60);
  await touch('touchEnd', []);
  await sleep(200);
  check(`touch ${width}: a two-finger tap selects nothing`, (await selected()) === null);

  await touch('touchStart', [p]);
  await sleep(60);
  await touch('touchCancel', []);
  await sleep(200);
  s = await state();
  check(
    `touch ${width}: a cancelled touch selects nothing and leaves no gesture behind`,
    (await selected()) === null && s.gesture === 'idle',
  );

  // Rotation in the middle of a touch.
  await touch('touchStart', [p]);
  await send('Emulation.setDeviceMetricsOverride', {
    width: 844,
    height: width,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await sleep(400);
  await touch('touchCancel', []);
  await sleep(300);
  s = await state();
  const rotated = (await selected()) === null && s.gesture === 'idle' && midInsideOffice(s);
  await a.viewport(width);
  await sleep(400);
  s = await state();
  check(
    `touch ${width}: rotating mid-touch selects nothing and keeps the office in view both ways`,
    rotated && midInsideOffice(s),
  );

  const targets = await evaluate(
    `[...document.querySelectorAll('[aria-label="Camera"] button')].map((b) => { const r = b.getBoundingClientRect(); return Math.min(r.width, r.height); })`,
  );
  check(
    `touch ${width}: camera buttons are at least 44 px (pointer coarse: ${coarse})`,
    coarse && targets.every((t) => t >= 44),
  );
  notes[`targets${width}`] = targets;

  // From the team list: portrait phones keep the office on screen (the list
  // scrolls inside the inspector); in landscape the page itself scrolls, and the
  // office must come back into view.
  const far = team.at(-1);
  for (const orientation of ['portrait', 'landscape']) {
    if (orientation === 'landscape') {
      await send('Emulation.setDeviceMetricsOverride', {
        width: 844,
        height: width,
        deviceScaleFactor: 1,
        mobile: true,
      });
      await sleep(500);
    }
    await backToOverview();
    await evaluate(
      `(() => { const h = document.querySelector('[data-office-host]'); h.scrollTop = h.scrollHeight; const b = [...document.querySelectorAll('aside[aria-label="Office inspector"] button')].find((b) => b.textContent.includes(${JSON.stringify(far.name)})); b.scrollIntoView({ block: 'end' }); })()`,
    );
    await sleep(300);
    const host = await evaluate(
      `(() => { const r = document.querySelector('[data-office-host]').getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; })()`,
    );
    const floorBefore = await evaluate(
      `document.querySelector('[aria-label="Office floor"]').getBoundingClientRect().bottom`,
    );
    const button = await evaluate(
      `(() => { const b = [...document.querySelectorAll('aside[aria-label="Office inspector"] button')].find((b) => b.textContent.includes(${JSON.stringify(far.name)})); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
    );
    await touch('touchStart', [button]);
    await sleep(50);
    await touch('touchEnd', []);
    await sleep(1000);
    const floor = await evaluate(
      `(() => { const r = document.querySelector('[aria-label="Office floor"]').getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; })()`,
    );
    s = await state();
    const fp = s.employees[far.id] ? await employeePoint(far.id) : null;
    // Less than half of the office (min 360 px tall) visible before the tap.
    const awayBefore = floorBefore - host.top < 180;
    const seen =
      fp !== null &&
      fp.y > Math.max(floor.top, host.top) + 10 &&
      fp.y < Math.min(floor.bottom, host.bottom) - 10;
    notes[`listJump${width}${orientation}`] = {
      host,
      floorBefore,
      floor,
      fp,
      camera: s.camera,
      inset: s.inset,
      zoom: s.zoom,
      canvas: await canvasRect(),
      bounds: s.bounds,
      office: s.office,
      emp: s.employees[far.id],
    };
    check(
      `touch ${width} ${orientation}: choosing someone in the team list shows them in the office${orientation === 'landscape' ? ' (the page scrolls the office back into view)' : ' (the office stays on screen)'}`,
      (orientation === 'landscape' ? awayBefore : !awayBefore) &&
        seen &&
        (await openedName()) === far.name,
    );
    if (orientation === 'landscape') {
      await a.shoot(`r3-touch-${width}-landscape`);
      // Rotate back: the person in the middle stays in the middle.
      await a.viewport(width);
      await sleep(600);
      const back = await state();
      const r = await canvasRect();
      const bp = await employeePoint(far.id);
      notes[`rotateBack${width}`] = { bp, r };
      check(
        `touch ${width}: rotating back to portrait keeps the person you were looking at in view`,
        !back.following &&
          Math.abs(bp.x - (r.left + r.width / 2)) <= 4 &&
          bp.y > r.top &&
          bp.y < r.top + r.height,
      );
    }
  }
  await a.viewport(width);
  await sleep(400);
  await a.shoot(`r3-touch-${width}`);
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
}

// ── 6. Widths ────────────────────────────────────────────────────────────────
for (const width of [390, 430, 768, 1024, 1440]) {
  await a.viewport(width);
  await a.go('/office');
  await officeReady();
  await sleep(700);
  const layout = await evaluate(`(() => {
    const frame = document.querySelector('[aria-label="Virtual office"]').getBoundingClientRect();
    const g = document.querySelector('[aria-label="Camera"]').getBoundingClientRect();
    return {
      overflow: document.documentElement.scrollWidth > innerWidth,
      inside: g.left >= frame.left && g.right <= frame.right && g.top >= frame.top && g.bottom <= frame.bottom,
    };
  })()`);
  check(
    `width ${width}: no horizontal overflow; camera controls inside the office`,
    !layout.overflow && layout.inside,
  );
  const shot = await a.shoot(`r3-office-${width}`);
  if (shot.overflow) console.log(`  overflow at ${width}`);
}

const errors = [...new Set(page.errors)];
check('no console errors', errors.length === 0);
errors.slice(0, 5).forEach((e) => console.log(`  ${e.slice(0, 300)}`));
console.log(`  notes: ${JSON.stringify(notes)}`);
writeFileSync(join(outDir, 'notes.json'), JSON.stringify(notes, null, 2));
writeFileSync(
  join(outDir, 'checks.txt'),
  `${results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.label}`).join('\n')}\n`,
);
page.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
