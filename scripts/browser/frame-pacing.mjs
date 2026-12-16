// Frame pacing probe (R3, OPEN_ISSUES #20). Measures, in the PRODUCTION build,
// how often the display refreshes (requestAnimationFrame intervals) and how often
// the office actually draws (WebGL draw calls grouped into frames), while idle,
// walking and dragging the camera, plus main-thread CPU.
//
//   node scripts/browser/frame-pacing.mjs [--headful] [--software] [--dist dist] [--seconds 5] [--out file.json]
//
// --headful opens a real Chrome window (it must stay visible and in front). With
// the GPU, headless and headful Chrome both follow the physical display's refresh
// rate (measured: 144 Hz on the R3 machine). --software uses SwiftShader, which
// produces frames at about 60 Hz: a software 60 Hz path, NOT a physical 60 Hz
// screen. To check a real 60 Hz display, run with --headful on one. Whether walking *looks* smooth is a judgement only a
// person at a real 60 Hz display can make; this probe reports intervals, not looks.
// Read-only: throwaway browser profile, no repository data changed.

import { writeFileSync } from 'node:fs';
import { connect, sleep } from './cdp.mjs';
import { startChrome, startVite } from './harness.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};
const HEADFUL = args.includes('--headful');
const SOFTWARE = args.includes('--software');
const DIST = opt('dist', 'dist');
const SECONDS = Number(opt('seconds', '5'));
const OUT = opt('out', null);
const CHROME_PORT = 9341;

const INSTRUMENT = `(() => {
  const s = (window.__pace = { vsync: [], drawn: [], lastDraw: -1, recording: false });
  const tick = (t) => { if (s.recording) s.vsync.push(t); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  for (const C of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    if (!C) continue;
    for (const name of ['drawArrays', 'drawElements']) {
      const f = C.prototype[name];
      C.prototype[name] = function (...a) {
        if (s.recording) {
          const t = performance.now();
          // Draw calls of one frame come within a millisecond or two of each other.
          if (t - s.lastDraw > 3) s.drawn.push(t);
          s.lastDraw = t;
        }
        return f.apply(this, a);
      };
    }
  }
})()`;

const stats = (times) => {
  const gaps = times.slice(1).map((t, i) => t - times[i]);
  if (gaps.length === 0) return null;
  const sorted = [...gaps].sort((x, y) => x - y);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  const median = at(0.5);
  const histogram = {};
  for (const gap of gaps) {
    const bucket = (Math.round(gap * 2) / 2).toFixed(1);
    histogram[bucket] = (histogram[bucket] ?? 0) + 1;
  }
  const top = Object.entries(histogram)
    .sort((x, y) => y[1] - x[1])
    .slice(0, 5)
    .map(([ms, n]) => `${ms}ms×${String(n)}`);
  return {
    perSecond: +(1000 / (gaps.reduce((x, y) => x + y, 0) / gaps.length)).toFixed(1),
    medianMs: +median.toFixed(2),
    p95Ms: +at(0.95).toFixed(2),
    maxMs: +sorted.at(-1).toFixed(2),
    // A frame that took more than 1.5× the usual gap: a visible hitch when moving.
    irregular: gaps.filter((gap) => gap > median * 1.5).length,
    frames: gaps.length,
    common: top.join(' '),
  };
};

const preview = await startVite({ port: 4198, mode: 'preview', outDir: DIST });
const chrome = await startChrome({
  port: CHROME_PORT,
  headless: !HEADFUL,
  gpu: !SOFTWARE,
  extraArgs: HEADFUL ? ['--window-size=1440,900', '--window-position=0,0'] : [],
});
const report = {
  mode: `${HEADFUL ? 'headful' : 'headless'}, ${SOFTWARE ? 'software renderer (SwiftShader)' : 'GPU'}`,
};
try {
  const targets = await (await fetch(`http://127.0.0.1:${String(CHROME_PORT)}/json/list`)).json();
  const page = await connect(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  const { send, evaluate, waitFor } = page;
  await send('Performance.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: INSTRUMENT });
  if (!HEADFUL) {
    await send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
  }
  await send('Page.navigate', { url: `${preview.origin}/` });
  await sleep(800);
  await evaluate(`localStorage.setItem('project-hq:office-intro-seen', 'true')`);
  await send('Page.navigate', { url: `${preview.origin}/office` });
  await waitFor(
    `document.querySelector('[aria-label="Camera"]') && document.querySelector('[aria-label="Virtual office"] canvas')`,
    60000,
  );
  await send('Page.bringToFront');
  await sleep(2500);
  report.userAgent = await evaluate('navigator.userAgent');
  report.screen = await evaluate(
    '({ width: screen.width, height: screen.height, devicePixelRatio, inner: [innerWidth, innerHeight] })',
  );
  await evaluate(`document.querySelector('[aria-label="Virtual office"]').focus()`);

  const metric = async () =>
    Object.fromEntries(
      (await send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]),
    );
  const key = (code, type) =>
    send('Input.dispatchKeyEvent', {
      type,
      code,
      key: code.slice(3).toLowerCase(),
      windowsVirtualKeyCode: code.charCodeAt(3),
    });
  const measure = async (name, during) => {
    await evaluate(`Object.assign(window.__pace, { vsync: [], drawn: [], recording: true })`);
    const before = await metric();
    const started = Date.now();
    await during();
    const wall = (Date.now() - started) / 1000;
    const after = await metric();
    const pace = await evaluate(
      `(() => { window.__pace.recording = false; return { vsync: window.__pace.vsync, drawn: window.__pace.drawn }; })()`,
    );
    report[name] = {
      display: stats(pace.vsync),
      office: stats(pace.drawn),
      cpuPercent: +(((after.TaskDuration - before.TaskDuration) / wall) * 100).toFixed(1),
    };
    console.log(`${name}: ${JSON.stringify(report[name])}`);
  };

  await measure('idle', () => sleep(SECONDS * 1000));
  await measure('walking', async () => {
    // Back and forth along the corridor, keys held as a person would.
    const end = Date.now() + SECONDS * 1000;
    let forward = true;
    while (Date.now() < end) {
      const code = forward ? 'KeyD' : 'KeyA';
      await key(code, 'keyDown');
      await sleep(1200);
      await key(code, 'keyUp');
      forward = !forward;
    }
  });
  await measure('dragging', async () => {
    const rect = await evaluate(
      `(() => { const r = document.querySelector('[aria-label="Virtual office"] canvas').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
    );
    const mouse = (type, x, y, held) =>
      send('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        button: 'left',
        buttons: held ? 1 : 0,
        clickCount: 1,
      });
    await mouse('mousePressed', rect.x, rect.y, true);
    const end = Date.now() + SECONDS * 1000;
    let t = 0;
    while (Date.now() < end) {
      t += 1;
      await mouse(
        'mouseMoved',
        rect.x + Math.sin(t / 15) * 200,
        rect.y + Math.cos(t / 20) * 80,
        true,
      );
      await sleep(8);
    }
    await mouse('mouseReleased', rect.x, rect.y, false);
  });
  page.close();
} finally {
  await chrome.stop();
  preview.stop();
}
if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 2));
