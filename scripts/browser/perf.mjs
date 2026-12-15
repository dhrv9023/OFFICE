// Office performance probe (R1). Read-only: it creates throwaway browser profiles
// and changes no repository data.
//
//   node scripts/browser/perf.mjs [--dist dist] [--runs 3] [--software] [--out file.json]
//                                 [--skip-office] [--skip-react] [--label text]
//
// Office scenarios run against the PRODUCTION build in --dist (run `npm run build`
// first), served by `vite preview`. The React workload runs against the Vite DEV
// server, because it seeds tasks through the app's command modules; its numbers
// are development-build numbers and only comparable with each other.
//
// Every run uses a new headless Chrome profile. Medians are reported over runs.
// "measured" = read from the browser; "estimate" = computed from what was measured
// (texture memory = width × height × 4 bytes of live WebGL textures; it excludes
// framebuffers, renderbuffers, mipmaps and driver overhead).
//
// CPU throttling (DevTools) slows the main thread only. It is NOT a benchmark of a
// real low-end device: GPU, memory and thermal limits are not reproduced.

import { cpus, totalmem } from 'node:os';
import { writeFileSync } from 'node:fs';
import { connect, sleep } from './cdp.mjs';
import { startChrome, startVite } from './harness.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};
const flag = (name) => args.includes(`--${name}`);
const RUNS = Number(opt('runs', '3'));
const DIST = opt('dist', 'dist');
const OUT = opt('out', null);
const SOFTWARE = flag('software');
const LABEL = opt('label', '');
const CHROME_PORT = 9340;

/* ───────────────────────── In-page instrumentation ───────────────────────── */

const INSTRUMENT = `(() => {
  const s = (window.__perf = { draws: 0, live: new Map(), bound: new WeakMap(), uploads: 0,
    longTasks: [], usableAt: null, react: { commits: 0, ms: 0 } });
  for (const C of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    if (!C) continue;
    const p = C.prototype;
    const wrap = (name, after) => { const f = p[name]; p[name] = function (...a) { const r = f.apply(this, a); after.call(this, a, r); return r; }; };
    wrap('drawArrays', () => { s.draws++; });
    wrap('drawElements', () => { s.draws++; });
    wrap('bindTexture', function (a) { s.bound.set(this, a[1]); });
    wrap('texImage2D', function (a) {
      let w, h; if (a.length >= 9) { w = a[3]; h = a[4]; } else { const src = a[a.length - 1]; w = src?.width; h = src?.height; }
      const t = s.bound.get(this); if (t) s.live.set(t, { w: Math.ceil(w || 0), h: Math.ceil(h || 0) }); s.uploads++;
    });
    wrap('deleteTexture', (a) => { s.live.delete(a[0]); });
  }
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) s.longTasks.push(Math.round(e.duration)); })
    .observe({ type: 'longtask', buffered: true }); } catch {}
  new MutationObserver((_, o) => {
    if (document.querySelector('[aria-label="Camera"]') && document.querySelector('[aria-label="Virtual office"] canvas')) {
      s.usableAt = performance.now(); o.disconnect();
    }
  }).observe(document, { childList: true, subtree: true });
  // React development build: commit count and render time (actualDuration) per commit.
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, isDisabled: false, renderers: new Map(),
    inject() { return 1; }, checkDCE() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id, root) { s.react.commits++; s.react.ms += root?.current?.actualDuration ?? 0; } };
})();`;

/* ───────────────────────── Helpers ───────────────────────── */

const median = (values) => {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return +(v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2).toFixed(2);
};
/** Medians of every numeric leaf across runs (same shape as one run). */
function medianOf(runs) {
  const first = runs[0];
  if (typeof first === 'number') return median(runs);
  if (Array.isArray(first) || first === null || typeof first !== 'object') return first;
  return Object.fromEntries(
    Object.keys(first).map((key) => [key, medianOf(runs.map((r) => r?.[key]))]),
  );
}

