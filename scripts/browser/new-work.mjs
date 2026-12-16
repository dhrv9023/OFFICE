// R6 New work, with real (CDP) input against the dev server:
//  1. opened from the HUD Work menu beside the live office: same game, camera and
//     zoom; nothing is created by opening, stepping or reading;
//  2. keyboard only, from the objective to Launch: Tab, arrows, Space and Enter;
//     focus moves to each step's heading; launch returns to the office with a
//     notice that links to what was actually created, once;
//  3. every step at 390 and 430 portrait, 390 landscape, 768, 820, 1024, 1280 and
//     1440: no horizontal overflow, the footer (and so Launch) in reach, 44 px
//     targets on touch; screenshots at 390, 768 and 1440;
//  4. Back keeps the draft; closing a started draft asks; Discard creates nothing;
//  5. the entry points: office button and employee profile (person preset);
//  6. reduced motion; the coordinator, asked explicitly, fails honestly with no
//     provider service running (the model path itself is covered by unit tests);
//  7. 12 open/step/close cycles leave no listeners, nodes or contexts behind.
// Emulated viewports and touch are not real devices.
//
// Usage: node scripts/browser/new-work.mjs <origin> <cdpPort> <outDir>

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

const SHEET = `document.querySelector('[data-new-work]')`;
const HUD = `document.querySelector('nav[aria-label="Main"]')`;
const state = () => evaluate('window.__projectHqOffice?.state() ?? null');
const spa = (path) =>
  evaluate(
    `(history.pushState({}, '', ${JSON.stringify(path)}), dispatchEvent(new PopStateEvent('popstate')))`,
  );
const counts = () =>
  a.workspace(
    `({ projects: Object.keys(w.projects).length, tasks: Object.keys(w.tasks).length, plans: w.plans.length, launched: w.plans.filter((p) => p.status === 'launched').length })`,
  );
const camera = (s) =>
  JSON.stringify({
    z: s.zoom,
    x: Math.round(s.camera.scrollX),
    y: Math.round(s.camera.scrollY),
    f: s.following,
  });

