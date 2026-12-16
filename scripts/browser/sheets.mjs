// R2: pages as sheets above the persistent office, in a real browser: direct
// links, browser history, focus and Escape, scroll locking, the office paused
// while covered (and agent work carrying on), and failure isolation.
//
// Usage: node scripts/browser/sheets.mjs <origin> <cdpPort> <outDir>
// Fresh Chrome profile; provider service with an empty connections file; a
// scripted OpenAI-compatible model is served by this script on 127.0.0.1:8899.

import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { app, checks, connect, ledgerLine, menuItemByKeyboard, sleep } from './cdp.mjs';

const [origin, cdpPort, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const { check, skip, error, results } = checks();

/* ───────── Scripted model: one plan step, then a report ───────── */
let callId = 0;
let chats = 0;
let delayMs = 0;
const call = (name, args) => ({
  id: `call_${String(++callId)}`,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
const fake = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: 'fake-model' }] }));
      return;
    }
    chats += 1;
    setTimeout(() => {
      res.end(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  call('submit_plan', {
                    objective: 'Review.',
                    steps: [{ id: 's1', title: 'Look', tools: ['list_projects'] }],
                  }),
                  call('begin_step', { step_id: 's1' }),
                  call('list_projects', {}),
                  call('complete_step', { step_id: 's1', outcome: 'Done.' }),
                  call('submit_report', { summary: 'Reviewed while the office was paused.' }),
                ],
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 20 },
        }),
      );
    }, delayMs);
  });
});
await new Promise((resolve) => fake.listen(8899, '127.0.0.1', resolve));

const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const page = await connect(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
const { send, evaluate, waitFor } = page;
const a = app(page, origin, outDir);
await send('Page.enable');

const spa = (path) =>
  evaluate(
    `(history.pushState({}, '', ${JSON.stringify(path)}), dispatchEvent(new PopStateEvent('popstate')))`,
  );
const where = () =>
  evaluate(`({
    path: location.pathname,
    sheet: document.querySelector('[data-sheet]')?.dataset.sheet ?? null,
    label: document.querySelector('[data-sheet]')?.getAttribute('aria-label') ?? null,
    host: document.querySelector('[data-office-host]')?.dataset.officeHost ?? null,
    focusInSheet: Boolean(document.querySelector('[data-sheet]')?.contains(document.activeElement)),
    focusInOffice: Boolean(document.querySelector('[data-office-host]')?.contains(document.activeElement)),
    focus: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent?.trim().slice(0, 30) ?? null,
    h1: [...document.querySelectorAll('h1')].filter((h) => !h.closest('[inert]')).map((h) => h.textContent.trim()),
    game: window.__projectHqOffice?.state() ? { id: window.__projectHqOffice.state().gameId, paused: window.__projectHqOffice.state().paused, loop: window.__projectHqOffice.state().loopRunning } : null,
  })`);
const key = async (k, code, vk, extra = {}) => {
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: k,
    code,
    windowsVirtualKeyCode: vk,
    ...extra,
  });
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: k,
    code,
    windowsVirtualKeyCode: vk,
    ...extra,
  });
};
const escape = () => key('Escape', 'Escape', 27);
const tab = (shift = false) => key('Tab', 'Tab', 9, shift ? { modifiers: 8 } : {});
const inApp = (body) =>
  evaluate(`(async () => {
    const { commands } = await import('/src/commands/index.ts');
    const { USER_ACTOR: me } = await import('/src/domain/types/actor.ts');
    const { getWorkspace } = await import('/src/stores/workspace.ts');
    const ok = (r) => { if (!r.ok) throw new Error(r.error.message); return r.value; };
    ${body}
  })()`);

await send('Page.navigate', { url: `${origin}/` });
await sleep(1500);
await a.viewport(1440);
await evaluate(`localStorage.setItem('project-hq:office-intro-seen', 'true')`);

