// R5 employee card, profile and #25 verification, with real (CDP) input:
//  1. card from the People list and from the office inspector: real status line,
//     three actions; opening and closing it and the profile leaves the camera of a
//     tap-selected person exactly where it was; one game throughout;
//  2. profile: side sheet, one h1, one tab list of four, one readiness block, no
//     "Back to" bars; the tab lives in the address (reload, Back);
//  3. layouts: card and all four tabs at 390 and 430 portrait, 390 landscape, 768
//     and 1440: no horizontal overflow, tabs fit, 44 px targets on touch, no nested
//     vertical scroller, the card leaves office visible and the person in view;
//  4. an existing setting edited through its dialog (rename, and back);
//  5. readiness of an employee with AI access disabled: reasons with actions;
//  6. #25: with a request pending, the task drawer, a form dialog and a
//     confirmation show it inside themselves; keyboard only; focus stays trapped;
//     Escape closes only the top layer; nothing is decided or dismissed;
//  7. 15 open/close cycles of card and profile leave no listeners, nodes or contexts.
// Run against the Vite dev server. Emulated viewports and touch are not real devices.
//
// Usage: node scripts/browser/profile.mjs <origin> <cdpPort> <outDir>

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
const notes = {};

const state = () => evaluate('window.__projectHqOffice?.state() ?? null');
const spa = (path) =>
  evaluate(
    `(history.pushState({}, '', ${JSON.stringify(path)}), dispatchEvent(new PopStateEvent('popstate')))`,
  );
const CARD = `document.querySelector('[data-employee-card]')`;
const PROFILE = a.PROFILE;
const HUD = `document.querySelector('nav[aria-label="Main"]')`;
const hudButton = (prefix) =>
  `[...${HUD}.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(prefix)}))`;
