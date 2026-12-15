// Minimal Chrome DevTools Protocol driver for browser verification of Project HQ.
// Development tooling only: never bundled into the app. Uses Node's built-in
// WebSocket (Node 22+); no extra dependencies.
//
// Start the app with `npx vite --port 5199` and Chrome with
// `google-chrome --headless=new --remote-debugging-port=9333 --user-data-dir=<dir>`.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const stallDetail = (params) => {
  const what = params.expression ?? params.url ?? '';
  return what ? ` (${String(what).split(/\s+/).join(' ').slice(0, 160)})` : '';
};

/** Connects to one page target. Collects console errors and uncaught exceptions. */
export async function connect(webSocketUrl) {
  const ws = new WebSocket(webSocketUrl);
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
  let nextId = 1;
  const pending = new Map();
  const errors = [];
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method === 'Page.javascriptDialogOpening') {
      // R5 diagnostics: a dialog nobody answers blocks every later call to the page.
      console.log(
        `  DIALOG (${msg.params.type}) opened by the page: ${String(msg.params.message).slice(0, 200)}`,
      );
    } else if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params.exceptionDetails.exception?.description ?? 'exception');
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push(msg.params.args.map((arg) => arg.value ?? arg.description).join(' '));
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, {
        resolve,
        reject,
        method,
        at: Date.now(),
        detail: stallDetail(params),
        url: params.url,
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  // R5 diagnostics: say once which call the browser has not answered for a minute
  // (a stalled script otherwise ends with no output at all).
  const reported = new Set();
  const watchdog = setInterval(() => {
    for (const [id, call] of pending) {
      if (reported.has(id) || Date.now() - call.at < 60000) continue;
      reported.add(id);
      console.log(`  STALLED: ${call.method} has had no answer for 60 s${call.detail}`);
      void probe(call);
    }
  }, 5000);
  watchdog.unref();
  ws.addEventListener('close', () => {
    clearInterval(watchdog);
  });
  /** What still answers while a call is stalled: the page, its network, the server. */
  const within = (promise, ms) =>
    Promise.race([
      promise.then(
        (value) => `answered: ${JSON.stringify(value).slice(0, 120)}`,
        (error) => `failed: ${String(error).slice(0, 120)}`,
      ),
      new Promise((resolve) => setTimeout(resolve, ms, `no answer in ${String(ms / 1000)} s`)),
    ]);
  const probe = async (call) => {
    const raw = (expression, awaitPromise = false) =>
      send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true }).then(
        (result) => result.result?.value,
      );
    console.log(`    page answers a trivial evaluate: ${await within(raw('location.href'), 5000)}`);
    console.log(
      `    page can fetch from its server: ${await within(raw("fetch('/?probe=' + Date.now(), { cache: 'no-store' }).then((r) => r.status)", true), 8000)}`,
    );
    const url = typeof call.url === 'string' ? call.url : null;
    if (url) {
      const node = (target) =>
        within(
          fetch(target, { signal: AbortSignal.timeout(8000) }).then((r) => r.status),
          9000,
        );
      console.log(`    the same URL from Node: ${await node(url)}`);
      console.log(
        `    provider status through the dev server, from Node: ${await node(new URL('/api/provider-service/status', url).href)}`,
      );
    }
  };
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? 'evaluation failed');
    }
    return result.result.value;
  };
  const waitFor = async (expression, timeout = 15000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (await evaluate(`!!(${expression})`).catch(() => false)) return;
      await sleep(100);
    }
    throw new Error(`Timed out waiting for: ${expression}`);
  };
  await send('Runtime.enable');
  await send('Page.enable');
  return { ws, send, evaluate, waitFor, errors, close: () => ws.close() };
}

