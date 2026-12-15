// New work performance probe (R6), PRODUCTION build: click → painted for opening
// and closing the sheet beside the office, each step change, and the Review step
// with eight assignments; main-thread busy time with Review open beside the
// office; and what 20 full cycles (open → five steps → discard) leave behind.
// Desktop and a 390 px viewport with 4× CPU throttling (a main-thread slowdown
// only, not a device benchmark). Read-only: throwaway browser profile; nothing is
// launched.
//
//   node scripts/browser/new-work-perf.mjs [--dist dist] [--runs 3] [--out file.json]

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
const PORT = 9344;

const median = (values) => [...values].sort((x, y) => x - y)[Math.floor(values.length / 2)];

const TIMED = `(action, present) => new Promise((resolve) => {
  const t0 = performance.now();
  action();
  const check = () => (present() ? requestAnimationFrame(() => resolve(performance.now() - t0)) : setTimeout(check, 0));
  check();
})`;
const SHEET = `document.querySelector('[data-new-work]')`;
const OPEN = `[...document.querySelectorAll('a')].find((l) => l.textContent.trim() === 'New work')`;
const NEXT = `[...${SHEET}.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('Next:'))`;
const CLOSE = `document.querySelector('[data-sheet] [data-sheet-close]')`;
const DISCARD = `[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === 'Discard')`;
const SET = `(el, value) => { const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); }`;
const FIELD = (label, scope = SHEET) =>
  `(() => { const l = [...${scope}.querySelectorAll('label')].find((l) => l.textContent.trim().startsWith(${JSON.stringify(label)})); return l.control ?? document.getElementById(l.htmlFor); })()`;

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
    const set = (field, value) => evaluate(`(${SET})(${field}, ${JSON.stringify(value)})`);
    const atStep = (name) => `${SHEET}?.dataset.newWork === '${name}'`;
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
      const samples = { open: [], close: [], step: [], plan: [], review: [] };
      /** Open → five steps with eight assignments → discard. */
      const cycle = async (measure) => {
        const open = await timed(`${OPEN}.click()`, `Boolean(${SHEET}?.querySelector('h2'))`);
        await sleep(measure ? 200 : 30);
        const close = await timed(`${CLOSE}.click()`, `!${SHEET}`);
        await sleep(measure ? 200 : 30);
        await evaluate(`${OPEN}.click()`);
        await waitFor(`Boolean(${SHEET})`);
        await set(FIELD('What do you want done?'), 'Prepare the pricing page launch');
        const step = await timed(`${NEXT}.click()`, atStep('context'));
        await evaluate(
          `[...${SHEET}.querySelectorAll('input[type=radio]')].find((r) => r.closest('label').textContent.includes('A new project')).click()`,
        );
        await waitFor(`Boolean(${FIELD('Name of the new project')})`);
        await set(FIELD('Name of the new project'), 'Probe');
        const plan = await timed(`${NEXT}.click()`, atStep('plan'));
        for (let i = 1; i <= 8; i++) {
          await evaluate(
            `[...${SHEET}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Add an assignment').click()`,
          );
          await waitFor(
            `Boolean(${SHEET}.querySelector('[aria-label="Assignment ${String(i)}"]'))`,
          );
          await set(
            FIELD(
              'What they should do',
              `${SHEET}.querySelector('[aria-label="Assignment ${String(i)}"]')`,
            ),
            `Piece ${String(i)}`,
          );
        }
        const review = await timed(
          `${NEXT}.click()`,
          `${atStep('review')} && ${SHEET}.querySelectorAll('[data-review-row]').length === 8`,
        );
        if (measure) {
          samples.open.push(open);
          samples.close.push(close);
          samples.step.push(step);
          samples.plan.push(plan);
          samples.review.push(review);
        }
        await sleep(measure ? 150 : 30);
        return async () => {
          await evaluate(`${CLOSE}.click()`);
          await waitFor(`Boolean(${DISCARD})`);
          await evaluate(`${DISCARD}.click()`);
          await waitFor(`!${SHEET}`);
          await sleep(measure ? 150 : 30);
        };
      };
      await (
        await cycle(false)
      )(); // warm-up
      for (let i = 0; i < 6; i++) await (await cycle(true))();
      const out = {
        'open ms': +median(samples.open).toFixed(1),
        'close (empty) ms': +median(samples.close).toFixed(1),
        'describe → context ms': +median(samples.step).toFixed(1),
        'context → plan ms': +median(samples.plan).toFixed(1),
        'plan → review (8) ms': +median(samples.review).toFixed(1),
      };
      const busy = async (ms) => {
        const before = await metrics();
        await sleep(ms);
        const after = await metrics();
        return +(((after.TaskDuration - before.TaskDuration) / (ms / 1000)) * 100).toFixed(1);
      };
      out['idle busy %'] = await busy(5000);
      const leave = await cycle(false);
      await sleep(500);
      out['review open, busy %'] = await busy(5000);
      await leave();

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
      for (let i = 0; i < 10; i++) await (await cycle(false))();
      const mid = await snapshot();
      for (let i = 0; i < 10; i++) await (await cycle(false))();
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