// ── 1. Direct links: every route opens its sheet on a fresh load ──────────────
const ROUTES = [
  ['/', null, null], // R4: the office is home
  ['/dashboard', 'full', 'Dashboard'],
  ['/office', null, null],
  ['/workforce', 'full', 'Workforce'],
  ['/workforce/departments/dept_design', 'side', 'Department'],
  ['/workforce/plans/new', 'full', 'Business objective'],
  ['/employees', 'full', 'Employees'],
  ['/approvals', 'side', 'Approvals'],
  ['/runs', 'full', 'Runs'],
  ['/projects', 'full', 'Projects'],
  ['/tasks', 'full', 'Tasks'],
  ['/meetings', 'full', 'Meetings'],
  ['/activity', 'full', 'Activity'],
  ['/settings', 'full', 'Settings'],
  ['/no-such-page', 'full', 'Page not found'],
];
const timings = {};
let wrong = [];
for (const [path, kind, label] of ROUTES) {
  const started = Date.now();
  await send('Page.navigate', { url: origin + path });
  await waitFor(
    kind === null
      ? `document.querySelector('[aria-label="Camera"]')`
      : `document.querySelector('[data-sheet] h1')`,
    30000,
  );
  timings[path] = Date.now() - started;
  const w = await where();
  const gameLoaded = await evaluate(`Boolean(document.querySelector('[data-office-host] canvas'))`);
  const ok =
    w.sheet === kind &&
    w.label === label &&
    (kind === null ? w.host === 'shown' : !w.focusInOffice) &&
    (kind === 'full' ? !gameLoaded : true);
  if (!ok) wrong.push(`${path} ${JSON.stringify({ ...w, gameLoaded })}`);
}
check(
  `a fresh load of every route opens its sheet (and full sheets do not load the game)`,
  wrong.length === 0,
);
wrong.forEach((line) => console.log(`  ${line.slice(0, 300)}`));
// A fresh load leaves focus at the top of the document: the skip link comes first.
await send('Page.navigate', { url: `${origin}/projects` });
await waitFor(`document.querySelector('[data-sheet] h1')`, 30000);
await sleep(300);
await tab();
check(
  'on a fresh load of a page the first Tab stop is still the skip link',
  /skip/i.test((await evaluate('document.activeElement?.textContent ?? ""')) ?? ''),
);
console.log(`  time to page content on a fresh load (ms): ${JSON.stringify(timings)}`);
check(
  'a deep link shows its page without waiting for the office (each under 3 s here)',
  Object.entries(timings).every(([path, ms]) => path === '/office' || ms < 3000),
);
await a.shoot('deep-link-tasks');

// ── 2. Browser back and forward ───────────────────────────────────────────────
await send('Page.navigate', { url: `${origin}/office` });
await waitFor(`window.__projectHqOffice?.state()`, 30000);
await sleep(800);
const game = (await where()).game.id;
for (const path of ['/projects', '/approvals', '/runs', '/office']) {
  await spa(path);
  await sleep(250);
}
const history = [];
for (const step of ['back', 'back', 'back', 'back', 'forward', 'forward']) {
  await evaluate(`history.${step}()`);
  await sleep(450);
  history.push(await where());
}
const expected = ['/runs', '/approvals', '/projects', '/office', '/projects', '/approvals'];
check(
  `back and forward visit the right pages (${history.map((h) => h.path).join(' → ')})`,
  history.every((h, i) => h.path === expected[i]),
);
check(
  'after each step focus is in the sheet, or (on the office) not lost',
  history.every((h) => (h.sheet ? h.focusInSheet : h.focus !== null)),
);
check(
  'the same game throughout history navigation',
  history.every((h) => h.game?.id === game),
);
check(
  'one visible page heading at a time',
  history.every((h) => h.h1.length <= 1),
);

/**
 * R6.1: each section below runs on its own. An exception is reported as ERROR
 * (never a pass), the page is put back in a known state, and the next section
 * still runs.
 */
const recover = async () => {
  delayMs = 0;
  await send('Network.enable');
  await send('Network.setBlockedURLs', { urls: [] });
  await send('Network.setCacheDisabled', { cacheDisabled: false });
  await a.viewport(1440);
  await send('Page.navigate', { url: `${origin}/office` });
  await waitFor(`document.querySelector('main')`, 30000);
  await sleep(800);
};
const section = async (name, body) => {
  try {
    await body();
  } catch (err) {
    error(name, err);
    await recover();
  }
};
let w;