async function openPage(port) {
  const targets = await (await fetch(`http://127.0.0.1:${String(port)}/json/list`)).json();
  const page = await connect(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  const bytes = new Map();
  page.ws.addEventListener('message', (event) => {
    const m = JSON.parse(event.data);
    if (m.method === 'Network.loadingFinished')
      bytes.set(m.params.requestId, m.params.encodedDataLength);
  });
  page.bytes = bytes;
  await page.send('Network.enable');
  await page.send('Performance.enable');
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: INSTRUMENT });
  return page;
}

function tools(page, origin) {
  const { send, evaluate, waitFor } = page;
  const metrics = async () =>
    Object.fromEntries(
      (await send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]),
    );
  const viewport = async ({ width, height, dpr = 1, mobile = false }) => {
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: dpr,
      mobile,
    });
    await send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  };
  const cpu = (rate) => send('Emulation.setCPUThrottlingRate', { rate });
  const network = (conditions) =>
    send(
      'Network.emulateNetworkConditions',
      conditions ?? { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
    );
  const goto = async (path) => {
    await send('Page.navigate', { url: origin + path });
    await sleep(150);
    await waitFor(`document.querySelector('main')`, 120000);
  };
  const officeReady = () =>
    waitFor(`window.__perf?.usableAt !== null && window.__perf?.usableAt !== undefined`, 120000);
  const spa = (path) =>
    evaluate(
      `(history.pushState({}, '', ${JSON.stringify(path)}), dispatchEvent(new PopStateEvent('popstate')))`,
    );

  /** Main-thread share, browser frame rate, and how often the office actually drew. */
  const sample = async (ms) => {
    const before = await metrics();
    const r = await evaluate(`new Promise((resolve) => {
      const p = window.__perf; let last = performance.now(); const start = last; let draws = p.draws;
      let lastDrawn = null; const drawnGaps = []; let ticks = 0; let drawn = 0;
      const tick = (t) => { ticks++;
        if (p.draws > draws) { drawn++; if (lastDrawn !== null) drawnGaps.push(t - lastDrawn); lastDrawn = t; }
        draws = p.draws; last = t;
        if (t - start < ${ms}) requestAnimationFrame(tick);
        else { drawnGaps.sort((a, b) => a - b); const sec = (t - start) / 1000;
          const q = (f) => drawnGaps.length ? +drawnGaps[Math.min(drawnGaps.length - 1, Math.floor(drawnGaps.length * f))].toFixed(1) : null;
          resolve({ browserFps: +(ticks / sec).toFixed(1), drawnFps: +(drawn / sec).toFixed(1),
            drawnGapP50: q(0.5), drawnGapP95: q(0.95) }); } };
      requestAnimationFrame(tick);
    })`);
    const after = await metrics();
    const wall = after.Timestamp - before.Timestamp;
    r.busyPct = +(((after.TaskDuration - before.TaskDuration) / wall) * 100).toFixed(1);
    r.scriptPct = +(((after.ScriptDuration - before.ScriptDuration) / wall) * 100).toFixed(1);
    return r;
  };
  const walking = async (ms) => {
    await evaluate(`document.querySelector('[aria-label="Virtual office"]').focus()`);
    let stop = false;
    const loop = (async () => {
      let right = true;
      while (!stop) {
        const key = right
          ? { code: 'KeyD', key: 'd', windowsVirtualKeyCode: 68 }
          : { code: 'KeyA', key: 'a', windowsVirtualKeyCode: 65 };
        await send('Input.dispatchKeyEvent', { type: 'keyDown', ...key });
        await sleep(900);
        await send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
        right = !right;
      }
    })();
    const r = await sample(ms);
    stop = true;
    await loop;
    return r;
  };
  const textures = () =>
    evaluate(`(() => { const v = [...window.__perf.live.values()];
      return { count: v.length, estimateMB: +(v.reduce((a, t) => a + t.w * t.h * 4, 0) / 1048576).toFixed(1), uploads: window.__perf.uploads }; })()`);
  const queryCount = async (protoExpr, fn = 'function(){ return this.length; }') => {
    const proto = await send('Runtime.evaluate', { expression: protoExpr });
    const q = await send('Runtime.queryObjects', { prototypeObjectId: proto.result.objectId });
    const r = await send('Runtime.callFunctionOn', {
      objectId: q.objects.objectId,
      functionDeclaration: fn,
      returnByValue: true,
    });
    await send('Runtime.releaseObject', { objectId: q.objects.objectId });
    return r.result.value;
  };
  const listenerCounts = async () => {
    const out = {};
    for (const target of ['window', 'document', 'document.body']) {
      const o = await send('Runtime.evaluate', { expression: target });
      const { listeners } = await send('DOMDebugger.getEventListeners', {
        objectId: o.result.objectId,
      });
      out[target.replace('document.', '')] = listeners.length;
    }
    return out;
  };
  const lifecycleSnapshot = async () => {
    // R1.1: the texture tracker keeps texture objects, and each texture keeps its
    // WebGL context alive. Forget them before counting contexts (textures are
    // measured earlier), or the probe would report its own retention.
    await evaluate('window.__perf.live.clear()');
    await send('Runtime.discardConsoleEntries');
    for (let i = 0; i < 3; i++) {
      await send('HeapProfiler.collectGarbage');
      await sleep(300);
    }
    const m = await metrics();
    return {
      webglContextsAlive: await queryCount('WebGLRenderingContext.prototype'),
      webglContextsNotLost: await queryCount(
        'WebGLRenderingContext.prototype',
        'function(){ return this.filter((c) => !c.isContextLost()).length; }',
      ),
      canvasesAlive: await queryCount('HTMLCanvasElement.prototype'),
      listeners: await listenerCounts(),
      jsListenersTotal: m.JSEventListeners,
      heapMB: +(m.JSHeapUsedSize / 1048576).toFixed(1),
      domNodes: m.Nodes,
    };
  };
  return {
    metrics,
    viewport,
    cpu,
    network,
    goto,
    officeReady,
    spa,
    sample,
    walking,
    textures,
    lifecycleSnapshot,
  };
}

