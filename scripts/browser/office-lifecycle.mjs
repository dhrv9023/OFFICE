// Office lifecycle verification. R2: the office is persistent, so (1) thirty sheet
// open/close cycles keep the same game, pause it under full sheets and leave
// nothing behind; (2, from R1.1) thirty real teardowns and re-creations (and
// fifteen during startup) leave nothing behind; (3) the office still works after. Run against the Vite dev server (it
// uses the development-only position handle). Read-only apart from the throwaway
// profile's own workspace.
//
// Usage: node scripts/browser/office-lifecycle.mjs <origin> <cdpPort> <outDir>

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, checks, connect, sleep } from './cdp.mjs';

const [origin, cdpPort, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const { check, results } = checks();
const CYCLES = 30;
const EARLY_CYCLES = 15;

const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const page = await connect(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
const { send, evaluate, waitFor } = page;
const a = app(page, origin, outDir);

const queryCount = async (protoExpr, fn = 'function () { return this.length; }') => {
  const proto = await send('Runtime.evaluate', { expression: protoExpr });
  const found = await send('Runtime.queryObjects', { prototypeObjectId: proto.result.objectId });
  const result = await send('Runtime.callFunctionOn', {
    objectId: found.objects.objectId,
    functionDeclaration: fn,
    returnByValue: true,
  });
  await send('Runtime.releaseObject', { objectId: found.objects.objectId });
  await send('Runtime.releaseObject', { objectId: proto.result.objectId });
  return result.result.value;
};
/** Listener counts by `target:type` (window, document, body). */
const listeners = async () => {
  const out = {};
  for (const target of ['window', 'document', 'document.body']) {
    const object = await send('Runtime.evaluate', { expression: target, objectGroup: 'lc' });
    const found = await send('DOMDebugger.getEventListeners', { objectId: object.result.objectId });
    for (const listener of found.listeners) {
      const key = `${target.replace('document.', '')}:${listener.type}`;
      out[key] = (out[key] ?? 0) + 1;
    }
  }
  await send('Runtime.releaseObjectGroup', { objectGroup: 'lc' });
  return out;
};
const snapshot = async () => {
  await send('Runtime.discardConsoleEntries');
  for (let i = 0; i < 3; i++) {
    await send('HeapProfiler.collectGarbage');
    await sleep(300);
  }
  const metrics = Object.fromEntries(
    (await send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]),
  );
  return {
    contexts: await queryCount('WebGLRenderingContext.prototype'),
    liveContexts: await queryCount(
      'WebGLRenderingContext.prototype',
      'function () { return this.filter((c) => !c.isContextLost()).length; }',
    ),
    listeners: await listeners(),
    windowHandlers: await evaluate(
      `({ onblur: window.onblur !== null, onfocus: window.onfocus !== null })`,
    ),
    textureCamera: await evaluate(`(() => {
      const camera = window.Phaser?.GameObjects?.Graphics?.TargetCamera;
      return camera ? { scene: camera.scene != null, renderList: camera.renderList.length } : null;
    })()`),
    heapMB: +(metrics.JSHeapUsedSize / 1048576).toFixed(1),
    jsListeners: metrics.JSEventListeners,
  };
};
const spa = (path) =>
  evaluate(
    `(history.pushState({}, '', ${JSON.stringify(path)}), dispatchEvent(new PopStateEvent('popstate')))`,
  );
const officeReady = () =>
  waitFor(
    `document.querySelector('[aria-label="Camera"]') && window.__projectHqOffice?.state()`,
    30000,
  );

const state = () => evaluate('window.__projectHqOffice?.state() ?? null');
const sheetCheck = () =>
  evaluate(
    `({ sheet: document.querySelector('[data-sheet]')?.dataset.sheet ?? null, host: document.querySelector('[data-office-host]')?.dataset.officeHost })`,
  );
const holdKeys = async (codes, ms) => {
  const key = (code, type) =>
    send('Input.dispatchKeyEvent', {
      type,
      code,
      key: code.slice(3).toLowerCase(),
      windowsVirtualKeyCode: code.charCodeAt(3),
    });
  for (const code of codes) await key(code, 'keyDown');
  await sleep(ms);
  for (const code of codes) await key(code, 'keyUp');
};

await send('Performance.enable');
await send('Page.navigate', { url: `${origin}/` });
await sleep(1500);
await a.viewport(1440);
await a.go('/');
await sleep(1000);

// ── 1. Baseline: the office mounted once, its game running ─────────────────────
await spa('/office');
await officeReady();
await sleep(800);
// Put the founder somewhere recognisable.
await evaluate(`document.querySelector('[aria-label="Virtual office"]').focus()`);
await a.walkTo(10.5, 8.5);
await sleep(500);
const placed = await state();
const first = placed;
// Warm-up: visit every sheet once (one-time initialisation of each page), then
// close one more so React lets go of the last page it rendered. Then the baseline.
// R4: the dashboard (a full sheet) moved from / to /dashboard; / is the office.
const SHEETS = [
  '/projects',
  '/approvals',
  '/tasks',
  '/workforce/departments/dept_design',
  '/dashboard',
];
for (const path of [...SHEETS, '/approvals']) {
  await spa(path);
  await sleep(300);
  await spa('/office');
  await sleep(200);
}
const base = await snapshot();
console.log(`  baseline: ${JSON.stringify(base)}`);

// ── 2. Thirty sheet open/close cycles: same game, paused when covered ─────────
const gameIds = new Set();
let pausedWhenCovered = 0;
let runningBeside = 0;
let wrongMode = 0;
let midSheets = null;
for (let i = 0; i < CYCLES; i++) {
  const path = SHEETS[i % SHEETS.length];
  await spa(path);
  await sleep(250);
  const shown = await sheetCheck();
  const s = await state();
  gameIds.add(s?.gameId);
  if (shown.sheet === 'full') {
    if (shown.host !== 'covered') wrongMode += 1;
    if (s?.paused && !s.loopRunning) pausedWhenCovered += 1;
  } else if (shown.sheet === 'side') {
    if (shown.host !== 'beside') wrongMode += 1;
    if (!s?.paused && s?.loopRunning) runningBeside += 1;
  }
  await spa('/office');
  await sleep(150);
  if (i === CYCLES / 2 - 1) {
    await spa('/approvals');
    await sleep(300);
    await spa('/office');
    await sleep(200);
    midSheets = await snapshot();
  }
}
const fullCount = [0, 1, 2, 3, 4].filter(
  (i) => !SHEETS[i].includes('approvals') && !SHEETS[i].includes('departments'),
).length;
const expectedFull = Math.ceil((CYCLES * fullCount) / SHEETS.length);
// As for the baseline: one more page so React releases the last one it rendered.
await spa('/approvals');
await sleep(300);
await spa('/office');
await sleep(200);
const afterSheets = await snapshot();
const kept = await state();
console.log(`  after ${String(CYCLES)} sheet cycles: ${JSON.stringify(afterSheets)}`);
check(
  `${String(CYCLES)} sheet cycles: no growth between cycle 15 and 30 (JS listeners ${String(afterSheets.jsListeners - midSheets.jsListeners)})`,
  afterSheets.jsListeners - midSheets.jsListeners <= 0 &&
    afterSheets.contexts - midSheets.contexts <= 0,
);
check(
  `${String(CYCLES)} sheet cycles: one game throughout (no re-creation)`,
  gameIds.size === 1 && gameIds.has(first.gameId) && kept.gameId === first.gameId,
);
check(`${String(CYCLES)} sheet cycles: every route in its sheet over the office`, wrongMode === 0);
check(
  `full sheets pause the office (${String(pausedWhenCovered)} of ${String(expectedFull)})`,
  pausedWhenCovered === expectedFull,
);
check(
  `side sheets leave it running (${String(runningBeside)} of ${String(CYCLES - expectedFull)})`,
  runningBeside === CYCLES - expectedFull,
);
check('the office runs again after the last sheet closes', !kept.paused && kept.loopRunning);
check(
  "the founder's position survives navigation",
  Math.abs(kept.col - placed.col) < 0.01 && Math.abs(kept.row - placed.row) < 0.01,
);

// Under a full sheet the office cannot take focus and its keys do nothing.
await spa('/projects');
await sleep(400);
const refused = await evaluate(
  `(() => { const f = document.querySelector('[aria-label="Virtual office"]'); f.focus(); return document.activeElement !== f && f.closest('[inert]') !== null; })()`,
);
const beforeKeys = await state();
await holdKeys(['KeyD'], 600);
const afterKeys = await state();
check(
  'under a full sheet the office is inert and ignores keys',
  refused && afterKeys.col === beforeKeys.col && afterKeys.row === beforeKeys.row,
);
await spa('/office');
await sleep(300);

// ── 3. Thirty real teardowns and re-creations, then fifteen during startup ────
const created = new Set([first.gameId]);
for (let i = 0; i < CYCLES; i++) {
  await evaluate('window.__projectHqOfficeRemount()');
  await waitFor(
    `window.__projectHqOffice?.state() && window.__projectHqOffice.state().gameId !== ${String([...created].at(-1))}`,
    30000,
  );
  created.add((await state()).gameId);
  await sleep(150);
}
const afterFull = await snapshot();
console.log(`  after ${String(CYCLES)} teardowns: ${JSON.stringify(afterFull)}`);
check(`${String(CYCLES)} teardowns: each created a new game`, created.size === CYCLES + 1);
for (let i = 0; i < EARLY_CYCLES; i++) {
  await evaluate('window.__projectHqOfficeRemount()');
  await sleep(i % 3 === 0 ? 0 : 40 * (i % 5));
}
await waitFor(`window.__projectHqOffice?.state()`, 30000);
await sleep(1500);
const afterEarly = await snapshot();
console.log(`  after ${String(EARLY_CYCLES)} early teardowns: ${JSON.stringify(afterEarly)}`);

const delta = (after, key) => (after.listeners[key] ?? 0) - (base.listeners[key] ?? 0);
for (const [label, after] of [
  [`${String(CYCLES)} sheet cycles`, afterSheets],
  [`${String(CYCLES)} teardowns`, afterFull],
  [`${String(EARLY_CYCLES)} early teardowns`, afterEarly],
]) {
  check(
    `${label}: no WebGL context retained (${String(after.contexts - base.contexts)} extra)`,
    after.contexts - base.contexts <= 0,
  );
  check(
    `${label}: no visibilitychange listener retained`,
    delta(after, 'document:visibilitychange') <= 0,
  );
  const body = Object.keys(after.listeners)
    .filter((k) => k.startsWith('body:'))
    .reduce((n, k) => n + delta(after, k), 0);
  check(`${label}: no body listener retained`, body <= 0);
  const win = Object.keys(after.listeners)
    .filter((k) => k.startsWith('window:'))
    .reduce((n, k) => n + delta(after, k), 0);
  check(`${label}: no window listener retained`, win <= 0);
  check(
    `${label}: all JS listeners back to the baseline (${String(after.jsListeners - base.jsListeners)})`,
    after.jsListeners - base.jsListeners <= 0,
  );
  check(
    `${label}: Phaser's texture camera holds only the live game's objects`,
    after.textureCamera === null ||
      after.textureCamera.renderList <= (base.textureCamera?.renderList ?? 0),
  );
}

// ── 4. The re-created office still works ──────────────────────────────────────
await evaluate(`document.querySelector('[aria-label="Virtual office"]').focus()`);
const before = await state();
check('the re-created office reports a position', before && Number.isFinite(before.col));
await a.walkTo(1.5, 8.5);
// Hold W+D (straight up one tile row) for 1.5 s into the corridor's back wall at
// row 7 (no door at col 1.5): collision must stop the founder there.
await holdKeys(['KeyW', 'KeyD'], 1500);
const blocked = await evaluate('window.__projectHqOffice.state()');
check(
  'walking works and collision stops the founder at a wall',
  blocked.row >= 6.9 && blocked.row < 8.5,
);
await a.walkTo(3.5, 4.6);
await a.tap('KeyE');
await sleep(600);
const inspector = await a.inspector();
check('interacting with an employee opens their profile', inspector.includes('Alex Morgan'));
await a.click(a.button('Zoom in'));
await sleep(300);
const zoomed = (await state()).zoom;
check('the zoom control reaches the new game', zoomed === 3);
await a.shoot('remounted-office');

const errors = [...new Set(page.errors)];
check('no console errors or exceptions in any cycle', errors.length === 0);
errors.slice(0, 5).forEach((error) => console.log(`  ${error.slice(0, 300)}`));
writeFileSync(
  join(outDir, 'lifecycle.json'),
  JSON.stringify({ base, afterSheets, afterFull, afterEarly }, null, 2),
);
writeFileSync(
  join(outDir, 'checks.txt'),
  `${results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.label}`).join('\n')}\n`,
);
page.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
