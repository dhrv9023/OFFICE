// R7.4 off-screen attention buttons, in the real office with real (CDP) input.
// Records are real (commands, gateway, run recorder); who should have a button is
// worked out here, independently, from each sprite's marker box on the canvas.
//  1. states that ask nothing of the founder never get a button;
//  2. five people who need the founder, at seven sizes, at rest, after drags to the
//     corners and at each zoom: exactly the people whose marker is not fully
//     visible, inside the office, touching no control and no other button, full
//     names, arrows true, 44 px on touch; screenshots;
//  3. a marker cut off at each of the four edges gets a button, whole it has none;
//  4. a moving camera: bounded reports, no element added or removed; still: none;
//  5. choosing one = choosing the person in People; keyboard; focus never lost;
//  6. a phone's employee card hides them and closing it brings them back;
//  7. an approval expires: marker and button go at once, the record stays;
//  8. resolved and changed while off screen; moved to another seat;
//  9. too little room: "+N" lists everyone else, each choosable;
// 10. beside a side sheet; reduced motion;
// 11. ten teardowns and restarts during startup: no old positions, nothing left
//     behind; covered and back.
// Emulated viewports and touch are not real devices.
//
// Usage: node scripts/browser/offscreen.mjs <origin> <cdpPort> <outDir>

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, checks, connect, ledgerLine, sleep } from './cdp.mjs';

const [origin, cdpPort, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const { check, error, results } = checks();
const notes = {};

const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const page = await connect(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
const { send, evaluate, waitFor } = page;
const a = app(page, origin, outDir);
// R7.7: counts React commits, the way its developer tools do.
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `window.__commits = 0; window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, isDisabled: false, renderers: new Map(), inject() { return 1; }, checkDCE() {}, onScheduleFiberRoot() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onCommitFiberRoot() { window.__commits += 1; } };`,
});

const ID = {
  Alex: 'emp_alex_morgan',
  Sarah: 'emp_sarah_chen',
  Ryan: 'emp_ryan_miller',
  Daniel: 'emp_daniel_kim',
  Emma: 'emp_emma_wilson',
};
const FULL = {
  Alex: 'Alex Morgan',
  Sarah: 'Sarah Chen',
  Ryan: 'Ryan Miller',
  Daniel: 'Daniel Kim',
  Emma: 'Emma Wilson',
};
const FIRST = Object.fromEntries(Object.entries(ID).map(([name, id]) => [id, name]));
const ASKS = ['failed', 'waiting_for_approval', 'blocked'];
/** The canvas lets go at its bounds, so these drags end in the office's corners. */
const CORNERS = [
  ['as is', 0, 0],
  ['top left', 3000, 3000],
  ['top right', -6000, 0],
  ['bottom right', 0, -6000],
  ['bottom left', 6000, 0],
];
const scene = () => evaluate('window.__projectHqOffice?.state() ?? null');
const inApp = (body) =>
  a.run(`
    const { gatewayFor, runRecorder } = await import('/src/commands/index.ts');
    const { getWorkspace } = await import('/src/stores/workspace.ts');
    const { defaultGrants } = await import('/src/domain/rules/access.ts');
    const ok = (r) => { if (!r.ok) throw new Error(r.error.message); return r.value; };
    const recordFailedRun = (employeeId) => {
      const now = new Date().toISOString();
      const run = { id: runRecorder.newId(), employeeId, origin: 'instruction', instruction: 'Do the work.', messageId: null, retryOf: null, continuesRunId: null, link: null, status: 'preparing', providerId: null, model: '', startedAt: now, updatedAt: now, endedAt: null, iterations: 0, activeMs: 0, usage: { inputTokens: 0, outputTokens: 0, costUsd: null }, steps: [], pendingExecutionIds: [], result: '', error: null, transcript: [], plan: null, deliverable: null, toolCalls: 0 };
      ok(runRecorder.record(run));
      ok(runRecorder.record({ ...run, status: 'failed', endedAt: now, error: { code: 'provider_unavailable', message: 'The model did not answer.' }, deliverable: { objective: 'Do the work.', summary: 'The run ended early.', findings: [], recommendations: [], outstanding: [], completedSteps: [], failedSteps: [], actions: [], entityIds: [], status: 'failed', author: 'runtime', createdAt: now } }));
    };
    ${body}`);
const section = async (name, body) => {
  try {
    await body();
  } catch (err) {
    error(name, err);
    await send('Emulation.setEmulatedMedia', { features: [] });
    await mouse('mouseReleased', 5, 5, 0);
  }
};

// ── Input and camera ─────────────────────────────────────────────────────────
let viewHeight = 900;
const size = async (width, height, touch) => {
  viewHeight = height;
  await send('Emulation.setTouchEmulationEnabled', {
    enabled: touch,
    maxTouchPoints: touch ? 5 : 1,
  });
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: touch ? 3 : 1,
    mobile: touch,
  });
  await sleep(900); // Phaser checks its size twice a second
};
const mouse = (type, x, y, buttons = 1) =>
  send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