const DESKTOP = { width: 1440, height: 900, dpr: 1, mobile: false };
const PHONE = { width: 390, height: 844, dpr: 3, mobile: true };
const SLOW_4G = {
  offline: false,
  latency: 150,
  downloadThroughput: (1.6 * 1024 * 1024) / 8,
  uploadThroughput: (750 * 1024) / 8,
};

/* ───────────────────────── Office run (production build) ───────────────────────── */

async function officeRun(origin) {
  const chrome = await startChrome({ port: CHROME_PORT, gpu: !SOFTWARE });
  const page = await openPage(CHROME_PORT);
  const t = tools(page, origin);
  const env = {
    browser: (await page.send('Browser.getVersion')).product,
  };
  try {
    await t.goto('/');
    await page.evaluate(`localStorage.setItem('project-hq:office-intro-seen', 'true')`);
    env.gpu =
      await page.evaluate(`(() => { const g = document.createElement('canvas').getContext('webgl'); if (!g) return 'no webgl';
      const e = g.getExtension('WEBGL_debug_renderer_info'); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER); })()`);

    const cold = async (viewport, cpuRate, net) => {
      await t.viewport(viewport);
      await page.send('Network.setCacheDisabled', { cacheDisabled: true });
      await t.cpu(cpuRate);
      await t.network(net);
      await page.send('Page.navigate', { url: 'about:blank' });
      await sleep(300);
      page.bytes.clear();
      await t.goto('/office');
      await t.officeReady();
      await sleep(1500);
      const r = await page.evaluate(`({
        fcpMs: Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? -1),
        officeUsableMs: Math.round(window.__perf.usableAt),
        longestTaskMs: Math.max(0, ...window.__perf.longTasks),
        longTasksOver50: window.__perf.longTasks.length,
      })`);
      r.transferKB = Math.round([...page.bytes.values()].reduce((a, b) => a + b, 0) / 1024);
      await page.send('Network.setCacheDisabled', { cacheDisabled: false });
      await t.cpu(1);
      await t.network(null);
      return r;
    };
    const coldDesktop = await cold(DESKTOP, 1, null);
    const coldPhoneThrottled = await cold(PHONE, 4, SLOW_4G);

    // R2: a deep link to a page that covers the office (a full sheet).
    const coldDeepLink = async (viewport, cpuRate, net) => {
      await t.viewport(viewport);
      await page.send('Network.setCacheDisabled', { cacheDisabled: true });
      await t.cpu(cpuRate);
      await t.network(net);
      await page.send('Page.navigate', { url: 'about:blank' });
      await sleep(300);
      page.bytes.clear();
      const started = Date.now();
      await page.send('Page.navigate', { url: origin + '/tasks' });
      await page.waitFor(`document.querySelector('[data-sheet] h1')`, 120000);
      const r = await page.evaluate(`({
        fcpMs: Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? -1),
        pageShownMs: Math.round(performance.now()),
        gameCodeLoaded: performance.getEntriesByType('resource').some((e) => e.name.includes('createGame')),
        gameStarted: Boolean(document.querySelector('[data-office-host] canvas')),
      })`);
      r.wallMs = Date.now() - started;
      await sleep(1000);
      r.transferKB = Math.round([...page.bytes.values()].reduce((a, b) => a + b, 0) / 1024);
      await page.send('Network.setCacheDisabled', { cacheDisabled: false });
      await t.cpu(1);
      await t.network(null);
      return r;
    };
    const deepLinkDesktop = await coldDeepLink(DESKTOP, 1, null);
    const deepLinkPhoneThrottled = await coldDeepLink(PHONE, 4, SLOW_4G);

    const steady = async (viewport, cpuRate) => {
      await t.cpu(1);
      await t.viewport(viewport);
      await t.goto('/office');
      await t.officeReady();
      await sleep(2000);
      const textures = await t.textures();
      await t.cpu(cpuRate);
      await sleep(500);
      const idle = await t.sample(5000);
      const walk = await t.walking(5000);
      // R2: a full sheet over the running office; it should stop drawing.
      const navStart = await page.evaluate('performance.now()');
      await t.spa('/projects');
      await page.waitFor(`document.querySelector('[data-sheet] h1')`, 30000);
      const sheetShownMs = Math.round((await page.evaluate('performance.now()')) - navStart);
      await sleep(500);
      const covered = await t.sample(5000);
      await t.spa('/office');
      await sleep(500);
      const resumed = await t.sample(2000);
      await t.cpu(1);
      return { textures, idle, walking: walk, sheetShownMs, covered, resumed };
    };
    const desktop = await steady(DESKTOP, 1);
    const phoneCpu4x = await steady(PHONE, 4);

    // Lifecycle (R2): the office is persistent. After its first start and one
    // warm-up round, open and close a page above it 10 times (client-side
    // navigation); the baseline already holds the one live game.
    await t.viewport(DESKTOP);
    await t.goto('/');
    await sleep(1000);
    const cycle = async () => {
      await t.spa('/office');
      await page.waitFor(`document.querySelector('[aria-label="Camera"]')`, 60000);
      await sleep(600);
      await t.spa('/');
      await sleep(300);
    };
    await cycle();
    await t.spa('/approvals');
    await sleep(300);
    const lifecycleStart = await t.lifecycleSnapshot();
    for (let i = 0; i < 10; i++) await cycle();
    await t.spa('/approvals');
    await sleep(300);
    const lifecycleAfter10 = await t.lifecycleSnapshot();
    const delta = Object.fromEntries(
      Object.entries(lifecycleAfter10).map(([key, value]) => [
        key,
        typeof value === 'number'
          ? +(value - lifecycleStart[key]).toFixed(1)
          : Object.fromEntries(
              Object.entries(value).map(([k, v]) => [k, v - lifecycleStart[key][k]]),
            ),
      ]),
    );
    const errors = [...new Set(page.errors)];
    return {
      env,
      coldDesktop,
      coldPhoneThrottled,
      deepLinkDesktop,
      deepLinkPhoneThrottled,
      desktop,
      phoneCpu4x,
      lifecycle: { start: lifecycleStart, after10: lifecycleAfter10, delta },
      consoleErrors: errors.length,
      errorSamples: errors.slice(0, 3),
    };
  } finally {
    page.close();
    await chrome.stop();
  }
}