/** Page helpers bound to one connection and the app's origin. */
export function app(page, origin, outDir) {
  const { send, evaluate, waitFor } = page;

  const viewport = async (width) => {
    const mobile = width < 500;
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height: mobile ? 844 : 900,
      deviceScaleFactor: 1,
      mobile,
    });
  };

  const go = async (path, theme = 'dark') => {
    await evaluate(`(() => {
      localStorage.setItem('project-hq:theme', '${theme}');
      localStorage.setItem('project-hq:sidebar-collapsed', 'false');
      localStorage.setItem('project-hq:office-intro-seen', 'true');
    })()`);
    await send('Page.navigate', { url: origin + path });
    await waitFor(`document.querySelector('main') && !document.body.innerText.includes('Loading')`);
    await sleep(600);
  };

  const shoot = async (name, { full = false } = {}) => {
    // R1: a background tab in headless Chrome produces no frames, so a capture
    // there can stall for minutes. Bring the tab to the front first.
    await send('Page.bringToFront');
    const overflow = await evaluate('document.documentElement.scrollWidth > window.innerWidth');
    if (full) {
      const height = await evaluate(
        `Math.max(document.documentElement.scrollHeight, (document.querySelector('main')?.scrollHeight ?? 0) + 120)`,
      );
      const width = await evaluate('window.innerWidth');
      await send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: width < 500,
      });
      await sleep(400);
    }
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(outDir, `${name}.png`), Buffer.from(data, 'base64'));
    if (full) await viewport(await evaluate('window.innerWidth'));
    return { name, overflow };
  };

  const click = (selector) => evaluate(`(${selector}).click()`);
  const button = (text, scope = 'document') =>
    `[...${scope}.querySelectorAll('button,a')].find(b => (b.getAttribute('aria-label') ?? b.textContent).trim().startsWith(${JSON.stringify(text)}))`;
  const dialog = (title) =>
    `[...document.querySelectorAll('[role=dialog],[role=alertdialog]')].find(d => d.textContent.includes(${JSON.stringify(title)}))`;
  const labelled = (scope, label) =>
    `(() => { const l = [...${scope}.querySelectorAll('label')].find(l => l.textContent.trim().startsWith(${JSON.stringify(label)})); return l.control ?? document.getElementById(l.htmlFor); })()`;

  /** Sets a form control the way a user would (React listens to input/change events). */
  const type = async (selector, value) => {
    await evaluate(`(() => {
      const el = ${selector};
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype
        : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    })()`);
  };

  /**
   * Reads the live workspace (development server only: modules are served from
   * /src). `w.runs` is the run store (Phase 2.3: runs are no longer in the workspace).
   */
  const workspace = (expression) =>
    evaluate(
      `(async () => { const { getWorkspace } = await import('/src/stores/workspace.ts'); const { getRuns } = await import('/src/stores/runs.ts'); const w = { ...getWorkspace(), runs: getRuns() }; return ${expression}; })()`,
    );

  /** Runs app commands as the founder (development server only). */
  const run = (body) =>
    evaluate(
      `(async () => { const { commands } = await import('/src/commands/index.ts'); const { USER_ACTOR: me } = await import('/src/domain/types/actor.ts'); ${body} })()`,
    );

  // Office walking with the development position handle (TD-50).
  const KEYS = { KeyW: 'w', KeyA: 'a', KeyS: 's', KeyD: 'd', KeyE: 'e', Tab: 'Tab' };
  const key = (code, type) =>
    send('Input.dispatchKeyEvent', {
      type,
      code,
      key: KEYS[code],
      windowsVirtualKeyCode: code === 'Tab' ? 9 : KEYS[code].toUpperCase().charCodeAt(0),
    });
  const tap = async (code) => {
    await key(code, 'keyDown');
    await sleep(60);
    await key(code, 'keyUp');
  };
  const position = () => evaluate('window.__projectHqOffice?.state()');
  // Tile axes: Down+Right = +col, Up+Left = -col, Up+Right = -row, Down+Left = +row.
  const walkAxis = async (axis, target) => {
    for (let i = 0; i < 150; i++) {
      const p = await position();
      const delta = target - p[axis];
      if (Math.abs(delta) < 0.15) return;
      const combo =
        axis === 'col'
          ? delta > 0
            ? ['KeyS', 'KeyD']
            : ['KeyW', 'KeyA']
          : delta > 0
            ? ['KeyS', 'KeyA']
            : ['KeyW', 'KeyD'];
      for (const code of combo) await key(code, 'keyDown');
      await sleep(Math.min(250, Math.max(40, Math.abs(delta) * 160)));
      for (const code of combo) await key(code, 'keyUp');
      await sleep(40);
    }
  };
  const openOffice = async (theme, width) => {
    await viewport(width);
    await go('/office', theme);
    await waitFor('window.__projectHqOffice?.state()', 20000);
    await sleep(1200);
    await evaluate(`document.querySelector('[aria-label="Virtual office"]').focus()`);
  };
  const walkTo = async (col, row) => {
    await walkAxis('row', 8.5); // the corridor
    await walkAxis('col', col);
    await walkAxis('row', row);
  };
  /**
   * R5: from the office, choose someone in the inspector's team list (their card),
   * open their profile from the card and go to a tab (Overview, Work, Talk, Settings).
   */
  const PROFILE = `document.querySelector('[data-employee-profile]')`;
  const openProfile = async (name, tab = 'Overview') => {
    await click(
      `[...document.querySelectorAll('aside[aria-label="Office inspector"] button')].find(b => b.textContent.includes(${JSON.stringify(name)}))`,
    );
    await waitFor(`document.querySelector('[data-employee-card]')`);
    await click(`document.querySelector('[data-employee-card] a[aria-label^="Open "]')`);
    await waitFor(PROFILE);
    await click(
      `[...${PROFILE}.querySelectorAll('[role=tab]')].find(t => t.textContent.trim() === ${JSON.stringify(tab)})`,
    );
    await sleep(400);
  };
  const inspector = () =>
    evaluate(`document.querySelector('aside[aria-label="Office inspector"]')?.innerText ?? ''`);

  return {
    viewport,
    go,
    shoot,
    click,
    button,
    dialog,
    labelled,
    type,
    workspace,
    run,
    tap,
    openOffice,
    walkTo,
    inspector,
    openProfile,
    PROFILE,
  };
}

