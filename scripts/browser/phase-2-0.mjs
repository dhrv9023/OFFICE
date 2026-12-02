// Phase 2.0 browser verification against the Vite dev server and real IndexedDB.
// Usage: node scripts/browser/phase-2-0.mjs <origin> <cdpPort> <outDir>
// Use a fresh Chrome profile: the scenario seeds its own company.
//
// No AI model is involved. The application registers no provider; where a run has
// to reach the pipeline, this script builds a runtime in the page with a SCRIPTED
// TEST DOUBLE provider (defined below, in this script only) and the app's real
// identity-bound gateways, readers and store.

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

/** A runtime wired to the app's real gateways and store, with a scripted test double. */
const TEST_RUNTIME = `
  const { createAgentRuntime } = await import('/src/runtime/runtime.ts');
  const { createProviderRegistry, ProviderError } = await import('/src/runtime/provider.ts');
  const { getAppStatus } = await import('/src/stores/appStatus.ts');
  const steps = [];
  const testDouble = {
    id: 'browser-test-double', label: 'Browser test double', requiresCredential: false,
    complete: (request, context) => {
      const step = steps.shift();
      if (step === 'hang') return new Promise((_, reject) => context.signal.addEventListener('abort', () => reject(new ProviderError('cancelled', 'aborted'))));
      return Promise.resolve({ text: '', proposals: step ?? [], usage: { inputTokens: 10, outputTokens: 5 }, stopReason: step ? 'proposals' : 'end' });
    },
  };
  let n = 0;
  const makeRuntime = (maxRunDurationMs) => createAgentRuntime({
    gatewayFor, readerFor,
    configFor: (id) => getWorkspace().agentConfigs[id],
    providers: createProviderRegistry([testDouble]),
    credentials: { get: () => null },
    clock: { now: () => new Date().toISOString() },
    newRunId: () => 'browser_run_' + String(++n) + '_' + Date.now().toString(36),
    canPersist: () => { const { phase, save } = getAppStatus(); return phase.status === 'ready' && save.state !== 'error'; },
    ...(maxRunDurationMs ? { maxRunDurationMs } : {}),
  });
`;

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
        'meetings',
        'messages',
      ].includes(key) && !/state|store|set/i.test(key),
  ),
);

