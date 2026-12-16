// R7.7: the final UI checks, in a real browser, with the real app, commands and runtime and
// a scripted OpenAI-compatible model on 127.0.0.1:8899.
//  1. a request expires while a page covers the office: every screen says so at that moment,
//     before the minute sweep records it; a decision left open cannot be made; tab switching,
//     reload, and two tabs deciding late;
//  2. Continue and Retry: the plan page and run cards offer what the run page offers; pressed
//     many times they start one run;
//  3. every main screen at 1440x900, 768x1024, 390x844, 844x390 and 320x568: nothing wider
//     than the window, no control cut off, a name on every control, targets of 24 px or
//     with that much room (WCAG 2.5.8), 44 px for the office's own controls on touch;
//  4. text at 200 %; keyboard focus always visible; reduced motion; landmarks and headings.
// Emulated viewports and touch are not real devices, and no screen reader is run.
//
// Usage: node scripts/browser/ui-closeout.mjs <origin> <cdpPort> <outDir>

import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { app, checks, connect, ledgerLine, sleep } from './cdp.mjs';

const [origin, cdpPort, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const { check, error, results } = checks();
const notes = {};

const fake = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify(
        req.url === '/v1/models'
          ? { data: [{ id: 'fake-model' }] }
          : {
              choices: [
                { finish_reason: 'stop', message: { role: 'assistant', content: 'Finished.' } },
              ],
              usage: { prompt_tokens: 10, completion_tokens: 5 },
            },
      ),
    );
  });
});
await new Promise((resolve) => fake.listen(8899, '127.0.0.1', resolve));

/** Every page of every tab reads the clock this much later (0: the real time). */
const CLOCK = `(() => { const by = Number(localStorage.getItem('closeout:clock') ?? 0); if (!by) return; const Real = Date; window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + by); } static now() { return Real.now() + by; } }; })();`;
const openTab = async (path = '/') => {
  const target = await (
    await fetch(`http://127.0.0.1:${cdpPort}/json/new?about:blank`, { method: 'PUT' })
  ).json();
  const page = await connect(target.webSocketDebuggerUrl);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
  const a = app(page, origin, outDir);
  await a.viewport(1440);
  await page.send('Page.navigate', { url: origin + path });
  await page.waitFor(
    `document.querySelector('main') && !document.body.innerText.includes('Loading')`,
    30000,
  );
  await sleep(500);
  return { page, a, id: target.id };
};
const first = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const A = await openTab('/settings?tab=ai');
for (const target of first)
  if (target.type === 'page') await fetch(`http://127.0.0.1:${cdpPort}/json/close/${target.id}`);
const { page, a } = A;
const { send, evaluate, waitFor } = page;

const inApp = (tab, body) =>
  tab.page.evaluate(`(async () => {
    const { commands, gatewayFor, runRecorder, workspaceLifecycle } = await import('/src/commands/index.ts');
    const { USER_ACTOR: me } = await import('/src/domain/types/actor.ts');
    const { getWorkspace } = await import('/src/stores/workspace.ts');
    const { getRuns } = await import('/src/stores/runs.ts');
    const { defaultGrants } = await import('/src/domain/rules/access.ts');
    const { agentRuntime } = await import('/src/app/agentRuntime.ts');
    const ok = (r) => { if (!r.ok) throw new Error(r.error.message); return r.value; };
    ${body}
  })()`);
const section = async (name, body) => {
  try {
    await body();
  } catch (err) {
    error(name, err);
  }
};
const until = async (read, what, timeout = 12000) => {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await read().catch(() => null);
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(60);
  }
};
/** What the page says, without the choices inside its filters. */
const said = (tab = A) =>
  tab.page.evaluate(
    `(() => { const m = document.querySelector('main').cloneNode(true); m.querySelectorAll('option, canvas').forEach((o) => o.remove()); return m.textContent; })()`,
  );
const ASKS =
  /waiting for your (decision|approval)|Waiting for you(?! ·|0|Nothing)|Needs your approval|[1-9]\d* waiting/i;
await evaluate(`localStorage.setItem('project-hq:office-intro-seen', 'true')`);
await waitFor(`document.body.innerText.includes('Model connections')`);
await a.type(a.labelled('document', 'Name'), 'Fake model');
await a.type(a.labelled('document', 'Base URL'), 'http://127.0.0.1:8899/v1');
await a.click(a.button('Save connection'));
await waitFor(`document.body.innerText.includes('http://127.0.0.1:8899/v1')`);