const clickEl = async (expression) => {
  const box = await evaluate(
    `(() => { const e = ${expression}; if (!e) return null; e.scrollIntoView?.({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
  );
  if (!box) throw new Error(`not found: ${expression}`);
  await send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: box.x,
    y: box.y,
    button: 'none',
    buttons: 0,
  });
  await send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: box.x,
    y: box.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  await send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: box.x,
    y: box.y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
  await sleep(300);
};
const key = async (code, keyName, vk, extra = {}) => {
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    code,
    key: keyName,
    windowsVirtualKeyCode: vk,
    ...extra,
  });
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    code,
    key: keyName,
    windowsVirtualKeyCode: vk,
  });
  await sleep(150);
};
const tab = () => key('Tab', 'Tab', 9);
const escape = () => key('Escape', 'Escape', 27);
const enter = () => key('Enter', 'Enter', 13, { text: String.fromCharCode(13) });
const viewport = async (width, height, touch) => {
  await send('Emulation.setTouchEmulationEnabled', {
    enabled: touch,
    maxTouchPoints: touch ? 5 : 1,
  });
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 900 && touch,
  });
  await sleep(500);
};
const officeReady = () =>
  waitFor(
    `window.__projectHqOffice?.state() && document.querySelector('[aria-label="Camera"]')`,
    30000,
  );
const profileTab = (name) =>
  `[...${PROFILE}.querySelectorAll('[role=tab]')].find((t) => t.textContent.trim() === ${JSON.stringify(name)})`;
const people = async (name) => {
  await clickEl(hudButton('People'));
  await clickEl(
    `[...document.querySelectorAll('[role=dialog][aria-label="People"] li button')].find((b) => b.textContent.includes(${JSON.stringify(name)}))`,
  );
  await sleep(600);
  await waitFor(`window.__projectHqOffice.state().camera.panning === false`, 5000);
  await waitFor(CARD, 5000);
  await sleep(200);
};
const closeCard = () =>
  evaluate(
    `(() => { const b = document.querySelector('[data-card-sheet] button[aria-label^="Close "]') ?? [...document.querySelectorAll('aside[aria-label="Office inspector"] button')].find((b) => b.getAttribute('aria-label') === 'Back to overview'); b?.click(); })()`,
  );
const camera = (s) =>
  JSON.stringify({
    z: s.zoom,
    x: Math.round(s.camera.scrollX),
    y: Math.round(s.camera.scrollY),
    f: s.following,
  });
const business = () =>
  a.workspace(
    `JSON.stringify({ a: w.approvals, n: w.notifications, t: w.tasks, p: Object.keys(w.projects), e: w.employees })`,
  );

await send('Page.navigate', { url: `${origin}/` });
await sleep(1500);
await send('Performance.enable');
await viewport(1440, 900, false);
await a.go('/');
await officeReady();
await sleep(800);

// ── 1. Card ──────────────────────────────────────────────────────────────────
await people('Sarah Chen');
{
  const card = await evaluate(`(() => { const c = ${CARD}; return {
    name: c.querySelector('h2')?.textContent, role: c.innerText.includes('UI/UX Designer · UI/UX Design'),
    now: c.querySelector('[data-employee-now]')?.dataset.employeeNow, links: [...c.querySelectorAll('a')].map((l) => l.textContent.trim()),
    docked: Boolean(c.closest('aside[aria-label="Office inspector"]')),
  }; })()`);
  notes.card = card;
  check(
    `card from People: name, role and department, a status from records (${card.now}), three actions (${card.links.join(', ')}), docked beside the office`,
    card.name === 'Sarah Chen' &&
      card.role &&
      card.now === 'idle' &&
      card.links.length === 3 &&
      card.links[1] === 'Talk' &&
      card.links[2] === 'Profile' &&
      card.docked,
  );
  await a.shoot('r5-card-1440');
}
// A task marked in progress is not "working": no AI run exists.
await a.run(`
  const project = commands.createProject(me, { name: 'R5 check' }).value;
  const task = commands.createTask(me, { projectId: project.id, departmentId: 'dept_design', title: 'Design homepage', assigneeId: 'emp_sarah_chen' }).value;
  commands.changeTaskStatus(me, { taskId: task.id, status: 'in_progress' });
`);
await sleep(400);
{
  const now = await evaluate(
    `(() => { const n = ${CARD}.querySelector('[data-employee-now]'); return { kind: n.dataset.employeeNow, text: n.innerText }; })()`,
  );
  const sprite = (await state()).employees.emp_sarah_chen;
  notes.assigned = { now, sprite };
  check(
    `a task in progress with no AI run is shown as assigned, never as working ("${now.text.replace(/\n/g, ' ')}")`,
    now.kind === 'assigned' &&
      !/working/i.test(now.text) &&
      now.text.includes('no AI run right now'),
  );
}
// Opening and closing the profile and the card never leaves the camera elsewhere.
await closeCard();
await evaluate(
  `${`document.querySelector('[aria-label="Camera"] [aria-label="Recenter on you"]')`}?.click()`,
);
await sleep(900);
{
  const s0 = await state();
  const games0 = s0.gameId;
  // Choose someone (the camera goes to them, R3); from then on nothing may move it.
  await clickEl(
    `[...document.querySelectorAll('aside[aria-label="Office inspector"] button')].find((b) => b.textContent.includes('Ryan Miller'))`,
  );
  await waitFor(`window.__projectHqOffice.state().camera.panning === false`, 5000);
  await sleep(300);
  const jumped = camera(await state());
  await clickEl(`${CARD}.querySelector('a[aria-label^="Open "]')`);
  await waitFor(PROFILE);
  await sleep(700);
  const beside = await evaluate(
    `({ sheet: document.querySelector('[data-sheet]')?.dataset.sheet, host: document.querySelector('[data-office-host]')?.dataset.officeHost, path: location.pathname })`,
  );
  await escape();
  await sleep(900);
  const s1 = await state();
  const after = camera(s1);
  const cardBack = await evaluate(`${CARD}?.dataset.employeeCard ?? null`);
  notes.cameraKept = { jumped, after };
  check(
    'profile: opens beside the live office as a side sheet; closing it returns to the same card, camera and game',
    beside.sheet === 'side' &&
      beside.host === 'beside' &&
      beside.path === '/employees/emp_ryan_miller' &&
      after === jumped &&
      cardBack === 'emp_ryan_miller' &&
      s1.gameId === games0 &&
      !s1.paused,
  );
  await closeCard();
  await sleep(300);
  check('closing the card leaves the camera where it was', camera(await state()) === jumped);
}

// ── 2. Profile structure, tabs in the address ───────────────────────────────
await a.go('/employees/emp_ryan_miller');
await waitFor(PROFILE, 20000);
await sleep(600);
{
  const structure =
    await evaluate(`(() => { const p = ${PROFILE}; const sheet = document.querySelector('[data-sheet]'); return {
    h1: [...document.querySelectorAll('h1')].filter((h) => h.offsetParent !== null || h.closest('[data-sheet]')).map((h) => h.textContent),
    sheetH1: sheet.querySelectorAll('h1').length, tablists: p.querySelectorAll('[role=tablist]').length,
    tabs: [...p.querySelectorAll('[role=tab]')].map((t) => t.textContent.trim()),
    readiness: p.querySelectorAll('[aria-label="Readiness"]').length,
    backBars: [...sheet.querySelectorAll('button')].filter((b) => /^Back to/.test(b.getAttribute('aria-label') ?? b.textContent)).length,
    names: [...sheet.querySelectorAll('h1,h2,h3')].filter((h) => h.textContent.trim() === 'Ryan Miller').length,
  }; })()`);
  notes.structure = structure;
  check(
    `profile: one identity header, one tab list of four (${structure.tabs.join(', ')}), one readiness block, no back bars`,
    structure.sheetH1 === 1 &&
      structure.tablists === 1 &&
      structure.tabs.join() === 'Overview,Work,Talk,Settings' &&
      structure.readiness === 1 &&
      structure.backBars === 0 &&
      structure.names === 1,
  );
  const readiness = await evaluate(
    `(() => { const r = ${PROFILE}.querySelector('[aria-label="Readiness"]'); return { verdict: r.dataset.readiness, text: r.innerText, actions: [...r.querySelectorAll('button')].map((b) => b.textContent.trim()) }; })()`,
  );
  notes.readiness = readiness;
  check(
    `readiness (AI access disabled, no provider): "${readiness.text.split('\n')[0]}", with an action for each reason (${readiness.actions.join(', ')})`,
    readiness.verdict === 'not_ready' &&
      readiness.text.includes('AI access is disabled.') &&
      readiness.text.includes('No AI provider and model are configured.') &&
      readiness.actions.includes('Manage AI access') &&
      readiness.actions.includes('Configure AI'),
  );
  await clickEl(
    `[...${PROFILE}.querySelectorAll('[aria-label="Readiness"] button')].find((b) => b.textContent.trim() === 'Manage AI access')`,
  );
  const dialog = await evaluate(
    `document.querySelector('[role=dialog][aria-modal=true]')?.innerText.includes('Access for Ryan Miller') ?? false`,
  );
  await escape();
  check(
    'a readiness action opens the existing dialog (Manage AI access), and Escape closes only it',
    dialog && (await evaluate(`Boolean(${PROFILE})`)),
  );
  const seen = [];
  for (const name of ['Work', 'Talk', 'Settings', 'Overview']) {
    await clickEl(profileTab(name));
    seen.push(await evaluate('location.search'));
  }
  await clickEl(profileTab('Settings'));
  await send('Page.reload');
  await waitFor(PROFILE, 20000);
  await sleep(600);
  const afterReload = await evaluate(
    `${PROFILE}.querySelector('[role=tab][aria-selected=true]')?.textContent.trim()`,
  );
  check(
    `tabs live in the address (${seen.join(' ')}) and survive a reload (${afterReload})`,
    seen.join() === '?tab=work,?tab=talk,?tab=settings,' && afterReload === 'Settings',
  );
}

// ── 3. An existing setting edited (rename, and back) ─────────────────────────
{
  const rename = async (to) => {
    await clickEl(
      `[...${PROFILE}.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith('Rename '))`,
    );
    await waitFor(`document.querySelector('[role=dialog][aria-modal=true] input')`);
    await a.type(`document.querySelector('[role=dialog][aria-modal=true] input')`, to);
    await clickEl(
      `[...document.querySelectorAll('[role=dialog][aria-modal=true] button')].find((b) => b.textContent.trim() === 'Save changes')`,
    );
    await sleep(400);
  };
  await rename('Ryan M. Miller');
  const renamed = await evaluate(`${PROFILE}.querySelector('h1').textContent`);
  const stored = await a.workspace(`w.employees.emp_ryan_miller.name`);
  await rename('Ryan Miller');
  check(
    'Settings: renaming through the existing dialog updates the record and the header',
    renamed === 'Ryan M. Miller' &&
      stored === 'Ryan M. Miller' &&
      (await a.workspace(`w.employees.emp_ryan_miller.name`)) === 'Ryan Miller',
  );
}

// ── 4. Layouts ───────────────────────────────────────────────────────────────
const SIZES = [
  ['390', 390, 844, true],
  ['430', 430, 932, true],
  ['390-landscape', 844, 390, true],
  ['768', 768, 1024, true],
  ['1440', 1440, 900, false],
];
for (const [name, width, height, touch] of SIZES) {
  await viewport(width, height, touch);
  await a.go('/office');
  await officeReady();
  await sleep(700);
  await people('Emma Wilson');
  const card = await evaluate(`(() => {
    const c = ${CARD}; const r = c.getBoundingClientRect();
    const floor = document.querySelector('[aria-label="Office floor"]').getBoundingClientRect();
    const sheet = c.closest('[data-card-sheet]');
    const targets = [...c.querySelectorAll('a,button')].map((e) => { const b = e.getBoundingClientRect(); return Math.min(b.width, b.height); });
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, floor: { top: floor.top, bottom: floor.bottom, left: floor.left, right: floor.right },
      mode: sheet ? sheet.dataset.cardSheet : 'docked', minTarget: Math.min(...targets), overflow: document.documentElement.scrollWidth > innerWidth };
  })()`);
  const s = await state();
  const canvas = await evaluate(
    `(() => { const r = document.querySelector('[data-office-host] canvas').getBoundingClientRect(); return { left: r.left, top: r.top }; })()`,
  );
  const e = s.employees.emp_emma_wilson;
  const person = {
    x: canvas.left + (e.x - s.camera.scrollX - s.camera.width / 2) * s.zoom + s.camera.width / 2,
    y:
      canvas.top +
      (e.y - 22 - s.camera.scrollY - s.camera.height / 2) * s.zoom +
      s.camera.height / 2,
  };
  // The person is not under the card, and the card leaves at least 40% of the office visible.
  const under =
    card.mode !== 'docked' &&
    person.x >= card.left &&
    person.x <= card.right &&
    person.y >= card.top &&
    person.y <= card.bottom;
  const floorArea = (card.floor.right - card.floor.left) * (card.floor.bottom - card.floor.top);
  const coveredArea =
    card.mode === 'docked'
      ? 0
      : (Math.min(card.right, card.floor.right) - Math.max(card.left, card.floor.left)) *
        (Math.min(card.bottom, card.floor.bottom) - Math.max(card.top, card.floor.top));
  const share = coveredArea / floorArea;
  notes[`card-${name}`] = { ...card, person, share: +share.toFixed(2) };
  check(
    `card at ${name}: ${card.mode}; covers ${Math.round(share * 100)}% of the office, the selected person stays in view; targets ≥ ${touch ? 44 : 32} px (min ${Math.round(card.minTarget)}); no overflow`,
    !under && share <= 0.6 && card.minTarget >= (touch ? 44 : 32) && !card.overflow,
  );
  await a.shoot(`r5-card-${name}`);

  await clickEl(`${CARD}.querySelector('a[aria-label^="Open "]')`);
  await waitFor(PROFILE);
  await sleep(600);
  for (const tabName of ['Overview', 'Work', 'Talk', 'Settings']) {
    await clickEl(profileTab(tabName));
    await sleep(300);
    const layout = await evaluate(`(() => {
      const p = ${PROFILE}; const sheet = document.querySelector('[data-sheet]');
      const scroller = [...sheet.children].find((c) => getComputedStyle(c).overflowY === 'auto');
      const list = p.querySelector('[role=tablist]');
      const inner = [...p.querySelectorAll('*')].filter((el) => { const cs = getComputedStyle(el); return (cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 2; }).length;
      const controls = [...p.querySelectorAll('button, a, [role=tab], input, textarea')].filter((el) => el.offsetParent !== null && !el.disabled);
      const small = controls.filter((el) => { const b = el.getBoundingClientRect(); return b.height < 43.5 && el.tagName !== 'TEXTAREA'; }).map((el) => (el.getAttribute('aria-label') ?? el.textContent.trim()).slice(0, 30));
      return {
        overflowX: document.documentElement.scrollWidth > innerWidth || scroller.scrollWidth > scroller.clientWidth + 1,
        tabsFit: list.scrollWidth <= list.clientWidth + 1, nested: inner,
        scrolls: scroller.scrollHeight > scroller.clientHeight, small,
      };
    })()`);
    // Scrolling the one scroller reaches the bottom of the tab.
    const reached = await evaluate(
      `(() => { const sheet = document.querySelector('[data-sheet]'); const sc = [...sheet.children].find((c) => getComputedStyle(c).overflowY === 'auto'); sc.scrollTop = sc.scrollHeight; const ok = Math.abs(sc.scrollTop + sc.clientHeight - sc.scrollHeight) < 2; sc.scrollTop = 0; return ok; })()`,
    );
    notes[`tab-${name}-${tabName}`] = layout;
    check(
      `profile ${tabName} at ${name}: no horizontal overflow, tabs fit, one scroller (reaches the end)${touch ? `, 44 px targets${layout.small.length ? ` EXCEPT ${layout.small.join(' | ')}` : ''}` : ''}`,
      !layout.overflowX &&
        layout.tabsFit &&
        layout.nested === 0 &&
        reached &&
        (!touch || layout.small.length === 0),
    );
    if (['390', '768', '1440'].includes(name))
      await a.shoot(`r5-profile-${tabName.toLowerCase()}-${name}`);
  }
  await escape();
  await sleep(400);
  await closeCard();
}
await viewport(1440, 900, false);

// ── 5. #25: approvals inside modals ──────────────────────────────────────────
await a.go('/office');
await officeReady();
await sleep(500);
const taskId = await evaluate(`(async () => {
  const { commands, gatewayFor } = await import('/src/commands/index.ts');
  const { USER_ACTOR } = await import('/src/domain/types/actor.ts');
  const { defaultGrants } = await import('/src/domain/rules/access.ts');
  const project = commands.createProject(USER_ACTOR, { name: 'R5 approvals' }).value;
  const task = commands.createTask(USER_ACTOR, { projectId: project.id, departmentId: 'dept_design', title: 'Old moodboard', assigneeId: 'emp_sarah_chen' }).value;
  commands.updateAccessProfile(USER_ACTOR, { employeeId: 'emp_alex_morgan', status: 'active', grants: [...defaultGrants({ departmentId: 'dept_management' }), { permission: 'task.delete', scope: 'any', requiresApproval: false }] });
  gatewayFor('emp_alex_morgan').request({ type: 'deleteTask', input: { taskId: task.id } }, { requestId: 'r5-del', reason: 'R5 browser check.' });
  return task.id;
})()`);
await sleep(400);
const before = await business();
const noticeIn = (scope) =>
  evaluate(
    `(() => { const n = ${scope}?.querySelector('[data-modal-notice]'); return n ? { kind: n.dataset.modalNotice, text: n.innerText, button: Boolean(n.querySelector('button')) } : null; })()`,
  );
const MODAL = `document.querySelector('[role=dialog][aria-modal=true], [role=alertdialog][aria-modal=true]')`;
{
  // Task drawer, keyboard only.
  await spa(`/tasks?task=${taskId}`);
  await waitFor(MODAL);
  await sleep(500);
  const notice = await noticeIn(MODAL);
  const hudBlocked = await evaluate(
    `(() => { const b = ${hudButton('Needs you')}; const r = b.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('nav[aria-label="Main"]') === null; })()`,
  );
  let reached = false;
  let escaped = false;
  const sequence = [];
  for (let i = 0; i < 25; i++) {
    await tab();
    const where = await evaluate(
      `({ inside: ${MODAL}.contains(document.activeElement), label: document.activeElement.textContent.trim(), tag: document.activeElement.tagName + (document.activeElement.getAttribute('aria-label') ? '[' + document.activeElement.getAttribute('aria-label') + ']' : '') })`,
    );
    sequence.push(`${where.inside ? '' : 'OUTSIDE:'}${where.tag}:${where.label.slice(0, 24)}`);
    if (!where.inside) escaped = true;
    if (where.label === 'Close and review') {
      reached = true;
      break;
    }
  }
  await enter();
  await sleep(700);
  const landed = await evaluate(
    `({ path: location.pathname, search: location.search, modal: Boolean(${MODAL}), focusInSheet: document.querySelector('[data-sheet]')?.contains(document.activeElement) ?? false })`,
  );
  notes.drawer = { notice, hudBlocked, reached, escaped, landed, sequence };
  check(
    'task drawer: the pending request is shown inside the drawer (the HUD is behind it)',
    notice?.kind === 'drawer' &&
      notice.text.includes('waiting for your decision') &&
      notice.button &&
      hudBlocked,
  );
  check(
    'task drawer, keyboard only: Tab stays inside the drawer and reaches "Close and review"; Enter closes the drawer and opens Approvals',
    reached &&
      !escaped &&
      landed.path === '/approvals' &&
      landed.search === '' &&
      !landed.modal &&
      landed.focusInSheet,
  );
  check(
    '…and nothing was decided, dismissed, read or changed by it',
    (await business()) === before,
  );
}
{
  // Form dialog.
  await spa('/projects');
  await sleep(600);
  await evaluate(
    `[...document.querySelectorAll('[data-sheet] button')].find((b) => /new project/i.test(b.textContent)).focus()`,
  );
  await enter();
  await waitFor(MODAL);
  await sleep(300);
  const notice = await noticeIn(MODAL);
  await escape();
  await sleep(400);
  const afterEscape = await evaluate(
    `({ modal: Boolean(${MODAL}), path: location.pathname, focus: document.activeElement.textContent.trim() })`,
  );
  notes.form = { notice, afterEscape };
  check(
    `form dialog: the notice is inside it; Escape closes only the dialog and focus returns to its button ("${afterEscape.focus}")`,
    notice?.kind === 'dialog' &&
      notice.button &&
      !afterEscape.modal &&
      afterEscape.path === '/projects' &&
      /new project/i.test(afterEscape.focus),
  );
}
{
  // Confirmation: informs, offers no way around.
  const projectId = await a.workspace(
    `Object.values(w.projects).find((p) => p.name === 'R5 approvals').id`,
  );
  await spa(`/projects/${projectId}`);
  await sleep(600);
  await clickEl(
    `[...document.querySelectorAll('[data-sheet] button')].find((b) => b.getAttribute('aria-label') === 'More project actions')`,
  );
  await clickEl(
    `[...document.querySelectorAll('[role=menuitem]')].find((b) => b.textContent.includes('Delete project'))`,
  );
  await waitFor(`document.querySelector('[role=alertdialog]')`);
  const notice = await noticeIn(`document.querySelector('[role=alertdialog]')`);
  await escape();
  await sleep(400);
  const still = await a.workspace(`Boolean(w.projects[${JSON.stringify(projectId)}])`);
  notes.confirm = { notice, still };
  check(
    'confirmation: the notice informs and offers no button; Escape cancels it; the project is still there',
    notice?.kind === 'confirmation' &&
      !notice.button &&
      notice.text.includes('It stays in Needs you') &&
      still,
  );
  check(
    'no approval, notification, task or project changed during the #25 checks',
    (await business()) === before,
  );
  // And from there the request is one HUD click away again.
  await clickEl(hudButton('Needs you'));
  const listed = await evaluate(
    `Boolean(document.querySelector('[role=dialog][aria-label="Needs you"] [aria-label="Waiting for your decision"]'))`,
  );
  await escape();
  check('after the modal closes, the request is one HUD click away', listed);
}

// ── 6. No leaks over card and profile cycles ─────────────────────────────────
await a.go('/office');
await officeReady();
await sleep(800);
{
  const snapshot = async () => {
    for (let i = 0; i < 3; i++) {
      await send('HeapProfiler.collectGarbage');
      await sleep(250);
    }
    const m = Object.fromEntries(
      (await send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]),
    );
    return {
      listeners: m.JSEventListeners,
      nodes: m.Nodes,
      canvases: await evaluate(`document.querySelectorAll('canvas').length`),
      game: (await state()).gameId,
    };
  };
  const cycle = async () => {
    await evaluate(
      `[...document.querySelectorAll('aside[aria-label="Office inspector"] button')].find((b) => b.textContent.includes('Daniel Kim')).click()`,
    );
    await sleep(120);
    await evaluate(`${CARD}.querySelector('a[aria-label^="Open "]').click()`);
    await sleep(160);
    for (const name of ['Work', 'Talk', 'Settings']) {
      await evaluate(`${profileTab(name)}.click()`);
      await sleep(60);
    }
    await spa('/office');
    await sleep(160);
    await closeCard();
    await sleep(100);
  };
  for (let i = 0; i < 3; i++) await cycle(); // warm-up: one-time initialisation
  const base = await snapshot();
  for (let i = 0; i < 15; i++) await cycle();
  const mid = await snapshot();
  for (let i = 0; i < 15; i++) await cycle();
  const end = await snapshot();
  notes.leak = { base, mid, end };
  check(
    `30 card + profile cycles: same game, no extra canvases; listeners ${base.listeners} → ${mid.listeners} → ${end.listeners}, nodes ${base.nodes} → ${mid.nodes} → ${end.nodes} (no growth between 15 and 30)`,
    end.game === base.game &&
      end.canvases === base.canvases &&
      end.listeners <= mid.listeners &&
      end.nodes <= mid.nodes + 5,
  );
}

const errors = [...new Set(page.errors)];
check('no console errors', errors.length === 0);
errors.slice(0, 5).forEach((e) => console.log(`  ${e.slice(0, 300)}`));
writeFileSync(join(outDir, 'notes.json'), JSON.stringify(notes, null, 2));
writeFileSync(
  join(outDir, 'checks.txt'),
  `${results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.label}`).join('\n')}\n`,
);
page.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
