// Browser regression runner (R1). Runs the phase scripts one by one, each in a
// fresh headless Chrome profile against one Vite dev server, starting the
// provider service (empty throwaway credentials, no real key) for the scripts
// that need it. Prints one summary line per script and exits non-zero if any
// script failed.
//
// Usage: node scripts/browser/run.mjs [script ...] [--out <dir>] [--keep-going]
//   script: e.g. phase-2-6 (default: all of SCRIPTS below, plus pages)
//   --out:  results folder (default: <os tmp>/project-hq-browser/<timestamp>)
//
// Requires Node 22+ and a local Chrome (CHROME_PATH to override). Ports used:
// 5199 (Vite), 9333 (Chrome DevTools), 8787 (provider service), 8899 (each
// script's scripted model). Close anything else on those ports first.

import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runNode, startChrome, startProviderService, startVite } from './harness.mjs';

/** In order. `provider`: needs the provider service; `gemini`: its Gemini base is the script's fake. */
const SCRIPTS = [
  { name: 'phase-1-7' },
  { name: 'phase-1-8' },
  { name: 'phase-2-0' },
  { name: 'phase-2-1', provider: true, gemini: true },
  { name: 'phase-2-2', provider: true },
  { name: 'phase-2-3', provider: true },
  { name: 'phase-2-4', provider: true },
  { name: 'phase-2-6', provider: true },
  { name: 'phase-2-7', provider: true },
  { name: 'workforce-leader', provider: true },
  { name: 'page-departure', provider: true },
  { name: 'office-lifecycle' },
  { name: 'camera' },
  { name: 'hud' },
  { name: 'profile' },
  { name: 'new-work' },
  { name: 'office-activity', provider: true },
  { name: 'offscreen' },
  { name: 'failure-inspection', provider: true },
  { name: 'report-view', provider: true },
  { name: 'ui-closeout', provider: true },
  { name: 'sheets', provider: true },
  { name: 'pages' },
];

const SCRIPT_TIMEOUT_MS = 10 * 60 * 1000;

const argv = process.argv.slice(2);
const outIndex = argv.indexOf('--out');
const out =
  outIndex >= 0
    ? argv[outIndex + 1]
    : join(tmpdir(), 'project-hq-browser', new Date().toISOString().replace(/[:.]/g, '-'));
const wanted = argv.filter((arg, index) => !arg.startsWith('--') && index !== outIndex + 1);
const selected = wanted.length === 0 ? SCRIPTS : SCRIPTS.filter((s) => wanted.includes(s.name));
const unknown = wanted.filter((name) => !SCRIPTS.some((s) => s.name === name));
if (unknown.length > 0) {
  const known = SCRIPTS.map((s) => s.name).join(', ');
  console.error(`Unknown script: ${unknown.join(', ')}. Known: ${known}`);
  process.exit(2);
}
mkdirSync(out, { recursive: true });

// R5 diagnostics: the dev server's own output is kept with the results.
const viteLog = [];
const vite = await startVite({
  port: 5199,
  log: (line) => {
    viteLog.push(`${new Date().toISOString().slice(11, 19)} ${line}`);
  },
});
console.log(`Vite dev server ${vite.origin}; results in ${out}`);
const origins = [vite.origin, 'http://127.0.0.1:5199'];
const summary = [];

for (const script of selected) {
  const dir = join(out, script.name);
  mkdirSync(dir, { recursive: true });
  const provider = script.provider
    ? await startProviderService({
        origins,
        geminiBase: script.gemini ? 'http://127.0.0.1:8899' : undefined,
      })
    : null;
  const chrome = await startChrome({ port: 9333 });
  const started = Date.now();
  const { code, output } = await runNode(
    `scripts/browser/${script.name}.mjs`,
    [vite.origin, '9333', dir],
    // R5: the slowest script takes under 4 minutes; a stalled one is stopped at 10.
    { timeoutMs: SCRIPT_TIMEOUT_MS },
  );
  const seconds = Math.round((Date.now() - started) / 1000);
  await chrome.stop();
  await provider?.stop();
  writeFileSync(join(dir, 'output.txt'), output);
  const passed = (output.match(/^PASS /gm) ?? []).length;
  const lines = output.split('\n');
  const failed = lines.filter((line) => line.startsWith('FAIL '));
  // R6.1: checks that did not run (SKIP) and exceptions inside a section (ERROR).
  const skipped = lines.filter((line) => line.startsWith('SKIP '));
  const errored = lines.filter((line) => line.startsWith('ERROR '));
  const line = `${code === 0 ? 'PASS' : 'FAIL'}  ${script.name}  ${String(passed)} passed, ${String(failed.length)} failed, ${String(skipped.length)} skipped, ${String(errored.length)} errors, exit ${String(code)}, ${String(seconds)}s`;
  console.log(line);
  for (const problem of [...failed, ...skipped, ...errored]) console.log(`        ${problem}`);
  if (code !== 0 && failed.length + skipped.length + errored.length === 0) {
    console.log(`        (no FAIL, SKIP or ERROR line; last output:)`);
    for (const tail of output.trim().split('\n').slice(-8)) console.log(`        ${tail}`);
  }
  summary.push({ name: script.name, code, passed, failed, skipped, errored, seconds });
}

vite.stop();
writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2));
writeFileSync(join(out, 'vite.log'), viteLog.join(String.fromCharCode(10)));
const bad = summary.filter((s) => s.code !== 0);
console.log(
  `\n${String(summary.length - bad.length)} of ${String(summary.length)} scripts passed.`,
);
process.exit(bad.length === 0 ? 0 : 1);