const ALEX = 'emp_alex_morgan';
const SARAH = 'emp_sarah_chen';
const made = await inApp(
  A,
  `const project = ok(commands.createProject(me, { name: 'Website relaunch for our existing customers' }));
   ok(commands.updateProject(me, { projectId: project.id, patch: { status: 'active' } }));
   ok(commands.updateAccessProfile(me, { employeeId: '${ALEX}', status: 'active', grants: [...defaultGrants({ departmentId: 'dept_management' }), { permission: 'task.delete', scope: 'any', requiresApproval: true }] }));
   ok(commands.updateAccessProfile(me, { employeeId: '${SARAH}', status: 'active', grants: defaultGrants({ departmentId: 'dept_design' }) }));
   for (const employeeId of ['${ALEX}', '${SARAH}']) ok(commands.updateAgentConfig(me, { employeeId, patch: { provider: 'oai-fake-model', model: 'fake-model' } }));
   const now = () => new Date().toISOString();
   const blank = (f) => ({ id: runRecorder.newId(), employeeId: '${SARAH}', origin: 'instruction', instruction: 'Write the launch copy.', messageId: null, retryOf: null, continuesRunId: null, link: null, status: 'preparing', providerId: 'oai-fake-model', model: 'fake-model', startedAt: now(), updatedAt: now(), endedAt: null, iterations: 1, activeMs: 900, usage: { inputTokens: 10, outputTokens: 5, costUsd: null }, steps: [], pendingExecutionIds: [], result: '', error: null, transcript: [], plan: null, deliverable: null, toolCalls: 0, ...f });
   const launch = (objective, employeeId, title) => { const draft = ok(commands.createPlan(me, { objective, projectId: project.id, assignments: [{ id: 'a1', title, employeeId }] })); return ok(commands.launchPlan(me, { planId: draft.id })); };
   // Alex's run waits for a request.
   const old = ok(commands.createTask(me, { projectId: project.id, departmentId: 'dept_management', title: 'Old checklist', assigneeId: '${ALEX}' }));
   const cleanup = launch('Clean up the old lists', '${ALEX}', 'Remove the old list');
   const waiting = blank({ employeeId: '${ALEX}', instruction: 'Remove the old list.', link: { kind: 'assignment', planId: cleanup.id, assignmentId: 'a1' } });
   ok(runRecorder.record(waiting)); ok(runRecorder.record({ ...waiting, status: 'running' }));
   const { execution } = ok(gatewayFor('${ALEX}').request({ type: 'deleteTask', input: { taskId: old.id } }, { requestId: waiting.id + ':1', reason: 'It is superseded by the new one.' }));
   ok(runRecorder.record({ ...waiting, status: 'waiting_for_approval', pendingExecutionIds: [execution.id], steps: [{ at: now(), kind: 'action', name: 'deleteTask', input: execution.summary, outcome: '', status: 'awaiting_approval', executionId: execution.id }] }));
   const approval = getWorkspace().approvals.at(-1);
   // Sarah's runs failed: one in a plan, one on an action the workflow refuses.
   const copy = launch('Launch the new website with a clear story', '${SARAH}', 'Write the copy');
   const copyTask = copy.assignments[0].taskId;
   const failed = blank({ link: { kind: 'assignment', planId: copy.id, assignmentId: 'a1' } });
   ok(runRecorder.record(failed));
   const refused = ok(gatewayFor('${SARAH}').request({ type: 'changeTaskStatus', input: { taskId: copyTask, status: 'in_review' } }, { requestId: failed.id + ':1' })).execution;
   ok(runRecorder.record({ ...failed, status: 'failed', endedAt: now(), error: { code: 'rate_limited', message: 'Too many requests: the provider asked to wait.' }, steps: [{ at: now(), kind: 'action', name: 'changeTaskStatus', input: refused.summary, outcome: refused.error?.message ?? '', status: refused.status, executionId: refused.id }] }));
   await workspaceLifecycle.flush();
   return { projectId: project.id, approvalId: approval.id, expiresAt: approval.expiresAt, waitingId: waiting.id, cleanupId: cleanup.id, copyId: copy.id, copyTask, failedId: failed.id, refusedId: refused.id };`,
);
notes.made = made;
const approvalStatus = (tab = A) =>
  inApp(tab, `return getWorkspace().approvals.find((x) => x.id === '${made.approvalId}').status;`);