/* ───────────────────────── React workload (development build) ───────────────────────── */

async function reactRun(origin) {
  const chrome = await startChrome({ port: CHROME_PORT, gpu: !SOFTWARE });
  const page = await openPage(CHROME_PORT);
  const t = tools(page, origin);
  await t.viewport(DESKTOP);
  const prepare = async (path) => {
    await t.goto(path);
    if (path === '/office') await t.officeReady();
    await sleep(1500);
  };
  /** 20 commands; time to the next painted frame, and React commit work they caused. */
  const bench = (command) =>
    page.evaluate(`(async () => {
      const { commands } = await import('/src/commands/index.ts');
      const { USER_ACTOR: me } = await import('/src/domain/types/actor.ts');
      const { getWorkspace } = await import('/src/stores/workspace.ts');
      const w = getWorkspace();
      const emp = Object.keys(w.employees)[0];
      const task = Object.values(w.tasks)[0];
      const times = []; const r0 = { ...window.__perf.react };
      for (let i = 0; i < 20; i++) {
        const t0 = performance.now();
        const r = ${command};
        if (!r.ok) return { error: r.error.message };
        await new Promise((res) => requestAnimationFrame(() => setTimeout(res, 0)));
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      return { medianMs: +times[10].toFixed(1), p95Ms: +times[18].toFixed(1),
        commitsPerCommand: +((window.__perf.react.commits - r0.commits) / 20).toFixed(1),
        reactRenderMsPerCommand: +((window.__perf.react.ms - r0.ms) / 20).toFixed(2) };
    })()`);
  const MESSAGE = `commands.sendMessage(me, { to: emp, body: 'perf probe ' + i })`;
  const RETITLE = `commands.updateTask(me, { taskId: task.id, patch: { title: 'Probe task 0 v' + i } })`;
  try {
    await t.goto('/');
    await page.evaluate(`localStorage.setItem('project-hq:office-intro-seen', 'true')`);
    // Commands are refused until the workspace has loaded and no import/reset runs.
    for (let waited = 0; ; waited += 250) {
      const ready = await page.evaluate(
        `import('/src/stores/appStatus.ts').then(({ getAppStatus }) => { const s = getAppStatus(); return s.phase.status === 'ready' && s.operation === null; })`,
      );
      if (ready) break;
      if (waited > 60000) throw new Error('the workspace never became ready');
      await sleep(250);
    }
    const seeded = await page.evaluate(`(async () => {
      const { commands } = await import('/src/commands/index.ts');
      const { USER_ACTOR: me } = await import('/src/domain/types/actor.ts');
      const { getWorkspace } = await import('/src/stores/workspace.ts');
      const p = commands.createProject(me, { name: 'Perf probe', description: 'probe' });
      if (!p.ok) return { error: p.error.message };
      const depts = Object.keys(getWorkspace().departments);
      for (let i = 0; i < 500; i++) {
        const r = commands.createTask(me, { projectId: p.value.id, title: 'Probe task ' + i, description: '',
          priority: 'medium', departmentId: depts[i % depts.length], assigneeId: null, deadline: null, dependencyIds: [] });
        if (!r.ok) return { i, error: r.error.message };
        if (i % 25 === 0) await new Promise((res) => setTimeout(res, 20));
      }
      return { tasks: Object.keys(getWorkspace().tasks).length };
    })()`);
    if (seeded.error) throw new Error(`seeding failed: ${JSON.stringify(seeded)}`);
    await sleep(4000); // let the autosave settle
    const result = {};
    for (const [name, path] of [
      ['office', '/office'],
      ['tasks', '/tasks'],
    ]) {
      await prepare(path);
      result[name] = { unrelatedCommand: await bench(MESSAGE), taskRetitle: await bench(RETITLE) };
      if (name === 'tasks')
        result[name].domElements = await page.evaluate(`document.querySelectorAll('*').length`);
    }
    return result;
  } finally {
    page.close();
    await chrome.stop();
  }
}