// ── 3. Escape, dialogs above sheets, scroll lock, focus return ────────────────
await section('3. Escape, dialogs above sheets, focus return', async () => {
  await spa('/office');
  await sleep(300);
  // R4: from the HUD's Work menu, by keyboard. R6.1: the item is found by its
  // name, not by its position (R6 put "New work" first).
  const WORK = `document.querySelector('nav[aria-label="Main"] button[aria-label="Work"]')`;
  const menu = await menuItemByKeyboard(page, WORK, 'Projects');
  check(
    `keyboard: ArrowDown through the Work menu reaches "Projects" (${menu.visited.join(' → ')})`,
    menu.reached,
  );
  const OPENED = 'opening a page from the HUD moves focus into its sheet';
  const DIALOG = 'Escape closes the dialog above a sheet, not the sheet';
  const LOCKED = 'the page is scroll-locked under the dialog and released after';
  const RETURN =
    'the next Escape closes the sheet and focus returns to the control that opened it (R4: Work)';
  if (!menu.reached) {
    for (const label of [OPENED, DIALOG, LOCKED, RETURN]) skip(label, '"Projects" was not reached');
    await escape();
  } else {
    // A key that activates a button needs its text in CDP.
    await key('Enter', 'Enter', 13, { text: String.fromCharCode(13) });
    await sleep(500);
    w = await where();
    check(`${OPENED} (${w.path})`, w.path === '/projects' && w.focusInSheet);
    if (w.path !== '/projects') {
      for (const label of [DIALOG, LOCKED, RETURN]) skip(label, 'the Projects page did not open');
    } else {
      await evaluate(
        `[...document.querySelectorAll('[data-sheet] button')].find((b) => /new project/i.test(b.textContent)).click()`,
      );
      await waitFor(`document.querySelector('[role=dialog][aria-modal=true]')`);
      const locked = await evaluate(`document.body.style.overflow`);
      await escape();
      await sleep(400);
      w = await where();
      const dialogGone = await evaluate(
        `!document.querySelector('[role=dialog][aria-modal=true]')`,
      );
      check(DIALOG, dialogGone && w.path === '/projects');
      check(LOCKED, locked === 'hidden' && (await evaluate('document.body.style.overflow')) === '');
      await escape();
      await sleep(500);
      w = await where();
      check(RETURN, w.path === '/office' && w.focus === 'Work');
    }
  }
  // Escape while typing does not close a page.
  await spa('/workforce/plans/new');
  await sleep(500);
  await evaluate(`document.querySelector('[data-sheet] textarea').focus()`);
  await escape();
  await sleep(300);
  check(
    'Escape typed in a form field leaves the page open',
    (await where()).path === '/workforce/plans/new',
  );

  // Tab never reaches the office under a full sheet.
  await spa('/tasks');
  await sleep(500);
  let reachedOffice = false;
  for (let i = 0; i < 80 && !reachedOffice; i++) {
    await tab(i % 7 === 6);
    reachedOffice = (await where()).focusInOffice;
  }
  check('under a full sheet Tab and Shift+Tab never reach the office', !reachedOffice);
});

