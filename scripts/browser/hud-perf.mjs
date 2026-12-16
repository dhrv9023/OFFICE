// HUD performance probe (R4), PRODUCTION build: HUD panel open/close latency
// (click → panel painted, Escape → gone and painted), main-thread busy time with
// the office idle and a HUD panel open, and what 20 open/close cycles of every
// panel leave behind (JS listeners, DOM nodes, WebGL contexts). Desktop and a
// 390 px viewport with 4× CPU throttling (a main-thread slowdown only, not a
// device benchmark). Read-only: throwaway browser profile.
//
//   node scripts/browser/hud-perf.mjs [--dist dist] [--runs 3] [--out file.json]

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
const PORT = 9342;

const median = (values) => {
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.floor(sorted.length / 2)];
};
const PANELS = ['People', 'Needs you', 'Work'];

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
      const out = {};
      // Latency: click → painted (DOM present + next frame), Escape → painted.
      for (const name of PANELS) {
        const opens = [];
        const closes = [];
        for (let i = 0; i < 10; i++) {
          const [openMs, closeMs] = await evaluate(`new Promise((resolve) => {
            const button = [...document.querySelectorAll('nav[aria-label="Main"] button')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(name)}));
            const panel = () => document.querySelector('nav[aria-label="Main"] [role=dialog], nav[aria-label="Main"] [role=menu]');
            const until = (test, then) => { const check = () => test() ? requestAnimationFrame(() => then(performance.now())) : setTimeout(check, 0); check(); };
            const t0 = performance.now();
            button.click();
            until(() => panel(), (opened) => {
              const t1 = performance.now();
              document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              until(() => !panel(), (closed) => resolve([opened - t0, closed - t1]));
            });
          })`);
          opens.push(openMs);
          closes.push(closeMs);
          await sleep(150);
        }
        out[`${name} open ms`] = +median(opens).toFixed(1);
        out[`${name} close ms`] = +median(closes).toFixed(1);
      }
      // Busy time: office idle, then with each panel open.
      const busy = async (ms) => {
        const before = await metrics();
        await sleep(ms);
        const after = await metrics();
        return +(((after.TaskDuration - before.TaskDuration) / (ms / 1000)) * 100).toFixed(1);
      };
      out['idle busy %'] = await busy(5000);
      for (const name of ['People', 'Needs you']) {
        await evaluate(
          `[...document.querySelectorAll('nav[aria-label="Main"] button')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(name)})).click()`,
        );
        await sleep(500);
        out[`${name} open, busy %`] = await busy(5000);
        await evaluate(
          `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
        );
        await sleep(300);
      }
      // 20 open/close cycles of every panel: what remains.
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
      for (let i = 0; i < 20; i++) {
        for (const name of PANELS) {
          await evaluate(
            `[...document.querySelectorAll('nav[aria-label="Main"] button')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(name)})).click()`,
          );
          await sleep(40);
          await evaluate(
            `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
          );
          await sleep(40);
        }
      }
      const after = await snapshot();
      out['20 cycles: listeners, nodes, contexts Δ'] = [
        after.listeners - base.listeners,
        after.nodes - base.nodes,
        after.contexts - base.contexts,
      ];
      result[label] = out;
    }
    page.close();
    return result;
  } finally {
    await chrome.stop();
  }
}

const preview = await startVite({ port: 4197, mode: 'preview', outDir: DIST });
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