/* ───────────────────────── Main ───────────────────────── */

const report = {
  label: LABEL,
  date: new Date().toISOString(),
  machine: {
    cpu: cpus()[0]?.model,
    logicalCores: cpus().length,
    memoryGB: Math.round(totalmem() / 2 ** 30),
    platform: process.platform,
  },
  renderer: SOFTWARE ? 'software (SwiftShader)' : 'GPU',
  runs: RUNS,
  conditions: {
    desktop: '1440x900, DPR 1, no throttling',
    phone: '390x844, DPR 3, touch emulation (viewport emulation only, not a phone)',
    coldPhoneThrottled: 'phone viewport, 4x CPU throttling (DevTools), 150 ms / 1.6 Mbps network',
    phoneCpu4x: 'phone viewport, 4x CPU throttling during sampling only',
    samples: '5 s idle then 5 s walking (D/A alternating every 0.9 s)',
    lifecycle: '10 client-side office open/close cycles, after 3 forced garbage collections',
  },
};

if (!flag('skip-office')) {
  const preview = await startVite({ port: 4199, mode: 'preview', outDir: DIST });
  report.build = `production (vite preview of ${DIST})`;
  const runs = [];
  try {
    for (let i = 0; i < RUNS; i++) {
      process.stdout.write(`office run ${String(i + 1)}/${String(RUNS)}… `);
      runs.push(await officeRun(preview.origin));
      console.log('done');
    }
  } finally {
    preview.stop();
  }
  report.browser = runs[0].env.browser;
  report.gpu = runs[0].env.gpu;
  report.office = medianOf(
    runs.map((run) => {
      const rest = { ...run };
      delete rest.env;
      delete rest.errorSamples;
      return rest;
    }),
  );
  report.office.errorSamples = runs.flatMap((r) => r.errorSamples).slice(0, 3);
  report.officeRuns = runs;
}

if (!flag('skip-react')) {
  const dev = await startVite({ port: 5198, mode: 'dev' });
  const runs = [];
  try {
    for (let i = 0; i < RUNS; i++) {
      process.stdout.write(`react run ${String(i + 1)}/${String(RUNS)}… `);
      try {
        runs.push(await reactRun(dev.origin));
        console.log('done');
      } catch (error) {
        // Keep the office results: record the failure instead of losing the report.
        report.reactErrors = [...(report.reactErrors ?? []), String(error).slice(0, 300)];
        console.log(`failed: ${String(error).slice(0, 200)}`);
      }
    }
  } finally {
    dev.stop();
  }
  report.reactDevBuild = runs.length > 0 ? medianOf(runs) : null;
  report.reactRuns = runs;
}

const text = JSON.stringify(report, null, 2);
if (OUT) writeFileSync(OUT, text);
const shown = { ...report };
delete shown.officeRuns;
delete shown.reactRuns;
console.log(JSON.stringify(shown, null, 2));
process.exit(0);
