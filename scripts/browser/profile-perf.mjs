// Employee card and profile performance probe (R5), PRODUCTION build: how long
// the card, the profile sheet and a tab switch take to appear and to go (click →
// painted), main-thread busy time with the profile open beside the office, and
// what 20 full cycles (card → profile → three tabs → close) leave behind.
// Desktop and a 390 px viewport with 4× CPU throttling (a main-thread slowdown
// only, not a device benchmark). Read-only: throwaway browser profile.
//
//   node scripts/browser/profile-perf.mjs [--dist dist] [--runs 3] [--out file.json]

import { writeFileSync } from 'node:fs';
import { connect, sleep } from './cdp.mjs';
import { startChrome, startVite } from './harness.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};
const DIST = opt('dist', 'dist');
const RUNS = Number(opt('runs', '3'));
const OUT = opt('out', null);
const PORT = 9343;

const median = (values) => [...values].sort((x, y) => x - y)[Math.floor(values.length / 2)];

/** In-page: do `action`, wait until `present()` is true, then one frame; resolves the ms. */
const TIMED = `(action, present) => new Promise((resolve) => {
  const t0 = performance.now();
  action();
  const check = () => (present() ? requestAnimationFrame(() => resolve(performance.now() - t0)) : setTimeout(check, 0));
  check();
})`;
const PERSON = `[...document.querySelectorAll('nav[aria-label="Main"] [role=dialog] li button')].find((b) => b.textContent.includes('Daniel Kim'))`;
const PEOPLE = `[...document.querySelectorAll('nav[aria-label="Main"] button')].find((b) => b.getAttribute('aria-label') === 'People')`;
const CARD = `document.querySelector('[data-employee-card]')`;
const PROFILE = `document.querySelector('[data-employee-profile]')`;
const CLOSE_CARD = `(document.querySelector('[data-card-sheet] button[aria-label^="Close "]') ?? [...document.querySelectorAll('aside[aria-label="Office inspector"] button')].find((b) => b.getAttribute('aria-label') === 'Back to overview'))`;
const TAB = (name) =>
  `[...${PROFILE}.querySelectorAll('[role=tab]')].find((t) => t.textContent.trim() === '${name}')`;