const key = async (k, code, vk, text) => {
  const event = { key: k, code, windowsVirtualKeyCode: vk };
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...event, ...(text ? { text } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
  await sleep(120);
};
const click = async (selector) => {
  const at = await evaluate(
    `(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r && { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
  );
  if (!at) throw new Error(`nothing to click: ${selector}`);
  await mouse('mousePressed', at.x, at.y);
  await mouse('mouseReleased', at.x, at.y, 0);
  await sleep(120);
};
/** Moves the view with the mouse by (dx, dy) canvas pixels, in as many drags as it takes. */
const drag = async (dx, dy, { steps = 12, hold = 0 } = {}) => {
  const box = await evaluate(
    `(() => { const r = document.querySelector('[aria-label="Virtual office"] canvas').getBoundingClientRect(); return { x: r.left, y: r.top, h: r.height }; })()`,
  );
  const s = await scene();
  const shown = Math.min(box.h, viewHeight - box.y);
  const spanX = s.visibleRight * 0.4;
  const spanY = shown * 0.3;
  let restX = dx;
  let restY = dy;
  while (Math.abs(restX) > 0.5 || Math.abs(restY) > 0.5) {
    const mx = Math.max(-spanX, Math.min(spanX, restX));
    const my = Math.max(-spanY, Math.min(spanY, restY));
    const x0 = box.x + s.visibleRight / 2 - mx / 2;
    const y0 = box.y + shown / 2 - my / 2;
    await mouse('mouseMoved', x0, y0, 0);
    await mouse('mousePressed', x0, y0);
    for (let i = 1; i <= steps; i++) {
      await mouse('mouseMoved', x0 + (mx * i) / steps, y0 + (my * i) / steps);
      if (hold) await sleep(hold);
    }
    await mouse('mouseReleased', x0 + mx, y0 + my, 0);
    restX -= mx;
    restY -= my;
  }
};
/** Until the scene has nothing more to report. */
const settle = async () => {
  let last = -1;
  for (let i = 0; i < 60; i++) {
    const s = await scene();
    if (s && s.markerReports === last && !s.camera.panning) break;
    last = s?.markerReports ?? -1;
    await sleep(170);
  }
  await sleep(140);
};
const open = async (theme = 'dark') => {
  await a.go('/office', theme);
  await waitFor(
    `window.__projectHqOffice?.state()?.employees?.emp_emma_wilson && document.querySelector('[data-attention-overlay]')`,
    40000,
  );
  await sleep(700);
};
const spa = (path) =>
  evaluate(
    `(history.pushState({}, '', ${JSON.stringify(path)}), dispatchEvent(new PopStateEvent('popstate')))`,
  );
const cardOf = () =>
  evaluate(`document.querySelector('[data-employee-card]')?.dataset.employeeCard ?? null`);
const cameraOf = async () => {
  const s = await scene();
  return `${String(s.zoom)}/${String(Math.round(s.camera.scrollX))}/${String(Math.round(s.camera.scrollY))}`;
};
const hasButton = (id) => evaluate(`Boolean(document.querySelector('[data-attention="${id}"]'))`);
/** Moves the view until this person has a button. */
const farFrom = async (id) => {
  for (const [, dx, dy] of CORNERS) {
    if (dx || dy) await drag(dx, dy, { steps: 4 });
    await settle();
    if (await hasButton(id)) return;
  }
  throw new Error(`${FIRST[id]} never gets a button`);
};

// ── What must hold ───────────────────────────────────────────────────────────
/** What is on the page now, relative to the canvas. */
const seen = () =>
  evaluate(`(() => {
    const frame = document.querySelector('[aria-label="Virtual office"]');
    const c = frame?.querySelector('canvas')?.getBoundingClientRect();
    if (!c) return null;
    const rel = (e) => { const r = e.getBoundingClientRect(); return { left: r.left - c.left, top: r.top - c.top, right: r.right - c.left, bottom: r.bottom - c.top }; };
    const buttons = [...frame.querySelectorAll('[data-attention]')].map((b) => {
      const label = b.querySelector('span');
      const m = new DOMMatrix(getComputedStyle(b.querySelectorAll('svg')[1]).transform);
      return { id: b.dataset.attention, state: b.dataset.attentionState, ...rel(b), text: label.textContent, cut: label.scrollWidth > label.clientWidth + 0.5 || b.scrollWidth > b.clientWidth + 0.5, angle: Math.atan2(m.b, m.a) * 180 / Math.PI, name: b.getAttribute('aria-label') };
    });
    const more = frame.querySelector('[data-attention-more]');
    const controls = [...frame.querySelectorAll('[data-office-overlay]')].map((e) => ({ what: e.dataset.officeOverlay, ...rel(e) })).filter((r) => r.right > r.left);
    return { width: c.width, height: c.height, buttons, more: more && { count: Number(more.dataset.attentionMore), ...rel(more) }, controls };
  })()`);
/** Everyone's primary state, straight from the domain rule. */
const states = () =>
  evaluate(`(async () => {
    const { deriveWorkforceActivity } = await import('/src/domain/rules/employeeActivity.ts');
    const { getWorkspace } = await import('/src/stores/workspace.ts');
    const { getRuns } = await import('/src/stores/runs.ts');
    const { usePreferences } = await import('/src/stores/preferencesStore.ts');
    const map = deriveWorkforceActivity({ state: getWorkspace(), runs: getRuns(), seenFailedRuns: new Set(usePreferences.getState().seenFailedRuns), now: new Date().toISOString() });
    return Object.fromEntries([...map].map(([id, x]) => [id, x.primary]));
  })()`);
const hits = (p, q) =>
  p.left < q.right - 0.5 &&
  q.left < p.right - 0.5 &&
  p.top < q.bottom - 0.5 &&
  q.top < p.bottom - 0.5;

/** Everything that must hold whenever the office is at rest. */
const verify = async (touch) => {
  await settle();
  const [s, d, primary] = [await scene(), await seen(), await states()];
  const problems = [];
  const expected = Object.entries(s.markers)
    .filter(
      ([id, m]) =>
        ASKS.includes(primary[id]) &&
        m &&
        !(
          m.left >= -0.5 &&
          m.top >= -0.5 &&
          m.right <= s.visibleRight + 0.5 &&
          m.bottom <= d.height + 0.5
        ),
    )
    .map(([id]) => id)
    .sort();
  const shown = d.buttons.map((b) => b.id).sort();
  const total = shown.length + (d.more?.count ?? 0);
  const right = d.more
    ? total === expected.length && shown.every((id) => expected.includes(id))
    : JSON.stringify(shown) === JSON.stringify(expected);
  if (!right) {
    const names = (ids) => ids.map((id) => FIRST[id]).join(',') || 'nobody';
    problems.push(
      `shows ${names(shown)} +${String(d.more?.count ?? 0)}, should ${names(expected)}`,
    );
  }
  const boxes = [...d.buttons, ...(d.more ? [{ id: 'more', ...d.more }] : [])];
  for (const b of boxes) {
    const who = FIRST[b.id] ?? b.id;
    if (
      b.left < -0.5 ||
      b.top < -0.5 ||
      b.right > s.visibleRight + 0.5 ||
      b.bottom > d.height + 0.5
    )
      problems.push(`${who} outside the office`);
    for (const c of d.controls) if (hits(b, c)) problems.push(`${who} on ${c.what}`);
    for (const o of boxes)
      if (o !== b && hits(b, o)) problems.push(`${who} on ${FIRST[o.id] ?? o.id}`);
    if (touch && b.bottom - b.top < 43.5) problems.push(`${who} under 44 px`);
    if (b.cut) problems.push(`${who} name cut`);
  }
  for (const b of d.buttons) {
    const m = s.markers[b.id];
    const dx = (m.left + m.right) / 2 - (b.left + b.right) / 2;
    const dy = (m.top + m.bottom) / 2 - (b.top + b.bottom) / 2;
    const off = Math.abs(((b.angle - (Math.atan2(dy, dx) * 180) / Math.PI + 540) % 360) - 180);
    if (off > 5) problems.push(`${FIRST[b.id]} arrow off by ${off.toFixed(0)} degrees`);
    if (b.state !== primary[b.id])
      problems.push(`${FIRST[b.id]} says ${b.state}, is ${primary[b.id]}`);
  }
  return { problems, shown, expected, s, d, total };
};
const why = (problems) => (problems.length ? ` — ${problems.slice(0, 4).join('; ')}` : '');

await send('Page.navigate', { url: `${origin}/` });
await sleep(1800);
await evaluate(`localStorage.setItem('project-hq:office-intro-seen', 'true')`);
await send('Performance.enable');
await size(1440, 900, false);
await open();

// ── 1. States that ask nothing ───────────────────────────────────────────────
const made = {};
await section('1. nothing asked', async () => {
  Object.assign(
    made,
    await inApp(`
      const p = ok(commands.createProject(me, { name: 'Launch' }));
      const make = (title, assigneeId, departmentId) => ok(commands.createTask(me, { projectId: p.id, departmentId, title, assigneeId })).id;
      const ryan = make('Build header', '${ID.Ryan}', 'dept_frontend');
      ok(commands.changeTaskStatus(me, { taskId: ryan, status: 'in_progress' }));
      const daniel = make('Ship report', '${ID.Daniel}', 'dept_backend');
      ok(commands.updateAccessProfile(me, { employeeId: '${ID.Daniel}', status: 'suspended' }));
      const m = ok(commands.scheduleMeeting(me, { title: 'Sync', participantIds: ['${ID.Emma}'], roomId: 'room_meeting', startsAt: '2026-12-10T10:00', durationMinutes: 30 }));
      ok(commands.startMeeting(me, { meetingId: m.id }));
      const emma = make('Test plan', '${ID.Emma}', 'dept_qa');
      const alex = make('Old checklist', '${ID.Alex}', 'dept_management');
      return { project: p.id, ryan, daniel, emma, alex, meeting: m.id };`),
  );
  let shown = 0;
  for (const [, dx, dy] of CORNERS) {
    if (dx || dy) await drag(dx, dy, { steps: 4 });
    const v = await verify(false);
    shown += v.total + v.problems.length;
  }
  const reports = (await scene()).markerReports;
  const now = await states();
  notes.nothingAsked = { states: now, reports };
  check(
    `${Object.values(now).join(', ')}: no button in any corner, and the scene reports no positions (${String(reports)})`,
    shown === 0 && reports === 0,
  );
});

// ── 2. Five people who need the founder, at every size ───────────────────────
await section('2. sizes', async () => {
  await inApp(`
    ok(commands.completeMeeting(me, { meetingId: '${made.meeting}' }));
    ok(commands.updateAccessProfile(me, { employeeId: '${ID.Daniel}', status: 'active' }));
    ok(commands.changeTaskStatus(me, { taskId: '${made.ryan}', status: 'blocked', reason: 'Waiting for logos' }));
    ok(commands.changeTaskStatus(me, { taskId: '${made.emma}', status: 'blocked', reason: 'No environment' }));
    ok(commands.updateAccessProfile(me, { employeeId: '${ID.Alex}', status: 'active', grants: [...defaultGrants({ departmentId: 'dept_management' }), { permission: 'task.delete', scope: 'any', requiresApproval: true }] }));
    ok(gatewayFor('${ID.Alex}').request({ type: 'deleteTask', input: { taskId: '${made.alex}' } }, { requestId: 'r1', reason: 'Old' }));
    recordFailedRun('${ID.Sarah}');
    recordFailedRun('${ID.Daniel}');`);
  const primary = await states();
  check(
    `all five need the founder, in all three states (${Object.entries(primary)
      .map(([id, p]) => `${FIRST[id]} ${p}`)
      .join(', ')})`,
    Object.values(primary).every((p) => ASKS.includes(p)) &&
      new Set(Object.values(primary)).size === 3,
  );
  notes.sizes = {};
  for (const [name, width, height, touch] of [
    ['1440x900', 1440, 900, false],
    ['1024x768', 1024, 768, false],
    ['768x1024', 768, 1024, true],
    ['430x932', 430, 932, true],
    ['390x844', 390, 844, true],
    ['844x390', 844, 390, true],
    ['360x740', 360, 740, true],
  ]) {
    await size(width, height, touch);
    await open();
    const bad = [];
    let most = 0;
    let looked = 0;
    const look = async (where) => {
      const v = await verify(touch);
      looked += 1;
      most = Math.max(most, v.total);
      bad.push(...v.problems.map((p) => `${where}: ${p}`));
      return v;
    };
    const first = await look('at rest');
    await a.shoot(`offscreen-${name}`);
    let crowded = 0;
    for (const zoom of [1, 2, 3]) {
      for (let i = 0; i < 3 && (await scene()).zoom !== zoom; i++) {
        const label = zoom > (await scene()).zoom ? 'Zoom in' : 'Zoom out';
        await evaluate(
          `document.querySelector('[aria-label="Camera"] [aria-label="${label}"]').click()`,
        );
        await sleep(120);
      }
      for (const [corner, dx, dy] of CORNERS) {
        if (dx || dy) await drag(dx, dy, { steps: 4 });
        const v = await look(`${String(zoom)}x ${corner}`);
        if (zoom === 3 && corner === 'top right') {
          crowded = v.total;
          await a.shoot(`offscreen-${name}-crowded`);
        }
      }
    }
    notes.sizes[name] = { atRest: first.total, crowded, most, bad };
    check(
      `${name}: exactly the right people in ${String(looked)} camera positions (up to ${String(most)} at once), no overlap, full names, true arrows${why(bad)}`,
      bad.length === 0 && most >= 3,
    );
  }
  await size(1440, 900, false);
  await open('light');
  await settle();
  await a.shoot('offscreen-1440x900-light');
  await open();
});

// ── 3. A marker cut off at each edge ─────────────────────────────────────────
await section('3. clipping', async () => {
  const got = {};
  for (const [edge, pick] of [
    ['left', (m) => [-m.left - 10, 0]],
    ['right', (m, v) => [v.right - m.right + 10, 0]],
    ['top', (m) => [0, -m.top - 8]],
    ['bottom', (m, v) => [0, v.bottom - m.bottom + 8]],
  ]) {
    await open();
    // Zoomed in, so the camera's own limits leave every edge within reach.
    for (let i = 0; i < 3 && (await scene()).zoom < 3; i++) {
      await evaluate(
        `document.querySelector('[aria-label="Camera"] [aria-label="Zoom in"]').click()`,
      );
      await sleep(120);
    }
    await evaluate(
      `(async () => { const { useUiStore } = await import('/src/stores/uiStore.ts'); useUiStore.getState().requestEmployeeFocus('${ID.Ryan}'); })()`,
    );
    const whole = await verify(false);
    const view = { right: whole.s.visibleRight, bottom: whole.d.height };
    const [dx, dy] = pick(whole.s.markers[ID.Ryan], view);
    await drag(dx, dy, { steps: 10 });
    const cut = await verify(false);
    const m = cut.s.markers[ID.Ryan];
    got[edge] = {
      wholeHasButton: whole.shown.includes(ID.Ryan),
      cutHasButton: cut.shown.includes(ID.Ryan),
      partly: m.right > 0 && m.left < view.right && m.bottom > 0 && m.top < view.bottom,
      marker: m,
      problems: [...whole.problems, ...cut.problems],
    };
  }
  notes.clipping = got;
  const wrong = Object.entries(got)
    .filter(([, g]) => g.wholeHasButton || !g.cutHasButton || !g.partly || g.problems.length)
    .map(([edge, g]) => `${edge} ${JSON.stringify(g)}`);
  check(
    `a marker partly cut at the left, right, top and bottom gets a button while part of it still shows; whole, it has none${why(wrong)}`,
    wrong.length === 0,
  );
});

// ── 4. Moving and still ──────────────────────────────────────────────────────
await section('4. updates', async () => {
  await open();
  await settle();
  const counters = () =>
    evaluate(
      '({ nodes: __m.nodes, styles: __m.styles, frames: __m.frames, commits: __commits - __m.commits })',
    );
  await evaluate(`(() => {
    window.__m = { nodes: 0, styles: 0, frames: 0, commits: __commits, on: true };
    new MutationObserver((list) => { for (const r of list) __m[r.type === 'childList' ? 'nodes' : 'styles'] += 1; })
      .observe(document.querySelector('[data-attention-overlay]'), { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
    const frame = () => { __m.frames += 1; if (__m.on) requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
  })()`);
  const before = (await scene()).markerReports;
  await sleep(5000);
  const still = { reports: (await scene()).markerReports - before, ...(await counters()) };
  await evaluate('Object.assign(__m, { nodes: 0, styles: 0, frames: 0, commits: __commits })');
  const start = (await scene()).markerReports;
  const t0 = Date.now();
  // Small drags to and fro, so the set of people does not change.
  for (let i = 0; i < 4; i++) {
    await drag(60, 0, { steps: 20, hold: 14 });
    await drag(-60, 0, { steps: 20, hold: 14 });
  }
  const seconds = (Date.now() - t0) / 1000;
  await settle();
  const moved = {
    reports: (await scene()).markerReports - start,
    seconds,
    ...(await counters()),
  };
  await evaluate('__m.on = false');
  notes.updates = { still, moved };
  const v = await verify(false);
  check(
    `camera still for 5 s with buttons shown: nothing reported, nothing changed (${JSON.stringify(still)})`,
    still.reports === 0 && still.nodes === 0 && still.styles === 0,
  );
  check(
    `camera moving for ${seconds.toFixed(1)} s: ${String(moved.reports)} reports over ${String(moved.frames)} frames (at most 31 a second), ${String(moved.commits)} React commits, no button added or removed, right at the end${why(v.problems)}`,
    // R7.7: three times as many reports as in R7.4 (10 a second), but they move the buttons
    // without React, which used to commit once for each. The commits left are the page's own.
    moved.reports > 3 &&
      moved.reports <= Math.ceil(seconds * 31) + 3 &&
      moved.reports < moved.frames / 2 &&
      moved.commits <= 10 &&
      moved.nodes === 0 &&
      v.problems.length === 0,
  );
});

// ── 5. Choosing ──────────────────────────────────────────────────────────────
await section('5. choosing', async () => {
  const bad = [];
  for (const [name, id] of Object.entries(ID)) {
    await open();
    await farFrom(id);
    await click(`[data-attention="${id}"]`);
    const after = await verify(false);
    const byButton = { card: await cardOf(), camera: await cameraOf() };
    // The same person from People, in a fresh office.
    await open();
    await farFrom(id);
    await evaluate(
      `[...document.querySelectorAll('nav[aria-label="Main"] button')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith('People')).click()`,
    );
    await waitFor(`document.querySelector('[role=dialog][aria-label="People"]')`);
    await evaluate(
      `[...document.querySelectorAll('[role=dialog][aria-label="People"] li button')].find((b) => b.getAttribute('aria-label').startsWith('${FULL[name]},')).click()`,
    );
    await settle();
    const byPeople = { card: await cardOf(), camera: await cameraOf() };
    if (byButton.card !== id) bad.push(`${name}: card ${String(byButton.card)}`);
    if (after.shown.includes(id)) bad.push(`${name} still has a button`);
    if (JSON.stringify(byButton) !== JSON.stringify(byPeople))
      bad.push(`${name}: ${JSON.stringify(byButton)}, from People ${JSON.stringify(byPeople)}`);
  }
  check(
    `each of the five, chosen by their button: their card opens and they come into view, the same card and camera as from People${why(bad)}`,
    bad.length === 0,
  );

  // A drag chooses nobody, even when it ends on the button it began on (in R7.4 a button
  // gliding along under a fast drag was "clicked" and opened a card).
  await open();
  await settle();
  const held = await evaluate(`(() => {
    const b = document.querySelector('[data-attention]');
    const r = b.getBoundingClientRect();
    window.__clicks = 0;
    addEventListener('click', (e) => { if (b.contains(e.target)) window.__clicks += 1; }, true);
    return { left: r.left + 12, right: r.right - 12, y: r.top + r.height / 2 };
  })()`);
  const still = await cameraOf();
  await mouse('mousePressed', held.left, held.y);
  await mouse('mouseMoved', held.right, held.y);
  await mouse('mouseReleased', held.right, held.y, 0);
  await settle();
  const dragged = {
    clicks: await evaluate('window.__clicks'),
    card: await cardOf(),
    moved: (await cameraOf()) !== still,
  };
  check(
    `a drag that begins and ends on one button chooses nobody, though the browser calls it a click (${JSON.stringify(dragged)})`,
    dragged.clicks === 1 && dragged.card === null && !dragged.moved,
  );

  for (const [k, code, vk, text] of [
    ['Enter', 'Enter', 13, String.fromCharCode(13)],
    [' ', 'Space', 32, ' '],
  ]) {
    await open();
    await settle();
    await evaluate(`document.querySelector('[aria-label="Virtual office"]').focus()`);
    let id = null;
    for (let i = 0; i < 12 && !id; i++) {
      await key('Tab', 'Tab', 9);
      id = await evaluate(`document.activeElement?.dataset?.attention ?? null`);
    }
    const at = await evaluate(
      `(() => { const e = document.activeElement; const s = getComputedStyle(e); return { ring: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 1, label: e.getAttribute('aria-label') }; })()`,
    );
    await key(k, code, vk, text);
    await settle();
    const focus = await evaluate(
      `document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName`,
    );
    check(
      `keyboard: Tab reaches "${String(at.label)}" with a visible focus ring, ${code} opens their card, and the focus goes to the office, not the page (${String(focus)})`,
      id !== null && at.ring && (await cardOf()) === id && focus === 'Virtual office',
    );
  }
});

// ── 6. A phone's employee card ───────────────────────────────────────────────
const openCard = async (where) => {
  await evaluate(
    `[...document.querySelectorAll('aside[aria-label="Office inspector"] li button')].find((b) => b.textContent.includes('Alex Morgan')).click()`,
  );
  await waitFor(`document.querySelector('[data-card-sheet="${where}"]')`);
  await settle();
};
const closeCard = () =>
  evaluate(`document.querySelector('[data-card-sheet] button[aria-label^="Close"]').click()`);
await section('6. phone card', async () => {
  await size(390, 844, true);
  await open();
  const records = () =>
    a.workspace(
      `JSON.stringify({ a: w.approvals, t: w.tasks, n: w.notifications, r: w.runs, p: w.plans, s: localStorage.getItem('project-hq:seen-failed-runs') })`,
    );
  const before = await verify(true);
  const was = await records();
  await openCard('bottom');
  const hidden = await seen();
  await a.shoot('offscreen-390x844-card-open');
  await closeCard();
  const back = await verify(true);
  check(
    `the card at the bottom hides every button (${String(before.total)} → ${String(hidden.buttons.length)}); closing it brings the right ones back (${String(back.total)}); no approval, task, run, notification or "seen" mark changed${why([...before.problems, ...back.problems])}`,
    before.total >= 3 &&
      before.problems.length === 0 &&
      hidden.buttons.length === 0 &&
      !hidden.more &&
      back.total > 0 &&
      back.problems.length === 0 &&
      (await records()) === was,
  );
  // Open again: the camera moves, something changes, the window changes size.
  await openCard('bottom');
  await drag(80, 60, { steps: 4 });
  await inApp(
    `ok(commands.changeTaskStatus(me, { taskId: '${made.ryan}', status: 'todo' })); ok(commands.changeTaskStatus(me, { taskId: '${made.ryan}', status: 'blocked', reason: 'Waiting for logos' }));`,
  );
  await size(430, 932, true);
  await settle();
  const stillHidden = await seen();
  await size(390, 844, true);
  // Closed while the view is still moving.
  const moving = drag(60, 40, { steps: 10, hold: 20 });
  await closeCard();
  await moving;
  const later = await verify(true);
  check(
    `still hidden through a drag, a change and a resize; closed while the view moves, the right ones return (${String(later.total)})${why(later.problems)}`,
    stillHidden.buttons.length === 0 && later.problems.length === 0 && later.total > 0,
  );
  // From 640 to 1023 px the card is at the right: the buttons stay, beside it.
  await size(844, 390, true);
  await open();
  await openCard('right');
  const beside = await verify(true);
  await a.shoot('offscreen-844x390-card-open');
  check(
    `with the card at the right (844 px wide) the buttons stay, in what is left of the office (${String(beside.total)} people, ${String(beside.s.visibleRight)} px free)${why(beside.problems)}`,
    beside.problems.length === 0 && beside.total > 0 && beside.s.visibleRight < 600,
  );
  await size(1440, 900, false);
});

// ── 8. Changes while off screen ──────────────────────────────────────────────
const stateOf = (id) =>
  evaluate(`document.querySelector('[data-attention="${id}"]')?.dataset.attentionState ?? null`);
await section('8. changes', async () => {
  await open();
  await farFrom(ID.Daniel);
  const steps = [await stateOf(ID.Daniel)];
  await evaluate(
    `(async () => { const { usePreferences } = await import('/src/stores/preferencesStore.ts'); const { getRuns } = await import('/src/stores/runs.ts'); usePreferences.getState().markFailedRunSeen(getRuns().find((r) => r.employeeId === '${ID.Daniel}' && r.status === 'failed').id); })()`,
  );
  for (const status of [null, 'blocked', 'todo']) {
    if (status)
      await inApp(
        `ok(commands.changeTaskStatus(me, { taskId: '${made.daniel}', status: '${status}', reason: 'Data' }));`,
      );
    await settle();
    steps.push(await stateOf(ID.Daniel));
  }
  check(
    `off screen, failed → marked seen → blocked → unblocked shows: ${steps.map(String).join(' → ')}`,
    JSON.stringify(steps) === JSON.stringify(['failed', null, 'blocked', null]),
  );
  // Into a meeting: the marker moves to another seat, and the button with it.
  const seat = (await scene()).markers[ID.Emma];
  await inApp(
    `const m = ok(commands.scheduleMeeting(me, { title: 'Sync', participantIds: ['${ID.Emma}', '${ID.Sarah}'], roomId: 'room_meeting', startsAt: '2026-12-10T11:00', durationMinutes: 30 })); ok(commands.startMeeting(me, { meetingId: m.id }));`,
  );
  const seated = await verify(false);
  const moved = seated.s.markers[ID.Emma];
  check(
    `two people who need you move to meeting chairs: the buttons follow the new seats${why(seated.problems)}`,
    seated.problems.length === 0 && (seat.left !== moved.left || seat.top !== moved.top),
  );
  await inApp(
    `for (const m of Object.values(getWorkspace().meetings)) if (m.status === 'in_progress') ok(commands.completeMeeting(me, { meetingId: m.id }));`,
  );
});

// ── 7. An approval expires ───────────────────────────────────────────────────
await section('7. expiry', async () => {
  await open();
  await farFrom(ID.Alex);
  const read = () =>
    evaluate(`(async () => {
      const { getWorkspace } = await import('/src/stores/workspace.ts');
      const r = getWorkspace().approvals.at(-1);
      const li = [...document.querySelectorAll('aside[aria-label="Office inspector"] li')].find((l) => l.innerText.includes('Alex Morgan'));
      return { button: document.querySelector('[data-attention="${ID.Alex}"]')?.dataset.attentionState ?? null, marker: window.__projectHqOffice.state().employees['${ID.Alex}'].bubble, list: li?.innerText.split('\\n').at(-1) ?? null, badge: Number(document.querySelector('[data-attention-count]')?.dataset.attentionCount ?? 0), record: r.status, expiresAt: r.expiresAt };
    })()`);
  const before = await read();
  // The page's clock jumps past the expiry; nothing else is touched.
  await evaluate(`(() => {
    const Real = Date; let offset = 0;
    window.Date = class extends Real { constructor(...x) { if (x.length) super(...x); else super(Real.now() + offset); } static now() { return Real.now() + offset; } };
    offset = Real.parse(${JSON.stringify(before.expiresAt)}) - Real.now() + 500;
  })()`);
  await sleep(400);
  const after = await read();
  notes.expiry = { before, after };
  check(
    `an approval passes its expiry (page clock moved, nothing else): within 0.4 s the button and the hourglass are gone, the list says "${String(after.list)}" and the badge goes ${String(before.badge)} → ${String(after.badge)}; the record is still "${after.record}", so no sweep did it`,
    before.button === 'waiting_for_approval' &&
      before.marker === 'bubble.agent.waiting_for_approval' &&
      after.button === null &&
      after.marker === null &&
      after.list === 'Available' &&
      after.badge === before.badge - 1 &&
      after.record === 'pending',
  );
});

// ── 9. Too little room ───────────────────────────────────────────────────────
const rename = (names) =>
  inApp(
    `for (const [employeeId, name] of ${JSON.stringify(Object.entries(names).map(([n, full]) => [ID[n], full]))}) ok(commands.renameEmployee(me, { employeeId, name }));`,
  );
await section('9. overflow', async () => {
  await open(); // a fresh page has the real clock again
  await inApp(
    `ok(commands.changeTaskStatus(me, { taskId: '${made.daniel}', status: 'blocked', reason: 'Data' }));`,
  );
  await rename({
    Alex: 'Alexandrina-Konstantina Morgan',
    Sarah: 'Sarahjeevana-Lakshmipathy Chen',
    Ryan: 'Ryanmaximilian-Ferdinand Miller',
    Daniel: 'Danielalejandro-Francisco Kim',
    Emma: 'Emmanuelle-Bernadette Wilson',
  });
  await size(360, 640, true);
  await open();
  for (let i = 0; i < 2; i++) {
    await evaluate(
      `document.querySelector('[aria-label="Camera"] [aria-label="Zoom in"]').click()`,
    );
    await sleep(150);
  }
  const v = await verify(true);
  await a.shoot('offscreen-360x640-more');
  if (!v.d.more)
    throw new Error(`no "+N": ${String(v.shown.length)} shown of ${String(v.expected.length)}`);
  await click('[data-attention-more]');
  const listed = await evaluate(
    `[...document.querySelectorAll('[data-attention-listed]')].map((b) => b.dataset.attentionListed)`,
  );
  await a.shoot('offscreen-360x640-more-open');
  await key('Escape', 'Escape', 27);
  const closed = await evaluate(
    `({ list: document.querySelectorAll('[data-attention-listed]').length, focus: document.activeElement?.dataset?.attentionMore ?? null })`,
  );
  await click('[data-attention-more]');
  await evaluate(`document.querySelector('[data-attention-listed="${listed[0]}"]').click()`);
  await settle();
  notes.overflow = { shown: v.shown, listed, problems: v.problems };
  check(
    `very long names on 360 × 640: ${String(v.shown.length)} buttons with full names and "+${String(v.d.more.count)}"; together they are everyone off screen; Escape closes the list back to its button; choosing from it opens that card${why(v.problems)}`,
    v.problems.length === 0 &&
      JSON.stringify([...v.shown, ...listed].sort()) === JSON.stringify(v.expected) &&
      closed.list === 0 &&
      closed.focus !== null &&
      (await cardOf()) === listed[0],
  );
});
await rename(FULL);
await size(1440, 900, false);

// ── 10. Side sheet, reduced motion ───────────────────────────────────────────
await section('10. sheet and motion', async () => {
  await open();
  await evaluate(`document.querySelector('a[data-office-overlay="new-work"]').click()`);
  await waitFor(`document.querySelector('[data-sheet="side"]')`);
  await sleep(500);
  const v = await verify(false);
  await a.shoot('offscreen-1440x900-sheet');
  check(
    `beside a side sheet: all in the ${String(v.s.visibleRight)} px that are left${why(v.problems)}`,
    v.problems.length === 0 && v.total > 0 && v.s.visibleRight < 900,
  );
  const id = v.shown[0];
  await click(`[data-attention="${id}"]`);
  const shown = await verify(false);
  check(
    'choosing someone from beside a sheet closes it and shows them, as People does',
    (await evaluate(`location.pathname`)) === '/office' &&
      (await cardOf()) === id &&
      !shown.shown.includes(id),
  );
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await open();
  await settle();
  const still = await evaluate(
    `[...document.querySelectorAll('[data-attention]')].map((b) => { const s = getComputedStyle(b); return s.animationName === 'none' && (s.transitionProperty === 'none' || parseFloat(s.transitionDuration) <= 0.02); })`,
  );
  const who = await evaluate(`document.querySelector('[data-attention]').dataset.attention`);
  await click(`[data-attention="${who}"]`);
  const panning = (await scene()).camera.panning;
  const r = await verify(false);
  check(
    `reduced motion: buttons do not glide and choosing one moves the camera at once${why(r.problems)}`,
    still.length > 0 &&
      still.every(Boolean) &&
      !panning &&
      !r.shown.includes(who) &&
      r.problems.length === 0,
  );
  await send('Emulation.setEmulatedMedia', { features: [] });
});

// ── 11. Teardown, and covered by a page ──────────────────────────────────────
await section('11. lifecycle', async () => {
  await open();
  await settle();
  const measure = async () => {
    for (let i = 0; i < 3; i++) {
      await send('HeapProfiler.collectGarbage');
      await sleep(200);
    }
    const m = Object.fromEntries(
      (await send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]),
    );
    return {
      listeners: m.JSEventListeners,
      nodes: m.Nodes,
      canvases: await evaluate(`document.querySelectorAll('canvas').length`),
    };
  };
  const restart = async () => {
    const id = (await scene()).gameId;
    await evaluate('window.__projectHqOfficeRemount()');
    await waitFor(
      `(window.__projectHqOffice?.state()?.gameId ?? 0) > ${String(id)} && document.querySelector('[data-attention-overlay]')`,
      20000,
    );
  };
  for (let i = 0; i < 3; i++) await restart();
  await settle();
  const base = await measure();
  // Move away first: a position kept from the old scene would now be wrong.
  await drag(300, 200, { steps: 4 });
  // Counted at the moment each old game is torn down (it clears its debug handle then).
  // A count taken "right after asking" can come while the old office still rightly runs.
  await evaluate(`(() => {
    let handle = window.__projectHqOffice;
    window.__buttonsAtTeardown = [];
    Object.defineProperty(window, '__projectHqOffice', {
      configurable: true,
      get: () => handle,
      set: (next) => {
        if (next === undefined)
          window.__buttonsAtTeardown.push(document.querySelectorAll('[data-attention]').length);
        handle = next;
      },
    });
  })()`);
  for (let i = 0; i < 10; i++) await restart();
  const atTeardown = await evaluate('window.__buttonsAtTeardown');
  const outlived = atTeardown.reduce((sum, n) => sum + n, 0);
  const v = await verify(false);
  const end = await measure();
  notes.lifecycle = { base, end, atTeardown };
  check(
    `ten teardowns and restarts: no button outlives its scene, the new one's are right, nothing accumulates (listeners ${String(base.listeners)} → ${String(end.listeners)}, nodes ${String(base.nodes)} → ${String(end.nodes)}, canvases ${String(end.canvases)})${why(v.problems)}`,
    atTeardown.length === 10 &&
      outlived === 0 &&
      v.problems.length === 0 &&
      v.total > 0 &&
      end.canvases === 1 &&
      end.listeners <= base.listeners &&
      // Chrome keeps one previous office in memory: a single step of 56 nodes that came
      // before R7.4 too and stays flat for 40 restarts. Ten leaks would be far more.
      end.nodes <= base.nodes + 60,
  );
  // Restarted again while still starting: the old canvas must be gone before the new one
  // comes, or the buttons are placed from the wrong one (found in R7.4: no buttons at all).
  await evaluate(`(() => {
    const office = document.querySelector('[aria-label="Virtual office"]');
    window.__mostCanvases = 0;
    new MutationObserver(() => {
      window.__mostCanvases = Math.max(window.__mostCanvases, office.querySelectorAll('canvas').length);
    }).observe(office, { childList: true, subtree: true });
  })()`);
  const early = [];
  for (let batch = 0; batch < 10; batch++) {
    for (let i = 0; i < 15; i++) {
      await evaluate('window.__projectHqOfficeRemount()');
      await sleep(i % 3 === 0 ? 0 : 40 * (i % 5));
    }
    await waitFor(
      `window.__projectHqOffice?.state() && document.querySelector('[data-attention-overlay]')`,
      30000,
    );
    await settle();
    const after = await verify(false);
    early.push(...after.problems);
    if (after.total === 0) early.push(`batch ${String(batch + 1)}: no button`);
  }
  const most = await evaluate('window.__mostCanvases');
  check(
    `restarted 150 times while starting: never two canvases (${String(most)}), the buttons are right each time${why(early)}`,
    most === 1 && early.length === 0,
  );
  await spa('/tasks');
  await sleep(600);
  const covered = await evaluate(`document.querySelector('[data-office-host]').inert`);
  await inApp(`ok(commands.changeTaskStatus(me, { taskId: '${made.emma}', status: 'todo' }));`);
  await spa('/office');
  await sleep(600);
  const again = await verify(false);
  check(
    `something changes while a page covers the office (not drawing); uncovered, the buttons are right${why(again.problems)}`,
    covered === true && again.problems.length === 0,
  );
});

const errors = [...new Set(page.errors)];
check('no console errors', errors.length === 0);
errors.slice(0, 5).forEach((e) => console.log(`  ${e.slice(0, 300)}`));
writeFileSync(join(outDir, 'notes.json'), JSON.stringify(notes, null, 2));
writeFileSync(join(outDir, 'checks.txt'), `${results.map(ledgerLine).join('\n')}\n`);
page.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
