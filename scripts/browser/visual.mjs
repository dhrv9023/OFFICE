// Office screenshot capture and comparison (R1). Read-only.
//
//   node scripts/browser/visual.mjs capture <dist> <outDir>
//   node scripts/browser/visual.mjs compare <dirA> <dirB>
//
// capture: serves the production build in <dist>, opens a fresh headless Chrome
// with reduced motion emulated (stops the scene's tweens), and saves fixed views.
// The founder's idle animation and the camera still move, so two captures of the
// same build are not pixel-identical: compare a build with itself first to see
// the noise floor.
// compare: per image, the number of differing pixels and their bounding box,
// computed in the browser (no image library needed).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect, sleep } from './cdp.mjs';
import { startChrome, startVite } from './harness.mjs';

const [mode, a, b] = process.argv.slice(2);
const PORT = 9341;

const VIEWS = [
  { name: 'desktop-dark', width: 1440, height: 900, theme: 'dark' },
  { name: 'desktop-light', width: 1440, height: 900, theme: 'light' },
  { name: 'desktop-selected', width: 1440, height: 900, theme: 'dark', select: 'Alex Morgan' },
  { name: 'laptop-1280x720', width: 1280, height: 720, theme: 'dark' },
  { name: 'phone-390x844', width: 390, height: 844, theme: 'dark', mobile: true },
  { name: 'phone-landscape', width: 844, height: 390, theme: 'dark', mobile: true },
];

async function page(port) {
  const targets = await (await fetch(`http://127.0.0.1:${String(port)}/json/list`)).json();
  return connect(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
}

if (mode === 'capture') {
  mkdirSync(b, { recursive: true });
  const preview = await startVite({ port: 4198, mode: 'preview', outDir: a });
  const chrome = await startChrome({ port: PORT });
  const p = await page(PORT);
  try {
    await p.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await p.send('Page.navigate', { url: `${preview.origin}/` });
    await p.waitFor(`document.querySelector('main')`, 60000);
    for (const view of VIEWS) {
      const errorsBefore = p.errors.length;
      await p.send('Emulation.setDeviceMetricsOverride', {
        width: view.width,
        height: view.height,
        deviceScaleFactor: 1,
        mobile: Boolean(view.mobile),
      });
      await p.send('Emulation.setTouchEmulationEnabled', { enabled: Boolean(view.mobile) });
      await p.evaluate(`(() => {
        localStorage.setItem('project-hq:theme', '${view.theme}');
        localStorage.setItem('project-hq:sidebar-collapsed', 'false');
        localStorage.setItem('project-hq:office-intro-seen', 'true');
      })()`);
      await p.send('Page.navigate', { url: `${preview.origin}/office` });
      await p.waitFor(`document.querySelector('[aria-label="Camera"]')`, 60000);
      await sleep(2500);
      if (view.select) {
        await p.evaluate(
          `[...document.querySelectorAll('aside[aria-label="Office inspector"] button')].find((b) => b.textContent.includes(${JSON.stringify(view.select)})).click()`,
        );
        await sleep(1500);
      }
      const { data } = await p.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(b, `${view.name}.png`), Buffer.from(data, 'base64'));
      const newErrors = p.errors.slice(errorsBefore);
      console.log(
        `captured ${view.name}${newErrors.length ? `  console errors: ${newErrors.join(' | ').slice(0, 200)}` : ''}`,
      );
    }
  } finally {
    p.close();
    await chrome.stop();
    preview.stop();
  }
} else if (mode === 'compare') {
  const chrome = await startChrome({ port: PORT });
  const p = await page(PORT);
  const rows = [];
  try {
    for (const file of readdirSync(a).filter((f) => f.endsWith('.png'))) {
      const one = readFileSync(join(a, file)).toString('base64');
      const two = readFileSync(join(b, file)).toString('base64');
      const r = await p.evaluate(`(async () => {
        const load = (d) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.src = 'data:image/png;base64,' + d; });
        const [x, y] = await Promise.all([load(${JSON.stringify(one)}), load(${JSON.stringify(two)})]);
        if (x.width !== y.width || x.height !== y.height) return { sizeMismatch: true };
        const px = (img) => { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
          const g = c.getContext('2d'); g.drawImage(img, 0, 0); return g.getImageData(0, 0, c.width, c.height).data; };
        const p1 = px(x), p2 = px(y); let n = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
        for (let i = 0; i < p1.length; i += 4) {
          if (p1[i] !== p2[i] || p1[i + 1] !== p2[i + 1] || p1[i + 2] !== p2[i + 2]) {
            n++; const k = i / 4, cx = k % x.width, cy = Math.floor(k / x.width);
            x0 = Math.min(x0, cx); y0 = Math.min(y0, cy); x1 = Math.max(x1, cx); y1 = Math.max(y1, cy);
          }
        }
        return { differingPixels: n, sharePct: +((n / (x.width * x.height)) * 100).toFixed(3),
          box: n ? [x0, y0, x1 - x0 + 1, y1 - y0 + 1].join(',') : null };
      })()`);
      rows.push({ file, ...r });
      console.log(file, JSON.stringify(r));
    }
  } finally {
    p.close();
    await chrome.stop();
  }
  writeFileSync(join(b, 'compare.json'), JSON.stringify(rows, null, 2));
} else {
  console.error('Usage: visual.mjs capture <dist> <outDir> | compare <dirA> <dirB>');
  process.exit(2);
}
process.exit(0);