async function run(preview) {
  const chrome = await startChrome({ port: PORT });
  try {
    const targets = await (await fetch(`http://127.0.0.1:${String(PORT)}/json/list`)).json();
    const page = await connect(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
    const { send, evaluate, waitFor } = page;
    await send('Performance.enable');
    const metrics = async () =>
      Object.fromEntries(
        (await send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]),
      );
    const contexts = async () => {
      const proto = await send('Runtime.evaluate', {
        expression: 'WebGLRenderingContext.prototype',
      });
      const found = await send('Runtime.queryObjects', {
        prototypeObjectId: proto.result.objectId,
      });
      const count = await send('Runtime.callFunctionOn', {
        objectId: found.objects.objectId,
        functionDeclaration: 'function () { return this.length; }',
        returnByValue: true,
      });
      return count.result.value;
    };
    const timed = (action, present) =>
      evaluate(`(${TIMED})(() => { ${action} }, () => ${present})`);
    const result = {};
    for (const [label, width, height, cpu] of [
      ['desktop', 1440, 900, 1],
      ['phone4x', 390, 844, 4],
    ]) {
      await send('Emulation.setCPUThrottlingRate', { rate: 1 });
      await send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: width < 500,
      });
      await send('Page.navigate', { url: `${preview.origin}/` });
      await sleep(600);
      await evaluate(`localStorage.setItem('project-hq:office-intro-seen', 'true')`);
      await send('Page.navigate', { url: `${preview.origin}/` });
      await waitFor(
        `document.querySelector('[aria-label="Camera"]') && document.querySelector('nav[aria-label="Main"]')`,
        60000,
      );
      await send('Page.bringToFront');
      await sleep(2000);
      await send('Emulation.setCPUThrottlingRate', { rate: cpu });
      const samples = { card: [], cardClose: [], profile: [], tab: [], profileClose: [] };
      const cycle = async (measure) => {
        await evaluate(`${PEOPLE}.click()`);
        await waitFor(`Boolean(${PERSON})`);
        const card = await timed(`${PERSON}.click()`, `Boolean(${CARD})`);
        await sleep(measure ? 600 : 80); // let the camera settle when measuring
        const profile = await timed(
          `${CARD}.querySelector('a[aria-label^="Open "]').click()`,
          `Boolean(${PROFILE}?.querySelector('h1'))`,
        );
        await sleep(measure ? 250 : 40);
        const tab = await timed(
          `${TAB('Work')}.click()`,
          `${TAB('Work')}.getAttribute('aria-selected') === 'true' && Boolean(${PROFILE}.querySelector('[aria-label="Workload"]'))`,
        );
        await evaluate(`${TAB('Talk')}.click()`);
        await evaluate(`${TAB('Settings')}.click()`);
        await sleep(measure ? 150 : 30);
        const profileClose = await timed(
          `document.querySelector('[data-sheet] [data-sheet-close]').click()`,
          `!${PROFILE}`,
        );
        await sleep(measure ? 250 : 40);
        const cardClose = await timed(`${CLOSE_CARD}.click()`, `!${CARD}`);
        if (measure) {
          samples.card.push(card);
          samples.profile.push(profile);
          samples.tab.push(tab);
          samples.profileClose.push(profileClose);
          samples.cardClose.push(cardClose);
        }
        await sleep(measure ? 200 : 40);
      };
      await cycle(false); // warm-up: first render of each view
      for (let i = 0; i < 8; i++) await cycle(true);
      const out = {
        'card open ms': +median(samples.card).toFixed(1),
        'card close ms': +median(samples.cardClose).toFixed(1),
        'profile open ms': +median(samples.profile).toFixed(1),
        'tab switch ms': +median(samples.tab).toFixed(1),
        'profile close ms': +median(samples.profileClose).toFixed(1),
      };
      const busy = async (ms) => {
        const before = await metrics();
        await sleep(ms);
        const after = await metrics();
        return +(((after.TaskDuration - before.TaskDuration) / (ms / 1000)) * 100).toFixed(1);
      };
      out['idle busy %'] = await busy(5000);
      await evaluate(`${PEOPLE}.click()`);
      await waitFor(`Boolean(${PERSON})`);
      await evaluate(`${PERSON}.click()`);
      await sleep(900);
      out['card open, busy %'] = await busy(5000);
      await evaluate(`${CARD}.querySelector('a[aria-label^="Open "]').click()`);
      await sleep(700);
      out['profile open, busy %'] = await busy(5000);
      await evaluate(`document.querySelector('[data-sheet] [data-sheet-close]').click()`);
      await sleep(300);
      await evaluate(`${CLOSE_CARD}?.click()`);
      await sleep(300);

      await send('Emulation.setCPUThrottlingRate', { rate: 1 });
      const snapshot = async () => {
        for (let i = 0; i < 3; i++) {
          await send('HeapProfiler.collectGarbage');
          await sleep(200);
        }
        const m = await metrics();
        return { listeners: m.JSEventListeners, nodes: m.Nodes, contexts: await contexts() };
      };
      const base = await snapshot();
      for (let i = 0; i < 10; i++) await cycle(false);
      const mid = await snapshot();
      for (let i = 0; i < 10; i++) await cycle(false);
      const end = await snapshot();
      out['cycles 0→10→20: listeners'] = [base.listeners, mid.listeners, end.listeners];
      out['cycles 0→10→20: nodes'] = [base.nodes, mid.nodes, end.nodes];
      out['cycles 0→10→20: contexts'] = [base.contexts, mid.contexts, end.contexts];
      result[label] = out;
    }
    page.close();
    return result;
  } finally {
    await chrome.stop();
  }
}

const preview = await startVite({ port: 4196, mode: 'preview', outDir: DIST });
const runs = [];
try {
  for (let i = 0; i < RUNS; i++) {
    console.log(`run ${String(i + 1)}/${String(RUNS)}…`);
    const result = await run(preview);
    console.log(JSON.stringify(result));
    runs.push(result);
  }
} finally {
  preview.stop();
}
if (OUT) writeFileSync(OUT, JSON.stringify(runs, null, 2));
