// Shared process harness for the browser scripts (R1): starts the Vite server, a
// headless Chrome with a throwaway profile, and (optionally) the provider
// service with empty, throwaway credential and connection files.
//
// Development tooling only. Nothing here touches the user's own Chrome profile,
// ~/.project-hq, or the repository's .env: the provider service is started with
// GEMINI_API_KEY removed from its environment, so no real key can be used.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Windows: Vite and Vitest misbehave when the drive letter's case differs from the
// real one (e.g. `e:` for `E:`), so always use the upper-case form.
const rootPath = fileURLToPath(new URL('../../', import.meta.url)).replace(
  /^([a-z]):/,
  (_, drive) => `${drive.toUpperCase()}:`,
);
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

export function chromePath() {
  const found = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
  if (!found) throw new Error('Chrome not found. Set CHROME_PATH.');
  return found;
}

async function waitForUrl(url, timeout = 60_000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      const response = await fetch(url);
      if (response.status < 500) return;
    } catch {
      // not up yet
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function stop(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    child.kill('SIGTERM');
  }
}

const tracked = new Set();
const cleanUp = () => {
  for (const child of tracked) stop(child);
};
process.on('exit', cleanUp);
process.on('SIGINT', () => {
  cleanUp();
  process.exit(130);
});

function track(child, label, log) {
  tracked.add(child);
  child.on('exit', () => tracked.delete(child));
  if (log) {
    child.stdout?.on('data', (data) => log(`[${label}] ${String(data).trimEnd()}`));
    child.stderr?.on('data', (data) => log(`[${label}] ${String(data).trimEnd()}`));
  } else {
    // R5: always drain the child's output. An unread pipe fills up (the dev server
    // prints a stack for every proxied request while no provider service runs), and
    // the child then blocks on its next write: the server stopped answering late in
    // long suite runs, and page loads hung with no error.
    child.stdout?.resume();
    child.stderr?.resume();
  }
  return child;
}

/**
 * Vite: `mode` 'dev' (scripts import /src modules) or 'preview' (the production
 * build in `outDir`, which must exist).
 */
export async function startVite({ port, mode = 'dev', outDir, log } = {}) {
  const args = [join(rootPath, 'node_modules/vite/bin/vite.js')];
  if (mode === 'preview') args.push('preview', '--outDir', outDir);
  args.push('--port', String(port), '--strictPort');
  const child = track(spawn(process.execPath, args, { cwd: rootPath }), 'vite', log);
  const origin = `http://localhost:${String(port)}`;
  await waitForUrl(origin);
  return { origin, stop: () => stop(child) };
}

/**
 * Headless Chrome with a fresh profile, removed on stop. R3: `headless: false`
 * opens a real window (frame pacing on a physical display); `extraArgs` are appended.
 */
export async function startChrome({ port, gpu = true, log, headless = true, extraArgs = [] } = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'project-hq-chrome-'));
  const args = [
    ...(headless ? ['--headless=new'] : []),
    `--remote-debugging-port=${String(port)}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    // Multi-tab scripts keep working tabs in the background; do not slow their timers.
    '--disable-backgrounding-occluded-windows',
    '--disable-features=IntensiveWakeUpThrottling',
    ...(gpu
      ? ['--enable-gpu']
      : ['--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']),
    ...extraArgs,
    'about:blank',
  ];
  const child = track(spawn(chromePath(), args), 'chrome', log);
  await waitForUrl(`http://127.0.0.1:${String(port)}/json/version`);
  return {
    port,
    stop: async () => {
      stop(child);
      await sleep(800);
      try {
        rmSync(profile, { recursive: true, force: true });
      } catch {
        // Chrome may still hold a file for a moment; the OS temp folder is cleaned later.
      }
    },
  };
}

/**
 * The provider service on 127.0.0.1:8787 (where Vite proxies), with empty
 * throwaway credential and connection files and no GEMINI_API_KEY.
 */
export async function startProviderService({ origins, geminiBase, log } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'project-hq-provider-'));
  const env = { ...process.env };
  delete env.GEMINI_API_KEY;
  delete env.GEMINI_MODEL;
  Object.assign(env, {
    PROJECT_HQ_PROVIDER_PORT: '8787',
    PROJECT_HQ_CREDENTIALS_FILE: join(dir, 'credentials.json'),
    PROJECT_HQ_CONNECTIONS_FILE: join(dir, 'connections.json'),
    PROJECT_HQ_ALLOWED_ORIGINS: origins.join(','),
    ...(geminiBase ? { PROJECT_HQ_GEMINI_BASE: geminiBase } : {}),
  });
  const child = track(
    spawn(process.execPath, [join(rootPath, 'server/main.ts')], { cwd: rootPath, env }),
    'provider',
    log,
  );
  await waitForUrl('http://127.0.0.1:8787/');
  return {
    stop: async () => {
      stop(child);
      await sleep(300);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Runs a node script to completion; resolves with its exit code and output. */
/**
 * Runs a script to its end. R5: with `timeoutMs`, a script that has not exited by
 * then is killed and reported as failed (exit 124, with a FAIL line), so one
 * stalled browser call cannot hang a whole suite run.
 */
export function runNode(script, args, { onLine, timeoutMs } = {}) {
  return new Promise((resolve) => {
    const child = track(spawn(process.execPath, [script, ...args], { cwd: rootPath }), 'script');
    let output = '';
    let timedOut = false;
    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill();
        }, timeoutMs)
      : null;
    const take = (data) => {
      const text = String(data);
      output += text;
      onLine?.(text);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('exit', (code) => {
      if (timer) clearTimeout(timer);
      if (timedOut) {
        const minutes = String(Math.round(timeoutMs / 60000));
        output += `
FAIL  timed out: no exit after ${minutes} minutes (killed by the runner)
`;
        resolve({ code: 124, output });
      } else {
        resolve({ code: code ?? 1, output });
      }
    });
  });
}