const clickEl = async (expression) => {
  const box = await evaluate(
    `(() => { const e = ${expression}; if (!e) return null; e.scrollIntoView?.({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
  );
  if (!box) throw new Error(`not found: ${expression}`);
  for (const [type, buttons] of [
    ['mousePressed', 1],
    ['mouseReleased', 0],
  ])
    await send('Input.dispatchMouseEvent', {
      type,
      x: box.x,
      y: box.y,
      button: 'left',
      buttons,
      clickCount: 1,
    });
  await sleep(250);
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
  await sleep(90);
};
const tab = () => key('Tab', 'Tab', 9);
const escape = () => key('Escape', 'Escape', 27);
const enter = () => key('Enter', 'Enter', 13, { text: String.fromCharCode(13) });
const space = () => key('Space', ' ', 32, { text: ' ' });
const arrowDown = () => key('ArrowDown', 'ArrowDown', 40);
const typeText = async (text) => {
  await send('Input.insertText', { text });
  await sleep(120);
};
/** Presses Tab until the focused element matches; returns false if it never does. */
const tabTo = async (predicate, max = 80) => {
  for (let i = 0; i < max; i++) {
    if (
      await evaluate(
        `(() => { const e = document.activeElement; return Boolean(e && (${predicate})); })()`,
      )
    )
      return true;
    await tab();
  }
  return false;
};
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
  await sleep(450);
};
const officeReady = () =>
  waitFor(
    `window.__projectHqOffice?.state() && document.querySelector('[aria-label="Camera"]')`,
    30000,
  );
const button = (text, scope = SHEET) =>
  `[...${scope}.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent).trim().startsWith(${JSON.stringify(text)}))`;
const control = (label, scope = SHEET) => a.labelled(scope, label);
const next = () => clickEl(button('Next:'));
/** Opens New work the way a person does (router navigation, so the leave guard applies). */
const openNewWork = async () => {
  const link = `[...document.querySelectorAll('a')].find((l) => l.textContent.trim() === 'New work' && l.offsetParent !== null)`;
  if (await evaluate(`Boolean(${link})`)) await clickEl(link);
  else {
    await clickEl(
      `[...${HUD}.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent).trim().startsWith('Work'))`,
    );
    await clickEl(
      `[...document.querySelectorAll('[role=menuitem]')].find((m) => m.textContent.includes('New work'))`,
    );
  }
  await waitFor(SHEET, 10000);
  await sleep(250);
};
const closeSheet = () => clickEl(`document.querySelector('[data-sheet-close]')`);
const LEAVE = `[...document.querySelectorAll('[role=dialog],[role=alertdialog]')].find((d) => d.textContent.includes('Leave New work?'))`;

/** Fills a draft with the mouse and form events (layout checks, not input checks). */
const fillDraft = async ({ upTo = 'launch', project = 'R6 layout' } = {}) => {
  await waitFor(SHEET, 15000);
  await a.type(control('What do you want done?'), 'Prepare the pricing page launch');
  if (upTo === 'describe') return;
  await next();
  await waitFor(`${SHEET}.dataset.newWork === 'context'`);
  await clickEl(
    `[...${SHEET}.querySelectorAll('input[type=radio]')].find((r) => /new project/i.test(r.closest('label')?.textContent ?? r.getAttribute('aria-label') ?? ''))`,
  );
  await a.type(control('Name of the new project'), project);
  if (upTo === 'context') return;
  await next();
  await waitFor(`${SHEET}.dataset.newWork === 'plan'`);
  for (const [index, title, who] of [
    [1, 'Design the page', 'emp_sarah_chen'],
    [2, 'Build the page', 'emp_ryan_miller'],
  ]) {
    await clickEl(button('Add an assignment'));
    const group = `${SHEET}.querySelector('[role=group][aria-label="Assignment ${String(index)}"]')`;
    await a.type(control('Who', group), who);
    await a.type(control('What they should do', group), title);
  }
  await clickEl(
    `[...${SHEET}.querySelectorAll('[role=group][aria-label="Assignment 2"] input[type=checkbox]')].find((c) => (c.closest('label')?.textContent ?? '').includes('Design the page'))`,
  );
  if (upTo === 'plan') return;
  await next();
  await waitFor(`${SHEET}.dataset.newWork === 'review'`);
  if (upTo === 'review') return;
  await next();
  await waitFor(`${SHEET}.dataset.newWork === 'launch'`);
};

/** Layout facts for the open step. */
const layout = (touch) =>
  evaluate(`(() => {
    const sheet = ${SHEET};
    const footer = [...sheet.querySelectorAll('div')].find((d) => d.className.includes('sticky bottom-0'));
    const fr = footer.getBoundingClientRect();
    const host = document.querySelector('[data-sheet]');
    const small = ${touch ? 'true' : 'false'}
      ? [...sheet.querySelectorAll('button, a, input, select, textarea, [role=radio], [role=checkbox]')]
          .filter((e) => e.offsetParent !== null && !e.disabled)
          .map((e) => {
            const target = e.type === 'checkbox' || e.type === 'radio' ? (e.closest('label') ?? e) : e;
            const r = target.getBoundingClientRect();
            return { name: (e.getAttribute('aria-label') ?? e.textContent ?? e.name ?? e.type).trim().slice(0, 40), w: Math.round(r.width), h: Math.round(r.height) };
          })
          .filter((t) => t.w < 44 || t.h < 44)
      : [];
    return {
      overflowDoc: document.documentElement.scrollWidth > innerWidth,
      overflowSheet: host ? host.scrollWidth > host.clientWidth + 1 : null,
      footerInView: fr.bottom <= innerHeight + 1 && fr.top >= 0,
      primary: [...footer.querySelectorAll('button')].at(-1)?.textContent.trim(),
      small,
    };
  })()`);

await send('Page.navigate', { url: `${origin}/` });
await sleep(1500);
await send('Performance.enable');
await viewport(1440, 900, false);
await a.go('/office');
await officeReady();
await sleep(800);

// ── 1. Opening from the HUD beside the office ────────────────────────────────
{
  const before = await counts();
  const s0 = await state();
  await clickEl(
    `[...${HUD}.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent).trim().startsWith('Work'))`,
  );
  await clickEl(
    `[...document.querySelectorAll('[role=menuitem]')].find((m) => m.textContent.includes('New work'))`,
  );
  await waitFor(SHEET, 10000);
  await sleep(500);
  const beside = await evaluate(
    `({ sheet: document.querySelector('[data-sheet]')?.dataset.sheet, host: document.querySelector('[data-office-host]')?.dataset.officeHost, path: location.pathname, h2: ${SHEET}.querySelector('h2')?.textContent })`,
  );
  const s1 = await state();
  notes.open = { beside, before: camera(s0), after: camera(s1) };
  check(
    `opens from the HUD Work menu as a side sheet beside the live office ("${beside.h2}"; ${beside.sheet}/${beside.host}; camera ${camera(s0)} → ${camera(s1)}); same game, zoom and follow (the follow camera recentres in the visible area; the exact camera is checked after closing)`,
    beside.sheet === 'side' &&
      beside.host === 'beside' &&
      beside.path === '/work/new' &&
      s1.gameId === s0.gameId &&
      s1.zoom === s0.zoom &&
      s1.following === s0.following,
  );
  check('opening creates nothing', JSON.stringify(await counts()) === JSON.stringify(before));
}

// ── 2. Keyboard only, from the objective to Launch ───────────────────────────
{
  const before = await counts();
  const s0 = await state();
  const log = [];
  const ok = (label, value) => {
    log.push(`${value ? 'ok' : 'NO'} ${label}`);
    return value;
  };
  let all = true;
  all &&= ok(
    'objective field',
    await tabTo(`e.tagName === 'TEXTAREA' && e.closest('[data-new-work]')`),
  );
  await typeText('Prepare the pricing page launch');
  all &&= ok('Next', await tabTo(`(e.textContent ?? '').trim().startsWith('Next:')`));
  await enter();
  await waitFor(`${SHEET}.dataset.newWork === 'context'`);
  await sleep(200);
  all &&= ok(
    'heading focused on Context',
    (await evaluate(`document.activeElement?.dataset.stepHeading !== undefined`)) === true,
  );
  all &&= ok(
    'project radio',
    await tabTo(`e.getAttribute('role') === 'radio' || e.type === 'radio'`),
  );
  await arrowDown();
  await sleep(150);
  all &&= ok(
    'new-project name',
    await tabTo(`(e.labels?.[0]?.textContent ?? '').startsWith('Name of the new project')`),
  );
  await typeText('R6 keyboard');
  all &&= ok('Next', await tabTo(`(e.textContent ?? '').trim().startsWith('Next:')`));
  await enter();
  await waitFor(`${SHEET}.dataset.newWork === 'plan'`);
  for (const title of ['Design the page', 'Build the page']) {
    all &&= ok('Add', await tabTo(`(e.textContent ?? '').trim() === 'Add an assignment'`));
    await enter();
    await sleep(200);
    all &&= ok(
      `title of "${title}"`,
      await tabTo(
        `(e.labels?.[0]?.textContent ?? '').startsWith('What they should do') && e.value === ''`,
      ),
    );
    await typeText(title);
  }
  // The second one starts after the first.
  all &&= ok(
    'starts-after checkbox',
    await tabTo(
      `e.type === 'checkbox' && e.closest('[aria-label="Assignment 2"]') && (e.closest('label')?.textContent ?? '').includes('Design the page')`,
    ),
  );
  await space();
  for (const expected of ['review', 'launch']) {
    all &&= ok('Next', await tabTo(`(e.textContent ?? '').trim().startsWith('Next:')`));
    await enter();
    await waitFor(`${SHEET}.dataset.newWork === '${expected}'`);
    await sleep(200);
  }
  const middle = await counts();
  all &&= ok(
    'Launch',
    await tabTo(`(e.textContent ?? '').trim().startsWith('Launch 2 assignments')`),
  );
  await enter();
  await waitFor(
    `location.pathname === '/office' && document.querySelector('[data-launch-notice]')`,
    10000,
  );
  await sleep(500);
  const after = await counts();
  const notice = await evaluate(
    `(() => { const n = document.querySelector('[data-launch-notice]'); return { text: n.innerText, links: [...n.querySelectorAll('a')].map((l) => l.textContent.trim()), people: [...n.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')) }; })()`,
  );
  const s1 = await state();
  notes.keyboard = { log, before, middle, after, notice };
  check(
    `keyboard only: Tab, arrows, Space and Enter reach every field and Launch; focus moves to each step heading (${log.filter((l) => l.startsWith('NO')).join('; ') || 'all reached'})`,
    all,
  );
  check(
    'nothing exists until Launch is pressed',
    JSON.stringify(middle) === JSON.stringify(before),
  );
  check(
    `Launch creates one project, one launched objective and two tasks, once (${JSON.stringify(after)})`,
    after.projects === before.projects + 1 &&
      after.tasks === before.tasks + 2 &&
      after.plans === before.plans + 1 &&
      after.launched === before.launched + 1,
  );
  check(
    `back in the office, a notice links to what exists (${notice.links.join(', ')}; ${notice.people.join(', ')}); same game`,
    notice.links.includes('Open the objective') &&
      notice.links.includes('Design the page') &&
      notice.links.includes('Build the page') &&
      s1.gameId === s0.gameId,
  );
  await a.shoot('r6-launched-1440');
  // A link from the notice opens the task that was created.
  await clickEl(
    `[...document.querySelectorAll('[data-launch-notice] a')].find((l) => l.textContent.includes('Build the page'))`,
  );
  await sleep(700);
  const drawer = await evaluate(
    `({ search: location.search, title: [...document.querySelectorAll('[role=dialog] h2, [role=dialog] h1')].map((h) => h.textContent).join(' | ') })`,
  );
  notes.taskLink = drawer;
  check(
    `the notice's task link opens that task (${drawer.title})`,
    drawer.search.startsWith('?task=') && drawer.title.includes('Build the page'),
  );
  await escape();
  await sleep(300);
}

// ── 3. Layout at every size; screenshots at phone, tablet and desktop ────────
const SIZES = [
  { name: '390', width: 390, height: 844, touch: true, shoot: true },
  { name: '430', width: 430, height: 932, touch: true },
  { name: '390-landscape', width: 844, height: 390, touch: true },
  { name: '768', width: 768, height: 1024, touch: true, shoot: true },
  { name: '820', width: 820, height: 1180, touch: true },
  { name: '1024', width: 1024, height: 768, touch: false },
  { name: '1280', width: 1280, height: 800, touch: false },
  { name: '1440', width: 1440, height: 900, touch: false, shoot: true },
];
const STEPS = ['describe', 'context', 'plan', 'review', 'launch'];
for (const size of SIZES) {
  await viewport(size.width, size.height, size.touch);
  await a.go('/office');
  await officeReady();
  await sleep(300);
  await openNewWork();
  const facts = {};
  for (const name of STEPS) {
    if (name !== 'describe') {
      if (name === 'context') {
        await a.type(control('What do you want done?'), 'Prepare the pricing page launch');
        await next();
      } else if (name === 'plan') {
        await clickEl(
          `[...${SHEET}.querySelectorAll('input[type=radio]')].find((r) => /new project/i.test(r.closest('label')?.textContent ?? r.getAttribute('aria-label') ?? ''))`,
        );
        await a.type(control('Name of the new project'), `R6 ${size.name}`);
        facts['context-new'] = await layout(size.touch);
        await next();
      } else if (name === 'review') {
        for (const [index, title, who] of [
          [1, 'Design the page', 'emp_sarah_chen'],
          [2, 'Build the page', 'emp_ryan_miller'],
        ]) {
          await clickEl(button('Add an assignment'));
          const group = `${SHEET}.querySelector('[role=group][aria-label="Assignment ${String(index)}"]')`;
          await a.type(control('Who', group), who);
          await a.type(control('What they should do', group), title);
        }
        await clickEl(
          `[...${SHEET}.querySelectorAll('[role=group][aria-label="Assignment 2"] input[type=checkbox]')].find((c) => (c.closest('label')?.textContent ?? '').includes('Design the page'))`,
        );
        facts['plan-filled'] = await layout(size.touch);
        if (size.shoot) await a.shoot(`r6-plan-filled-${size.name}`);
        await next();
      } else {
        await next();
      }
      await waitFor(`${SHEET}.dataset.newWork === '${name}'`, 8000);
      await sleep(250);
    }
    facts[name] = await layout(size.touch);
    if (size.shoot) await a.shoot(`r6-${name}-${size.name}`);
  }
  notes[`layout-${size.name}`] = facts;
  const bad = Object.entries(facts).filter(
    ([, f]) => f.overflowDoc || f.overflowSheet || !f.footerInView,
  );
  check(
    `${size.name}: all five steps without horizontal overflow, the footer always in reach, Launch on the last (${facts.launch.primary})`,
    bad.length === 0 && /^Launch 2 assignments/.test(facts.launch.primary ?? ''),
  );
  if (size.touch) {
    const small = Object.entries(facts).flatMap(([s, f]) =>
      f.small.map((t) => `${s}: ${t.name} ${t.w}x${t.h}`),
    );
    check(
      `${size.name}: every control is at least 44 px on touch${small.length ? ` (${small.slice(0, 6).join('; ')})` : ''}`,
      small.length === 0,
    );
  }
  // Leave without launching: Discard.
  await closeSheet();
  await waitFor(`Boolean(${LEAVE})`, 5000);
  await clickEl(button('Discard', LEAVE));
  await sleep(300);
}
await viewport(1440, 900, false);

// ── 4. Back keeps the draft; closing asks; Discard creates nothing ───────────
await a.go('/office');
await officeReady();
await sleep(400);
{
  const before = await counts();
  const s0 = await state();
  await openNewWork();
  await fillDraft({ upTo: 'context', project: 'R6 back' });
  await evaluate('history.back()');
  await waitFor(`${SHEET}?.dataset.newWork === 'describe'`, 5000);
  const kept = await evaluate(`${control('What do you want done?')}.value`);
  await evaluate('history.forward()');
  await waitFor(`${SHEET}?.dataset.newWork === 'context'`, 5000);
  const keptName = await evaluate(`${control('Name of the new project')}.value`);
  check(
    'browser Back and Forward move between steps and keep the draft',
    kept === 'Prepare the pricing page launch' && keptName === 'R6 back',
  );
  // Escape asks; Escape again closes only the question; Keep editing stays.
  await evaluate(`document.activeElement?.blur()`);
  await clickEl(`${SHEET}.querySelector('h2')`);
  await escape();
  await sleep(400);
  const asked = await evaluate(
    `[...document.querySelectorAll('[role=dialog]')].some((d) => d.textContent.includes('Leave New work?'))`,
  );
  const focusIn = await evaluate(
    `Boolean(document.activeElement?.closest('[role=dialog]')?.textContent.includes('Leave New work?'))`,
  );
  await escape();
  await sleep(400);
  const stayed = await evaluate(
    `({ dialog: [...document.querySelectorAll('[role=dialog]')].some((d) => d.textContent.includes('Leave New work?')), path: location.pathname, step: ${SHEET}?.dataset.newWork })`,
  );
  check(
    'Escape on a started draft asks before leaving (focus in the question); Escape again closes only the question',
    asked && focusIn && !stayed.dialog && stayed.path === '/work/new' && stayed.step === 'context',
  );
  await escape();
  await sleep(400);
  await clickEl(button('Discard', LEAVE));
  await waitFor(`location.pathname === '/office'`, 5000);
  await sleep(400);
  const s1 = await state();
  check(
    'Discard closes it and creates nothing; the office kept its game and camera',
    JSON.stringify(await counts()) === JSON.stringify(before) &&
      s1.gameId === s0.gameId &&
      camera(s1) === camera(s0),
  );
}

// ── 5. Other entry points ────────────────────────────────────────────────────
{
  const officeButton = await evaluate(
    `Boolean([...document.querySelectorAll('a')].find((l) => l.textContent.trim() === 'New work' && !l.closest('[role=menu]')))`,
  );
  await clickEl(
    `[...document.querySelectorAll('a')].find((l) => l.textContent.trim() === 'New work' && !l.closest('[role=menu]'))`,
  );
  await waitFor(SHEET, 5000);
  check('the office has its own New work button', officeButton);
  // An untouched draft closes with Escape at once; the focus goes back to the button.
  await evaluate(`document.querySelector('[data-new-work] h2')?.focus()`);
  await escape();
  await waitFor(`location.pathname === '/office'`, 5000);
  await sleep(400);
  const back = await evaluate(
    `({ text: document.activeElement?.textContent?.trim(), tag: document.activeElement?.tagName, dialog: [...document.querySelectorAll('[role=dialog]')].some((d) => d.textContent.includes('Leave New work?')) })`,
  );
  notes.focusBack = back;
  check(
    `closing an untouched draft asks nothing, and the focus returns to what opened it (${back.tag} "${back.text}")`,
    !back.dialog && back.text === 'New work',
  );
  await spa('/employees/emp_sarah_chen?tab=work');
  await waitFor(
    `[...document.querySelectorAll('a')].some((l) => l.textContent.includes('Plan new work with'))`,
    10000,
  );
  await clickEl(
    `[...document.querySelectorAll('a')].find((l) => l.textContent.includes('Plan new work with'))`,
  );
  await waitFor(SHEET, 5000);
  await a.type(control('What do you want done?'), 'Refresh the logo');
  await next();
  await waitFor(`${SHEET}.dataset.newWork === 'context'`);
  const chosen = await evaluate(
    `[...${SHEET}.querySelectorAll('input[type=checkbox]:checked')].map((c) => c.closest('label')?.textContent ?? '')`,
  );
  check(
    `from an employee profile, that person is the one chosen (${chosen.length} chosen)`,
    chosen.length === 1 && chosen[0].includes('Sarah Chen'),
  );
  await closeSheet();
  await waitFor(`Boolean(${LEAVE})`, 5000);
  await clickEl(button('Discard', LEAVE));
  await sleep(300);
}

// ── 6. Leaks ─────────────────────────────────────────────────────────────────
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
    await spa('/work/new');
    await waitFor(SHEET, 5000);
    await sleep(80);
    await spa('/work/new?step=context');
    await sleep(80);
    await spa('/office');
    await sleep(150);
  };
  for (let i = 0; i < 3; i++) await cycle();
  const base = await snapshot();
  for (let i = 0; i < 12; i++) await cycle();
  const mid = await snapshot();
  for (let i = 0; i < 12; i++) await cycle();
  const end = await snapshot();
  notes.leak = { base, mid, end };
  check(
    `24 open/close cycles: same game, no extra canvases; listeners ${base.listeners} → ${mid.listeners} → ${end.listeners}, nodes ${base.nodes} → ${mid.nodes} → ${end.nodes} (no growth between 12 and 24)`,
    end.game === base.game &&
      end.canvases === base.canvases &&
      end.listeners <= mid.listeners &&
      end.nodes <= mid.nodes + 5,
  );
}