/* ───────── 3 and 4 first: they need the request and the failures as they are ───────── */
const SCREENS = [
  ['office', '/office', `document.querySelector('[aria-label="Virtual office"] canvas')`],
  ['approvals', '/approvals', `document.body.innerText.includes('Before you decide')`],
  ['employees', '/employees', `document.body.innerText.includes('Sarah Chen')`],
  ['profile', `/employees/${SARAH}`, `document.querySelector('[data-employee-profile]')`],
  ['profile work', `/employees/${SARAH}?tab=work`, `document.querySelector('article')`],
  [
    'run failed',
    `/runs/${made.failedId}`,
    `document.querySelector('section[aria-label="What you can do"] button')`,
  ],
  ['runs', '/runs', `document.querySelector('article')`],
  ['plan', `/workforce/plans/${made.copyId}`, `document.querySelector('#report-heading')`],
  ['workforce', '/workforce', `document.body.innerText.includes('Decisions waiting')`],
  ['tasks', '/tasks', `document.body.innerText.includes('Write the copy')`],
  ['task drawer', `/tasks?task=${made.copyTask}`, `document.querySelector('#task-details-title')`],
  ['project', `/projects/${made.projectId}`, `document.querySelector('main h1')`],
  ['dashboard', '/dashboard', `document.querySelector('main h1')`],
];
const SIZES = [
  [1440, 900, false],
  [768, 1024, true],
  [390, 844, true],
  [844, 390, true],
  [320, 568, true],
];
let screenWidth = 1440;
const setSize = async (width, height, touch) => {
  screenWidth = width;
  await send('Emulation.setTouchEmulationEnabled', {
    enabled: touch,
    maxTouchPoints: touch ? 5 : 1,
  });
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: touch,
  });
};
/** What is wrong with the screen as it stands. */
/** `width`: the screen's. A phone's own `innerWidth` grows to fit a page that is too wide. */
const auditOf = (width) => `(() => {
  const wide = ${String(width)};
  const shown = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !e.closest('[inert], [aria-hidden="true"]') && !e.closest('.sr-only'); };
  const name = (e) => { const by = e.getAttribute('aria-labelledby'); const label = e.id ? document.querySelector('label[for="' + CSS.escape(e.id) + '"]') : null; return (e.getAttribute('aria-label') || (by && by.split(/\\s+/).map((i) => document.getElementById(i)?.textContent ?? '').join(' ')) || label?.textContent || e.closest('label')?.textContent || e.textContent || e.getAttribute('title') || '').trim(); };
  const tell = (e) => e.tagName.toLowerCase() + ' "' + (name(e) || e.outerHTML.slice(0, 60)).slice(0, 40) + '"';
  const modal = [...document.querySelectorAll('[aria-modal="true"]')].at(-1);
  const root = modal ?? document;
  const controls = [...root.querySelectorAll('button, a[href], input, select, textarea, [role="button"], [role="tab"]')].filter(shown).filter((e) => e.type !== 'hidden');
  const scrolls = (e) => { for (let p = e.parentElement; p; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll)/.test(s.overflowX) && p.scrollWidth > p.clientWidth + 1) return true; } return false; };
  const area = (e) => { for (let p = e.parentElement; p; p = p.parentElement) if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p; return null; };
  const inline = (e) => e.tagName === 'A' && getComputedStyle(e).display === 'inline';
  return {
    wide: Math.max(innerWidth, document.documentElement.scrollWidth) > wide + 1,
    cut: controls.filter((e) => { const r = e.getBoundingClientRect(); return (r.right > wide + 1 || r.left < -1) && !scrolls(e); }).map(tell),
    unnamed: controls.filter((e) => !name(e)).map(tell),
    small: controls.filter((e) => {
      // WCAG 2.5.8: at least 24 px, or a 24 px circle round its middle that no other target touches.
      const r = e.getBoundingClientRect();
      if (inline(e) || Math.min(r.width, r.height) >= 23.5) return false;
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      return controls.some((o) => {
        if (o === e || o.contains(e) || e.contains(o) || area(o) !== area(e)) return false;
        const q = o.getBoundingClientRect();
        const near = Math.hypot(Math.max(q.left - x, 0, x - q.right), Math.max(q.top - y, 0, y - q.bottom));
        const tiny = Math.min(q.width, q.height) < 23.5 && Math.hypot(q.left + q.width / 2 - x, q.top + q.height / 2 - y) < 24;
        return near < 12 || tiny;
      });
    }).map((e) => { const r = e.getBoundingClientRect(); return tell(e) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height); }),
    office44: matchMedia('(pointer: coarse)').matches ? [...document.querySelectorAll('nav[aria-label="Main"] button, [aria-label="Camera"] button, [data-attention], [data-attention-more]')].filter(shown).filter((e) => Math.min(e.getBoundingClientRect().height, e.getBoundingClientRect().width) < 43.5).map((e) => { const r = e.getBoundingClientRect(); return tell(e) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height); }) : [],
    h1: document.querySelectorAll('h1').length,
    main: document.querySelectorAll('main').length,
    alt: [...document.querySelectorAll('img')].filter((e) => shown(e) && !e.hasAttribute('alt')).length,
  };
})()`;
const audit = async (label, problems) => {
  const found = await evaluate(auditOf(screenWidth));
  for (const [what, value] of Object.entries(found)) {
    const bad =
      what === 'wide'
        ? value
        : what === 'h1' || what === 'main'
          ? false
          : Array.isArray(value)
            ? value.length > 0
            : value > 0;
    if (bad)
      problems.push({ label, what, value: Array.isArray(value) ? value.slice(0, 6) : value });
  }
  if (found.main !== 1) problems.push({ label, what: 'main landmarks', value: found.main });
  return found;
};
await section('3. layouts', async () => {
  for (const [width, height, touch] of SIZES) {
    await setSize(width, height, touch);
    const problems = [];
    for (const [name, path, ready] of SCREENS) {
      await a.go(path);
      await until(() => evaluate(`Boolean(${ready})`), name);
      await sleep(name === 'office' ? 900 : 250);
      await audit(name, problems);
      if (width !== 768 || name === 'office')
        await a.shoot(`closeout-${name.replace(' ', '-')}-${String(width)}x${String(height)}`);
    }
    notes[`layout ${String(width)}x${String(height)}`] = problems;
    check(
      `${String(width)}x${String(height)}: ${String(SCREENS.length)} screens, nothing too wide, cut off, unnamed or too small${problems.length ? ` ${JSON.stringify(problems).slice(0, 900)}` : ''}`,
      problems.length === 0,
    );
  }
  await setSize(1440, 900, false);
});
await section('4. text and keyboard', async () => {
  const problems = [];
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    await setSize(width, height, width < 500);
    for (const [name, path, ready] of SCREENS) {
      await a.go(path);
      await until(() => evaluate(`Boolean(${ready})`), name);
      await evaluate(`document.documentElement.style.fontSize = '200%'`);
      await sleep(350);
      const found = await evaluate(auditOf(screenWidth));
      if (found.wide || found.cut.length)
        problems.push({ width, name, wide: found.wide, cut: found.cut.slice(0, 5) });
      if (name === 'run failed' || name === 'approvals')
        await a.shoot(`closeout-text200-${name.replace(' ', '-')}-${String(width)}`);
    }
  }
  notes.text200 = problems;
  check(
    `text at 200 %, at 1440 and 390 wide: the window is never too wide and no control is cut off (a page may scroll sideways inside its sheet)${problems.length ? ` ${JSON.stringify(problems).slice(0, 900)}` : ''}`,
    problems.length === 0,
  );

  await setSize(1440, 900, false);
  const unseen = [];
  let visited = 0;
  for (const [name, path, ready] of SCREENS.filter(([n]) => n !== 'tasks')) {
    await a.go(path);
    await until(() => evaluate(`Boolean(${ready})`), name);
    for (let i = 0; i < 25; i++) {
      for (const type of ['keyDown', 'keyUp'])
        await send('Input.dispatchKeyEvent', {
          type,
          key: 'Tab',
          code: 'Tab',
          windowsVirtualKeyCode: 9,
        });
      const at = await evaluate(
        `(() => { const e = document.activeElement; if (!e || e === document.body) return null; const look = (x) => { const s = getComputedStyle(x); return (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || (s.boxShadow !== 'none' && s.boxShadow !== ''); }; const r = e.getBoundingClientRect(); return { seen: look(e) || (e.parentElement ? look(e.parentElement) : false), on: r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth, tell: e.tagName + ' ' + (e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40) }; })()`,
      );
      if (!at) continue;
      visited += 1;
      if (!at.seen || !at.on) unseen.push({ name, ...at });
    }
  }
  notes.keyboard = { visited, unseen };
  check(
    `keyboard: ${String(visited)} stops over ${String(SCREENS.length - 1)} screens, focus always visible and on screen${unseen.length ? ` ${JSON.stringify(unseen).slice(0, 700)}` : ''}`,
    unseen.length === 0,
  );

  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  const moving = [];
  for (const [name, path, ready] of SCREENS) {
    await a.go(path);
    await until(() => evaluate(`Boolean(${ready})`), name);
    const list = await evaluate(
      `document.getAnimations().filter((x) => x.playState === 'running' && (x.effect?.getComputedTiming().duration ?? 0) > 20).map((x) => (x.animationName ?? x.transitionProperty) + ' on ' + x.effect.target?.className?.toString().slice(0, 40))`,
    );
    if (list.length) moving.push({ name, list: list.slice(0, 4) });
  }
  await send('Emulation.setEmulatedMedia', { features: [] });
  check(
    `reduced motion: nothing animates on any screen${moving.length ? ` ${JSON.stringify(moving).slice(0, 500)}` : ''}`,
    moving.length === 0,
  );
});

