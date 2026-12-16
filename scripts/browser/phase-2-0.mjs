// Phase 2.0 browser verification against the Vite dev server and real IndexedDB.
// Usage: node scripts/browser/phase-2-0.mjs <origin> <cdpPort> <outDir>
// Use a fresh Chrome profile: the scenario seeds its own company.
//
// No AI model is involved and the provider service is not running. Updated in R1
// for the current APIs; the Phase 2.0 proposal-pipeline sections were retired
// (see the note at sections 5–6 for why, and where those guarantees are covered).

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, checks, connect, sleep } from './cdp.mjs';

const [origin, cdpPort, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const { check, results } = checks();
const overflowed = [];

const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const page = await connect(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
const a = app(page, origin, outDir);
const shoot = async (name) => {
  const result = await a.shoot(name);
  if (result.overflow) overflowed.push(name);
  console.log(`  shot ${name}${result.overflow ? '  !! horizontal overflow' : ''}`);
};

/** Runs code with the app's own modules. */
const inApp = (body) =>
  page.evaluate(`(async () => {
    const { commands, gatewayFor, readerFor, workspaceLifecycle } = await import('/src/commands/index.ts');
    const { USER_ACTOR: me } = await import('/src/domain/types/actor.ts');
    const { getWorkspace } = await import('/src/stores/workspace.ts');
    const ok = (r) => { if (!r.ok) throw new Error(r.error.message); return r.value; };
    ${body}
  })()`);

const idb = (store) =>
  page.evaluate(`new Promise((resolve) => {
    const open = indexedDB.open('project-hq');
    open.onsuccess = () => {
      const req = open.result.transaction('${store}').objectStore('${store}').getAll();
      req.onsuccess = () => { resolve(req.result); open.result.close(); };
    };
  })`);

await page.send('Page.navigate', { url: `${origin}/` });
await sleep(1500);
await a.viewport(1440);
await a.go('/');

// ── 1. A company, saved, then rewritten as a real schema-v4 record ──────────
await inApp(`
  const site = ok(commands.createProject(me, { name: 'Website relaunch', priority: 'high' }));
  ok(commands.updateProject(me, { projectId: site.id, patch: { status: 'active' } }));
  const t = (departmentId, title, assigneeId) => ok(commands.createTask(me, { projectId: site.id, departmentId, title, assigneeId }));
  t('dept_design', 'Design homepage', 'emp_sarah_chen');
  t('dept_frontend', 'Build homepage', 'emp_ryan_miller');
  t('dept_frontend', 'Legacy footer', 'emp_ryan_miller');
`);
await sleep(1200);
await page.evaluate(`new Promise((resolve, reject) => {
  const READS = ['employee.read', 'task.read', 'project.read', 'meeting.read', 'message.read', 'message.send'];
  const open = indexedDB.open('project-hq');
  open.onsuccess = () => {
    const db = open.result;
    const tx = db.transaction('workspace', 'readwrite');
    const store = tx.objectStore('workspace');
    const get = store.get('current');
    get.onsuccess = () => {
      const record = get.result;
      record.schemaVersion = 4;
      delete record.workspace.agentConfigs;
      delete record.workspace.messages;
      for (const profile of record.workspace.accessProfiles) {
        profile.grants = profile.grants.filter((g) => !READS.includes(g.permission));
      }
      store.put(record);
    };
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => reject(tx.error);
  };
})`);
await a.go('/');
const upgraded = await a.workspace(
  `({ reads: Object.values(w.accessProfiles).every(p => p.grants.some(g => g.permission === 'task.read')), statuses: Object.values(w.accessProfiles).map(p => p.status), configs: Object.values(w.agentConfigs).map(c => c.provider), messages: w.messages.length })`,
);
check(
  'a saved v4 workspace upgrades to v5: read grants added, every profile still disabled',
  upgraded.reads && upgraded.statuses.every((status) => status === 'disabled'),
);
check(
  'the upgrade gives every employee an unconfigured agent configuration and no messages',
  upgraded.configs.length === 5 &&
    upgraded.configs.every((provider) => provider === null) &&
    upgraded.messages === 0,
);
check(
  'the upgrade keeps the v4 record as a backup',
  (await idb('backups')).some(
    (backup) => backup.reason === 'pre-migration' && backup.payload.schemaVersion === 4,
  ),
);

// ── 2. Access dialog: message grants are visible; reads never "ask me first" ──
await a.go('/employees');
await a.click(a.button('AI access for Ryan Miller'));
await sleep(400);
const ryanDialog = a.dialog('Access for Ryan Miller');
const dialogText = await page.evaluate(`${ryanDialog}.textContent`);
check(
  'the access dialog shows the Messages permissions the profile holds',
  dialogText.includes('Read their messages') && dialogText.includes('Send messages to the founder'),
);
check(
  'read permissions say they never need approval instead of offering "ask me first"',
  dialogText.includes('Reading never needs approval'),
);
await a.click(
  `[...${ryanDialog}.querySelectorAll('label')].find(l => l.textContent.startsWith('Active')).querySelector('input')`,
);
await a.click(
  `[...${ryanDialog}.querySelectorAll('label')].find(l => l.textContent.startsWith('Read their messages')).querySelector('input')`,
);
await shoot('access-dialog-messages-1440');
await a.click(a.button('Save access', ryanDialog));
await sleep(600);
await a.go('/employees');
const ryanGrants = await a.workspace(
  `({ status: w.accessProfiles.emp_ryan_miller.status, grants: w.accessProfiles.emp_ryan_miller.grants.map(g => g.permission) })`,
);
check(
  'after a reload, Ryan is active, message reading is revoked, and sending is kept',
  ryanGrants.status === 'active' &&
    !ryanGrants.grants.includes('message.read') &&
    ryanGrants.grants.includes('message.send'),
);

// ── 3. Scoped reads with the real store ──────────────────────────────────────
const reads = await inApp(`
  const ryan = readerFor('emp_ryan_miller');
  const w = getWorkspace();
  const sarahsTask = Object.values(w.tasks).find(t => t.title === 'Design homepage').id;
  const mine = ryan.myTasks();
  const others = ryan.task(sarahsTask);
  const messages = ryan.messages();
  const disabled = readerFor('emp_sarah_chen').myTasks();
  const stranger = readerFor('emp_nobody').profile();
  return {
    mine: mine.ok ? mine.value.map(t => t.title).sort() : null,
    frozen: mine.ok && Object.isFrozen(mine.value) && Object.isFrozen(mine.value[0]),
    keys: mine.ok ? Object.keys(mine.value[0]).sort() : [],
    readerKeys: Object.keys(ryan).sort(),
    others: others.ok ? 'ok' : others.error.code,
    messages: messages.ok ? 'ok' : messages.error.code,
    disabled: disabled.ok ? 'ok' : disabled.error.code,
    stranger: stranger.ok ? 'ok' : stranger.error.code,
  };
`);
check(
  'an active employee reads their own tasks as frozen views with no persistence metadata',
  JSON.stringify(reads.mine) === JSON.stringify(['Build homepage', 'Legacy footer']) &&
    reads.frozen &&
    !reads.keys.includes('createdAt') &&
    !reads.keys.includes('updatedAt'),
);
check(
  "another department's task is refused (department read scope)",
  reads.others === 'permission_denied',
);
check('a revoked read permission is refused at once', reads.messages === 'permission_denied');
check(
  'a disabled employee and an unknown identity read nothing',
  reads.disabled === 'permission_denied' && reads.stranger === 'invalid_actor',
);
check(
  'the reader exposes only read functions (no store, no state getter)',
  reads.readerKeys.every(
    (key) =>
      [
        'employeeId',
        'profile',
        'employee',
        'myTasks',
        'task',
        'dependencies',
        'project',
        'projects',
        'projectTasks',
        'projectActivity',
        'employees',
        'meetings',
        'messages',
      ].includes(key) && !/state|store|set/i.test(key),
  ),
);

// ── 4. The shipped runtime: honest about having no provider ─────────────────
// R1: the browser credential vault was removed in Phase 2.1 (keys live in the
// provider service). What stays true: no fake run, no execution without a
// provider, and a credential-like value never enters the workspace.
const shipped = await inApp(`
  const { agentRuntime } = await import('/src/app/agentRuntime.ts');
  const before = getWorkspace().executions.length;
  const unconfigured = await agentRuntime.start('emp_ryan_miller', 'Work on the homepage.');
  ok(commands.updateAgentConfig(me, { employeeId: 'emp_ryan_miller', patch: { provider: 'anthropic', model: 'any-model' } }));
  const noProvider = await agentRuntime.start('emp_ryan_miller', 'Work on the homepage.');
  const keyField = commands.updateAgentConfig(me, { employeeId: 'emp_ryan_miller', patch: { apiKey: 'sk-test-BROWSER-SECRET-123' } });
  const exported = ok(await workspaceLifecycle.exportWorkspace());
  ok(commands.updateAgentConfig(me, { employeeId: 'emp_ryan_miller', patch: { provider: null, model: '' } }));
  const outcome = (r) => r.ok ? r.run.status + ':' + r.run.error?.code : 'refused:' + r.error.code;
  return {
    unconfigured: outcome(unconfigured),
    noProvider: outcome(noProvider),
    executionsAdded: getWorkspace().executions.length - before,
    keyField: keyField.ok ? 'stored' : keyField.error.code,
    exportHasKey: exported.contents.includes('BROWSER-SECRET'),
  };
`);
check(
  'with no provider configured, a run fails as "not configured" and nothing is executed',
  shipped.unconfigured === 'failed:not_configured',
);
check(
  'naming a provider the app does not have fails as "provider unavailable" (no fake reply)',
  shipped.noProvider === 'failed:provider_unavailable' && shipped.executionsAdded === 0,
);
check('a credential-like configuration field is refused', shipped.keyField === 'validation');
check('a refused credential never appears in the workspace export', !shipped.exportHasKey);
await sleep(1200);
const stored = JSON.stringify([await idb('workspace'), await idb('backups'), await idb('runs')]);
check(
  'the refused credential is in neither the saved workspace, the runs nor any backup in IndexedDB',
  !stored.includes('BROWSER-SECRET'),
);

// ── 5–6. Retired in R1: the Phase 2.0 proposal pipeline ────────────────────
// These sections drove a test double speaking the Phase 2.0 provider protocol
// (proposals, `run.state`, `run.actions`) and expected out-of-scope proposals to be
// submitted and then DENIED by the gateway. Since Phase 2.1 models speak in tool
// calls, and since Phase 2.4 a change must be part of an approved plan step, so
// such a proposal is now REFUSED before it reaches the pipeline. The asserted
// behaviour no longer exists. Current coverage of the same guarantees:
//  - gateway denials, scope and attribution: phase-1-8 (actors via gatewayFor);
//  - refusal before the pipeline: phase-2-1 section 10;
//  - waiting for approval, resume after reload, expiry (timed_out): phase-2-1;
//  - one run per employee (run_conflict), cancel: phase-2-2, phase-2-4, phase-2-6;
//  - executions and runs surviving a reload: phase-1-8, phase-2-1, phase-2-3;
//  - unit level: src/runtime/runtime.test.ts, src/commands/execution.test.ts.

// ── 7. Talk stays honest: no composer, no generated replies ─────────────────
await a.go('/office');
await sleep(1500);
await a.openProfile('Ryan Miller', 'Talk'); // R5: Talk is a profile tab
const talk = await page.evaluate(`({
  note: document.body.textContent.includes('not connected to an AI agent yet') && document.body.textContent.includes('Nothing here is simulated'),
  disabled: [...document.querySelectorAll('textarea')].every(t => t.disabled),
})`);
check(
  'the Talk panel says plainly that no AI is connected, and cannot send',
  talk.note && talk.disabled,
);
await shoot('talk-1440');

// ── 8. Housekeeping ─────────────────────────────────────────────────────────
const saveState = await page.evaluate(
  `(async () => { const { getAppStatus } = await import('/src/stores/appStatus.ts'); return getAppStatus().save.state; })()`,
);
check('no failed save at the end', saveState !== 'error');
check('no console errors', page.errors.length === 0);
check('no horizontal overflow on any screen', overflowed.length === 0);
[...new Set(page.errors)].slice(0, 10).forEach((error) => console.log(`  ${error.slice(0, 300)}`));
writeFileSync(
  join(outDir, 'checks.txt'),
  `${results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.label}`).join('\n')}\n`,
);
page.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