// ── 7. Reduced motion; the coordinator asked explicitly, failing honestly ────
{
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await spa('/work/new');
  await waitFor(SHEET, 5000);
  const motion = await evaluate(`(() => {
    const els = [document.querySelector('[data-sheet]'), ${SHEET}, ...${SHEET}.querySelectorAll('*')].filter(Boolean);
    const long = els.filter((e) => { const s = getComputedStyle(e); const d = (v) => Math.max(...v.split(',').map((x) => parseFloat(x) * (x.trim().endsWith('ms') ? 1 : 1000))); return d(s.transitionDuration) > 20 || (s.animationName !== 'none' && d(s.animationDuration) > 20); });
    return long.length;
  })()`);
  check(
    `reduced motion: no transition or animation longer than 20 ms in the sheet (${motion})`,
    motion === 0,
  );
  await send('Emulation.setEmulatedMedia', { features: [] });
  await spa('/office');
  await sleep(300);
}
const errors = [...new Set(page.errors)];
{
  // A coordinator configured in the browser, with no provider service running.
  await a.run(
    `commands.updateAgentConfig(me, { employeeId: 'emp_alex_morgan', patch: { provider: 'gemini', model: 'model-a' } });`,
  );
  const before = await counts();
  await openNewWork();
  await fillDraft({ upTo: 'context', project: 'R6 coordinator' });
  await next();
  await waitFor(`${SHEET}.dataset.newWork === 'plan'`);
  const label = await evaluate(
    `${control('Whose AI model drafts it')}.selectedOptions[0]?.textContent ?? ''`,
  );
  const untouched = JSON.stringify(await counts()) === JSON.stringify(before);
  await clickEl(button('Suggest a team'));
  await waitFor(
    `[...${SHEET}.querySelectorAll('[role=alert]')].some((e) => e.textContent.startsWith('No suggestion'))`,
    150000,
  );
  const failure = await evaluate(
    `[...${SHEET}.querySelectorAll('[role=alert]')].find((e) => e.textContent.startsWith('No suggestion')).textContent`,
  );
  notes.coordinator = { label, failure };
  check(
    `the coordinator is named with its model ("${label}") and asked only when pressed`,
    label.includes('model-a') && untouched,
  );
  check(
    `with no provider service, the suggestion fails honestly ("${failure.slice(0, 90)}…") and nothing is created`,
    JSON.stringify(await counts()) === JSON.stringify(before),
  );
  await a.shoot('r6-coordinator-failed-1440');
  await closeSheet();
  await waitFor(`Boolean(${LEAVE})`, 5000);
  await clickEl(button('Discard', LEAVE));
}

check('no console errors (before the deliberate provider failure)', errors.length === 0);
errors.slice(0, 5).forEach((e) => console.log(`  ${e.slice(0, 300)}`));
writeFileSync(join(outDir, 'notes.json'), JSON.stringify(notes, null, 2));
writeFileSync(
  join(outDir, 'checks.txt'),
  `${results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.label}`).join('\n')}\n`,
);
page.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