// ── 2. Recovery ──────────────────────────────────────────────────────────────
await section('2. recovery', async () => {
  const offered = async (path, ready, name) => {
    await a.go(path);
    await until(() => evaluate(`Boolean(${ready})`), path);
    await sleep(1200); // the model connections load after the page
    return evaluate(
      `[...document.querySelectorAll('main button')].some((b) => b.textContent.trim().startsWith(${JSON.stringify(name)}))`,
    );
  };
  const PLAN = `/workforce/plans/${made.copyId}`;
  const both = async () => [
    await offered(
      `/runs/${made.failedId}`,
      `document.querySelector('section[aria-label="What you can do"]')`,
      'Continue',
    ),
    await offered(PLAN, `document.querySelector('#report-heading')`, 'Continue'),
  ];
  const ready = await both();
  await inApp(
    A,
    `ok(commands.updateAccessProfile(me, { employeeId: '${SARAH}', status: 'suspended', grants: getWorkspace().accessProfiles['${SARAH}'].grants })); await workspaceLifecycle.flush();`,
  );
  const suspended = await both();
  const reason = await said();
  await inApp(
    A,
    `ok(commands.updateAccessProfile(me, { employeeId: '${SARAH}', status: 'active', grants: getWorkspace().accessProfiles['${SARAH}'].grants })); await workspaceLifecycle.flush();`,
  );
  check(
    `Continue: the run page and the plan page agree, with access (${JSON.stringify(ready)}) and without (${JSON.stringify(suspended)}, with the reason)`,
    ready.every(Boolean) && !suspended.some(Boolean) && reason.includes('AI access is suspended.'),
  );
  await offered(PLAN, `document.querySelector('#report-heading')`, 'Continue');
  const runs = await evaluate(
    `(async () => { const b = [...document.querySelectorAll('main button')].find((x) => x.textContent.trim() === 'Continue assignment'); for (let i = 0; i < 5; i++) b.click(); await new Promise((r) => setTimeout(r, 2500)); const { getRuns } = await import('/src/stores/runs.ts'); return getRuns().filter((r) => r.continuesRunId === '${made.failedId}').map((r) => r.status); })()`,
  );
  const gone = !(await evaluate(
    `[...document.querySelectorAll('main button')].some((x) => x.textContent.trim() === 'Continue assignment')`,
  ));
  check(
    `Continue pressed five times on the plan page: one run (${JSON.stringify(runs)}), the page stays, the button goes`,
    runs.length === 1 && gone && (await evaluate('location.pathname')) === PLAN,
  );
});