// ── 4. The office is paused under a full sheet; agent work carries on ─────────
await section('4. Office paused under a full sheet', async () => {
  await inApp(`
  const { defaultGrants } = await import('/src/domain/rules/access.ts');
  ok(commands.updateAccessProfile(me, { employeeId: 'emp_alex_morgan', status: 'active', grants: defaultGrants({ departmentId: 'dept_management' }) }));
  return true;`);
  await a.go('/settings?tab=ai');
  await waitFor(`document.body.innerText.includes('Model connections')`);
  await a.type(a.labelled('document', 'Name'), 'Fake model');
  await a.type(a.labelled('document', 'Base URL'), 'http://127.0.0.1:8899/v1');
  await a.click(a.button('Save connection'));
  await waitFor(`document.body.innerText.includes('http://127.0.0.1:8899/v1')`);
  await inApp(
    `ok(commands.updateAgentConfig(me, { employeeId: 'emp_alex_morgan', patch: { provider: 'oai-fake-model', model: 'fake-model' } })); return true;`,
  );
  await spa('/office');
  await waitFor(`window.__projectHqOffice?.state()`, 30000);
  await sleep(500);
  await spa('/projects');
  await sleep(500);
  delayMs = 1500;
  const before = await where();
  const started = await evaluate(`(async () => {
  const { agentRuntime } = await import('/src/app/agentRuntime.ts');
  const p = agentRuntime.start('emp_alex_morgan', 'Review the projects.');
  window.__r2run = p.then((r) => (r.ok ? r.run.status : 'refused:' + r.error.code));
  return true;
})()`);
  let alwaysPaused = true;
  for (let i = 0; i < 12; i++) {
    await sleep(250);
    const s = await where();
    if (!(s.game?.paused && !s.game.loop)) alwaysPaused = false;
  }
  const outcome = await evaluate('window.__r2run');
  check(
    `an agent run completes while the office is paused (${String(outcome)}; paused throughout: ${String(alwaysPaused)})`,
    started && before.game?.paused && alwaysPaused && outcome === 'completed',
  );
  delayMs = 0;
  await spa('/office');
  await sleep(400);
  const resumed = await where();
  check(
    'closing the sheet resumes the office',
    resumed.game && !resumed.game.paused && resumed.game.loop,
  );
});

// ── 5. Phone: the HUD opens pages as sheets (R4: was the navigation drawer) ────
await section('5. Phone: the HUD opens pages as sheets', async () => {
  await a.viewport(390);
  await sleep(400);
  await evaluate(
    `[...document.querySelectorAll('nav[aria-label="Main"] button')].find(b => (b.getAttribute('aria-label') ?? '').startsWith('Needs you')).click()`,
  );
  await waitFor(`document.querySelector('[role=dialog][aria-label="Needs you"]')`);
  await evaluate(
    `[...document.querySelectorAll('[role=dialog][aria-label="Needs you"] a')].find((l) => l.textContent.trim() === 'All approvals').click()`,
  );
  await sleep(600);
  w = await where();
  check(
    'on a phone the HUD opens a page, which covers the office (paused)',
    w.path === '/approvals' && w.host === 'covered' && w.game?.paused,
  );
  await a.shoot('phone-approvals');
  await a.viewport(1440);
});

// ── 6. If the office cannot start, everything else still works ───────────────
await section('6. Office failure', async () => {
  await send('Network.enable');
  await send('Network.setBlockedURLs', { urls: ['*createGame*'] });
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.navigate', { url: `${origin}/office` });
  await waitFor(`document.body.innerText.includes("The office couldn't be displayed")`, 30000);
  check(
    'a failing office shows an office-unavailable state with the team list beside it',
    await evaluate(`Boolean(document.querySelector('aside[aria-label="Office inspector"]'))`),
  );
  await spa('/tasks');
  await sleep(500);
  check('…and the other pages still work', (await where()).h1.includes('Tasks'));
  await spa('/office');
  await sleep(300);
  await send('Network.setBlockedURLs', { urls: [] });
  await evaluate(
    `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Try again').click()`,
  );
  await waitFor(`window.__projectHqOffice?.state()`, 30000);
  const contexts = await evaluate(`document.querySelectorAll('[data-office-host] canvas').length`);
  check('after the failure clears, "Try again" starts exactly one office', contexts === 1);
});

const errors = [...new Set(page.errors)].filter(
  (e) =>
    !e.includes('createGame') &&
    !e.includes('Failed to fetch dynamically imported module') &&
    !e.includes('ERR_BLOCKED'),
);
check('no unexpected console errors', errors.length === 0);
errors.slice(0, 5).forEach((e) => console.log(`  ${e.slice(0, 300)}`));
console.log(`  model requests: ${String(chats)}`);
writeFileSync(join(outDir, 'checks.txt'), `${results.map(ledgerLine).join('\n')}\n`);
page.close();
fake.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