// ── 4. The shipped runtime: honest about having no provider ─────────────────
const shipped = await inApp(`
  const { agentRuntime, credentialVault } = await import('/src/app/agentRuntime.ts');
  const before = getWorkspace().executions.length;
  const unconfigured = await agentRuntime.start('emp_ryan_miller', 'Work on the homepage.');
  ok(commands.updateAgentConfig(me, { employeeId: 'emp_ryan_miller', patch: { provider: 'anthropic', model: 'any-model' } }));
  const noProvider = await agentRuntime.start('emp_ryan_miller', 'Work on the homepage.');
  credentialVault.set('anthropic', 'sk-test-BROWSER-SECRET-123');
  const keyField = commands.updateAgentConfig(me, { employeeId: 'emp_ryan_miller', patch: { apiKey: 'sk-test-BROWSER-SECRET-123' } });
  const exported = ok(workspaceLifecycle.exportWorkspace());
  ok(commands.updateAgentConfig(me, { employeeId: 'emp_ryan_miller', patch: { provider: null, model: '' } }));
  return {
    unconfigured: unconfigured.ok ? unconfigured.run.state + ':' + unconfigured.run.error?.code : 'refused',
    noProvider: noProvider.ok ? noProvider.run.state + ':' + noProvider.run.error?.code : 'refused',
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
check('a session credential never appears in the workspace export', !shipped.exportHasKey);
await sleep(1200);
const stored = JSON.stringify([await idb('workspace'), await idb('backups')]);
check(
  'the session credential is in neither the saved workspace nor any backup in IndexedDB',
  !stored.includes('BROWSER-SECRET'),
);

// ── 5. A run through the real pipeline (scripted test double) ───────────────
const run = await inApp(`
  ${TEST_RUNTIME}
  ok(commands.updateAgentConfig(me, { employeeId: 'emp_ryan_miller', patch: { provider: 'browser-test-double', model: 'scripted' } }));
  const w = getWorkspace();
  const task = (title) => Object.values(w.tasks).find(t => t.title === title).id;
  const runtime = makeRuntime();
  const proposal = (requestId, type, input, explanation) => ({ requestId, action: { type, input }, explanation });

  // Own task moves; another department's task is denied; deleting has no grant.
  steps.push([
    proposal('own', 'changeTaskStatus', { taskId: task('Build homepage'), status: 'in_progress' }, 'Starting the build.'),
    proposal('other', 'changeTaskStatus', { taskId: task('Design homepage'), status: 'in_progress' }, 'Helping design.'),
    proposal('del', 'deleteTask', { taskId: task('Legacy footer') }, 'Footer is obsolete.'),
  ]);
  const first = await runtime.start('emp_ryan_miller', 'Move the homepage forward.');

  // Grant deletes (the fixed policy still requires approval), then cancel while waiting.
  const grants = getWorkspace().accessProfiles.emp_ryan_miller.grants;
  ok(commands.updateAccessProfile(me, { employeeId: 'emp_ryan_miller', grants: [...grants, { permission: 'task.delete', scope: 'own', requiresApproval: false }] }));
  steps.push([proposal('del2', 'deleteTask', { taskId: task('Legacy footer') }, 'Footer is obsolete.')]);
  const second = await runtime.start('emp_ryan_miller', 'Clean up.');
  const busy = await runtime.start('emp_ryan_miller', 'Another thing.');
  const waitingState = second.ok ? second.run.state : 'refused';
  const cancelled = runtime.cancel(second.run.id);

  // Cancellation and timeout of a live provider call.
  steps.push('hang');
  const live = runtime.start('emp_ryan_miller', 'Think.');
  await Promise.resolve();
  runtime.cancel(runtime.activeRunFor('emp_ryan_miller').id);
  const stopped = await live;
  steps.push('hang');
  const timed = await makeRuntime(300).start('emp_ryan_miller', 'Think slowly.');

  ok(commands.updateAgentConfig(me, { employeeId: 'emp_ryan_miller', patch: { provider: null, model: '' } }));
  const after = getWorkspace();
  return {
    first: first.ok ? first.run.actions.map(x => x.status) : null,
    firstState: first.ok ? first.run.state : null,
    waitingState,
    busy: busy.ok ? 'started' : busy.error.code,
    cancelled: cancelled.ok ? cancelled.run.actions.map(x => x.status) : null,
    footerExists: Object.values(after.tasks).some(t => t.title === 'Legacy footer'),
    approval: after.approvals.at(-1)?.status,
    build: Object.values(after.tasks).find(t => t.title === 'Build homepage').status,
    design: Object.values(after.tasks).find(t => t.title === 'Design homepage').status,
    stopped: stopped.ok ? stopped.run.state : null,
    timed: timed.ok ? timed.run.state : null,
    actor: after.activity.find(e => e.eventType === 'task.status_changed' && e.actorId === 'emp_ryan_miller')?.actorId,
  };
`);
check(
  'a run submits through the gateway: own task succeeds, outside scope and no-grant are denied',
  JSON.stringify(run.first) === JSON.stringify(['succeeded', 'denied', 'denied']) &&
    run.firstState === 'completed' &&
    run.build === 'in_progress' &&
    run.design === 'todo',
);
check('the change is attributed to the employee, not the founder', run.actor === 'emp_ryan_miller');
check(
  'an action needing approval leaves the run waiting, and a second run for them is refused',
  run.waitingState === 'waiting_for_approval' && run.busy === 'run_conflict',
);
check(
  'cancelling while waiting withdraws the request: the task is never deleted',
  JSON.stringify(run.cancelled) === JSON.stringify(['cancelled']) &&
    run.approval === 'cancelled' &&
    run.footerExists,
);
check(
  'a live provider call is cancelled, and a slow one times out',
  run.stopped === 'cancelled' && run.timed === 'timed_out',
);

// ── 6. Executions survive a reload in IndexedDB ─────────────────────────────
await sleep(1200);
await a.go('/approvals');
const persisted = await a.workspace(
  `({ statuses: w.executions.map(e => e.status), approval: w.approvals.at(-1)?.status })`,
);
check(
  'execution records and the withdrawn approval survive a reload',
  JSON.stringify(persisted.statuses) ===
    JSON.stringify(['succeeded', 'denied', 'denied', 'cancelled']) &&
    persisted.approval === 'cancelled',
);
await shoot('approvals-after-runs-1440');

// ── 7. Talk stays honest: no composer, no generated replies ─────────────────
await a.go('/office');
await sleep(1500);
await a.click(
  `[...document.querySelectorAll('aside button')].find(b => b.textContent.includes('Ryan Miller'))`,
);
await sleep(500);
await a.click(a.button('Talk', `document.querySelector('aside[aria-label="Office inspector"]')`));
await sleep(400);
const talk = await page.evaluate(`({
  note: document.body.textContent.includes('Conversations arrive with AI employees'),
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