// ── 1. Expiry ────────────────────────────────────────────────────────────────
await section('1. expiry', async () => {
  // Both tabs now read a clock that reaches the expiry in a few seconds.
  const shift = (ms) =>
    evaluate(
      `localStorage.setItem('closeout:clock', '${String(Date.parse(made.expiresAt) - Date.now() - ms)}')`,
    );
  const B = await openTab('/runs');
  const PATHS = [
    '/workforce',
    '/approvals',
    `/runs/${made.waitingId}`,
    `/workforce/plans/${made.cleanupId}`,
    '/runs',
    `/employees/${ALEX}`,
    '/dashboard',
    '/workforce/departments/dept_management',
  ];
  const wrong = [];
  for (const path of PATHS) {
    await shift(5000);
    await a.go(path);
    const before = await said();
    const left = await evaluate(`${String(Date.parse(made.expiresAt))} - Date.now()`);
    await sleep(Math.max(0, left) + 250);
    const after = await said();
    const status = await approvalStatus();
    if (!ASKS.test(before) || ASKS.test(after) || status !== 'pending')
      wrong.push({
        path,
        before: ASKS.test(before),
        after: ASKS.exec(after)?.[0] ?? false,
        status,
      });
  }
  check(
    `eight screens, each open when the request expired: all asked before, none a quarter of a second after, and no record was written${wrong.length ? ` ${JSON.stringify(wrong).slice(0, 500)}` : ''}`,
    wrong.length === 0,
  );

  // A decision left open across the expiry.
  await shift(9000);
  await a.go('/approvals');
  await a.click(
    `[...document.querySelectorAll('main button')].find((b) => b.textContent.startsWith('Approve'))`,
  );
  const dialog = `document.querySelector('[role=alertdialog]')`;
  await until(() => evaluate(`Boolean(${dialog})`), 'the decision');
  const confirm = `[...${dialog}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Approve and apply')`;
  const enabled = await evaluate(`!${confirm}.disabled`);
  const left = await evaluate(`${String(Date.parse(made.expiresAt))} - Date.now()`);
  await sleep(Math.max(0, left) + 300);
  const closed = await evaluate(
    `${confirm}.disabled && ${dialog}.innerText.includes('has expired')`,
  );
  await a.shoot('closeout-expired-dialog');
  check(
    'a decision left open past the expiry can no longer be made, and says why',
    enabled && closed,
  );

  // Hidden while it expired, then shown again.
  await shift(4000);
  await a.go('/workforce');
  await B.page.send('Page.bringToFront');
  await sleep(6000);
  await send('Page.bringToFront');
  await sleep(1200);
  check(
    'a tab that was in the background when it expired says so when shown',
    !ASKS.test(await said()),
  );

  // Two tabs decide after the expiry, before any sweep: refused in both.
  await shift(5000);
  await Promise.all([a.go('/approvals'), B.a.go('/runs')]);
  const rest = await evaluate(`${String(Date.parse(made.expiresAt))} - Date.now()`);
  await sleep(Math.max(0, rest) + 200);
  const late = await Promise.all(
    [A, B].map((tab) =>
      inApp(
        tab,
        `const r = commands.approveRequest(me, { approvalId: '${made.approvalId}' }); return r.ok ? r.value.approval.status : 'refused';`,
      ),
    ),
  );
  const exists = await inApp(
    A,
    `return Object.values(getWorkspace().tasks).some((t) => t.title === 'Old checklist');`,
  );
  check(
    `two tabs approve after the expiry: never applied (${JSON.stringify(late)})`,
    late.every((s) => s === 'expired' || s === 'refused') && exists,
  );
  await B.page.send('Page.reload');
  await sleep(1500);
  await a.go(`/runs/${made.waitingId}`);
  await until(
    () =>
      inApp(
        A,
        `return getRuns().find((r) => r.id === '${made.waitingId}').status === 'timed_out';`,
      ),
    'the run to end',
    20000,
  );
  const end = await said();
  const at = end.search(ASKS);
  const ending = {
    record: await approvalStatus(),
    asks: at < 0 ? null : end.slice(Math.max(0, at - 60), at + 40),
  };
  check(
    `after a reload the expiry is on record and the run has ended as timed out (${JSON.stringify(ending)})`,
    ending.record === 'expired' && ending.asks === null,
  );
  await evaluate(`localStorage.removeItem('closeout:clock')`);
  B.page.close();
});

const errors = [...new Set(page.errors)];
check('no console errors', errors.length === 0);
errors.slice(0, 5).forEach((e) => console.log(`  ${e.slice(0, 300)}`));
writeFileSync(join(outDir, 'notes.json'), JSON.stringify(notes, null, 2));
writeFileSync(join(outDir, 'checks.txt'), `${results.map(ledgerLine).join('\n')}\n`);
fake.close();
page.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
