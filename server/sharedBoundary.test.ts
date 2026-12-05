import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * Phase 2.9 preparation: the architecture boundary a future server depends on.
 *
 * The API and the cloud worker will import the SHARED layers (domain rules, the
 * command layer's factory, the agent runtime, provider adapters, the snapshot
 * format). They must never pull in the browser's composition root, its stores,
 * IndexedDB, Phaser or UI. This test walks the real runtime import graph (type-only
 * imports are erased at build time and skipped) from the modules a server will
 * import, and fails on any browser-only dependency. It needs no server code and
 * changes no boundary: it pins the one that exists.
 *
 * `src/commands/index.ts` is the BROWSER composition root (zustand stores,
 * IndexedDB, tab channel). A server must import `createCommands.ts` instead; the
 * last test proves the detector sees the difference.
 */

const ROOT = join(import.meta.dirname, '..');

/** What the API and worker will import (docs/PHASE_2_9_PLAN.md, shared-layer proposal). */
const SERVER_SHARED_ENTRIES = [
  'src/commands/createCommands.ts',
  'src/runtime/runtime.ts',
  'src/providers/gemini.ts',
  'src/providers/openaiCompatible.ts',
  'src/domain/rules/authorization.ts',
  'src/domain/rules/tenancy.ts',
  'src/domain/rules/jobs.ts',
  'src/domain/snapshot/format.ts',
  'src/domain/snapshot/restore.ts',
];

/** Layers a server must never load. */
const BROWSER_ONLY_DIRS = [
  'src/stores/',
  'src/services/',
  'src/game/',
  'src/features/',
  'src/components/',
  'src/app/',
  'src/hooks/',
  'src/bridge/',
];
const BROWSER_ONLY_PACKAGES = ['react', 'react-dom', 'react-router', 'zustand', 'idb', 'phaser'];
const BROWSER_GLOBALS =
  /\b(?:window|document|navigator)\s*\.|\b(?:indexedDB|localStorage|sessionStorage)\b|\bnew\s+BroadcastChannel\b/;
/** Files whose matches are not browser globals (with the reason). */
const GLOBAL_FALSE_POSITIVES: Readonly<Record<string, string>> = {
  'src/domain/rules/meetings.ts': 'a local variable named `window` (a meeting time window)',
};

const norm = (path: string) => path.split('\\').join('/');

function resolve(from: string, spec: string): { file?: string; pkg?: string } {
  const base = spec.startsWith('@/')
    ? join(ROOT, 'src', spec.slice(2))
    : spec.startsWith('.')
      ? join(dirname(from), spec)
      : null;
  if (base === null) {
    const parts = spec.split('/');
    return { pkg: spec.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? spec) };
  }
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
    if (/\.tsx?$/.test(candidate) && existsSync(candidate)) return { file: candidate };
  }
  throw new Error(`Unresolved import "${spec}" in ${norm(relative(ROOT, from))}`);
}

function closure(entries: readonly string[]) {
  const files = new Set<string>();
  const packages = new Set<string>();
  const globals: string[] = [];
  const stack = entries.map((entry) => join(ROOT, entry));
  while (stack.length > 0) {
    const file = stack.pop();
    if (file === undefined || files.has(file)) continue;
    files.add(file);
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(
      /(?:import|export)\s+(type\s+)?[^'";]*?from\s+['"]([^'"]+)['"]/g,
    )) {
      // An optional regex group is undefined at runtime even where the type says string.
      const [, typeOnly, spec] = Array.from(match) as (string | undefined)[];
      if (typeOnly !== undefined || spec === undefined) continue; // type-only: erased
      const resolved = resolve(file, spec);
      if (resolved.file) stack.push(resolved.file);
      if (resolved.pkg && !resolved.pkg.startsWith('node:')) packages.add(resolved.pkg);
    }
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const name = norm(relative(ROOT, file));
    if (BROWSER_GLOBALS.test(code) && !(name in GLOBAL_FALSE_POSITIVES)) globals.push(name);
  }
  return { files: [...files].map((file) => norm(relative(ROOT, file))), packages, globals };
}

describe('server-shared layers stay browser-free (Phase 2.9 preparation)', () => {
  const shared = closure(SERVER_SHARED_ENTRIES);

  it('loads no browser-only layer (stores, services, game, UI, bridge)', () => {
    const offending = shared.files.filter((file) =>
      BROWSER_ONLY_DIRS.some((dir) => file.startsWith(dir)),
    );
    expect(offending).toEqual([]);
  });

  it('loads no browser-only package (and, today, no npm package at all)', () => {
    expect([...shared.packages].filter((pkg) => BROWSER_ONLY_PACKAGES.includes(pkg))).toEqual([]);
    expect([...shared.packages]).toEqual([]);
  });

  it('touches no browser global (window/document/navigator, storage, BroadcastChannel)', () => {
    expect(shared.globals).toEqual([]);
  });

  it('never loads the browser composition root', () => {
    expect(shared.files).not.toContain('src/commands/index.ts');
  });

  it('the detector does see the browser root’s stores and IndexedDB (sanity check)', () => {
    const browserRoot = closure(['src/commands/index.ts']);
    expect(browserRoot.files.some((file) => file.startsWith('src/stores/'))).toBe(true);
    expect(browserRoot.packages.has('zustand')).toBe(true);
    expect(browserRoot.packages.has('idb')).toBe(true);
  });
});