/**
 * A pass/fail ledger printed as it goes (R6.1: also SKIP and ERROR).
 *  - PASS / FAIL: a check that ran, and its result (a FAIL is a product assertion failure).
 *  - SKIP: a check that did NOT run because something it depends on failed first.
 *  - ERROR: an exception inside a section (script or infrastructure); the rest of
 *    that section did not run.
 * SKIP and ERROR are never passes: they count against the script like a FAIL.
 */
export function checks() {
  const results = [];
  return {
    check(label, ok) {
      results.push({ label, ok: Boolean(ok), kind: ok ? 'pass' : 'fail' });
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
    },
    skip(label, reason) {
      results.push({ label, ok: false, kind: 'skip' });
      console.log(`SKIP  ${label} — not run: ${reason}`);
    },
    error(section, err) {
      const message = String(err?.message ?? err)
        .split(String.fromCharCode(10))[0]
        .slice(0, 300);
      results.push({ label: section, ok: false, kind: 'error' });
      console.log(`ERROR  ${section} — ${message} (the rest of this section did not run)`);
    },
    results,
  };
}

/** One ledger line per result, for checks.txt. */
export const ledgerLine = (r) =>
  `${{ pass: 'PASS', fail: 'FAIL', skip: 'SKIP', error: 'ERROR' }[r.kind ?? (r.ok ? 'pass' : 'fail')]}  ${r.label}`;

/**
 * Keyboard-only menu navigation by accessible name (R6.1). Focuses the menu
 * button, opens the menu with ArrowDown (WAI-ARIA: opens on the first item), then
 * presses ArrowDown until the focused menuitem's label (its first text-only span, not
 * the description under it) is exactly `name`, at
 * most once per item. Does not activate it: the caller presses Enter, so the
 * activation is part of the test. The order of the items does not matter.
 * Returns whether it got there and the labels it passed, for the report.
 */
export async function menuItemByKeyboard(page, buttonExpression, name) {
  const { send, evaluate, waitFor } = page;
  const arrowDown = async () => {
    for (const type of ['keyDown', 'keyUp'])
      await send('Input.dispatchKeyEvent', {
        type,
        key: 'ArrowDown',
        code: 'ArrowDown',
        windowsVirtualKeyCode: 40,
      });
    await sleep(80);
  };
  const focusedItem = `(() => { const e = document.activeElement; if (e?.getAttribute('role') !== 'menuitem') return null; return [...e.querySelectorAll('span')].filter((s) => s.children.length === 0).map((s) => s.textContent.trim()).find(Boolean) ?? e.textContent.trim(); })()`;
  await evaluate(`(${buttonExpression}).focus()`);
  await arrowDown();
  await waitFor(`document.activeElement?.getAttribute('role') === 'menuitem'`, 5000);
  const count = await evaluate(`document.querySelectorAll('[role=menu] [role=menuitem]').length`);
  const visited = [];
  for (let i = 0; i < count; i++) {
    const label = await evaluate(focusedItem);
    visited.push(label);
    if (label === name) return { reached: true, visited, count };
    await arrowDown();
  }
  return { reached: false, visited, count };
}
