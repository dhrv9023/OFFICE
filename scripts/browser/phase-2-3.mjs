// Phase 2.3 browser verification: agent runs in their own IndexedDB store, on
// REAL Chrome IndexedDB, with REAL tabs of one profile (shared IndexedDB, Web
// Locks, BroadcastChannel), the real provider service, and a scripted
// OpenAI-compatible model served by this script on 127.0.0.1:8899 (added through
// the app's "Model connections" settings). Crashes are real renderer crashes.
//
// The migration test rebuilds the database exactly as a Phase 2.2 build left it:
// IndexedDB version 1 (no run store) holding a schema-v6 workspace record with
// its runs embedded — a realistic history made by the app itself first.
//
// Usage: node scripts/browser/phase-2-3.mjs <origin> <cdpPort> <outDir>
// Fresh Chrome profile; provider service with an empty connections file.

import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { app, checks, connect, sleep } from './cdp.mjs';

const [origin, cdpPort, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const { check, results } = checks();
const overflowed = [];

/* ───────── Scripted OpenAI-compatible model ───────── */
const queue = [];
const chats = [];
let onChat = null;
let callId = 0;
const reply = (content, calls = []) => ({
  choices: [
    {
      finish_reason: calls.length > 0 ? 'tool_calls' : 'stop',
      message: {
        role: 'assistant',
        content,
        ...(calls.length > 0
          ? {
              tool_calls: calls.map(([name, args]) => ({
                id: `call_${String(++callId)}`,
                type: 'function',
                function: { name, arguments: JSON.stringify(args) },
              })),
            }
          : {}),
      },
    },
  ],
  usage: { prompt_tokens: 100, completion_tokens: 20 },
});
/** Answers after `ms`, so a run is still writing while the other tab works. */
const slow = (ms, response) => ({ slow: ms, response });
const fake = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'fake-model' }] }));
      return;
    }
    const request = JSON.parse(body);
    chats.push(request);
    const next = queue.shift();
    if (next === 'hang' || next === undefined) return; // never answers
    const send = (response) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(response));
      onChat?.();
    };
    if (next && typeof next === 'object' && 'slow' in next) {
      setTimeout(() => {
        send(next.response);
      }, next.slow);
      return;
    }
    send(typeof next === 'function' ? next(request) : next);
  });
});
await new Promise((resolve) => fake.listen(8899, '127.0.0.1', resolve));

/* ───────── Tabs ───────── */
const openTab = async (path = '/', width = 1280) => {
  const target = await (
    await fetch(`http://127.0.0.1:${cdpPort}/json/new?${encodeURIComponent(origin + path)}`, {
      method: 'PUT',
    })
  ).json();
  const page = await connect(target.webSocketDebuggerUrl);
  const a = app(page, origin, outDir);
  await a.viewport(width);
  await page.waitFor(
    `document.querySelector('main') && !document.body.innerText.includes('Loading')`,
    20000,
  );
  await sleep(800);
  return { page, a, id: target.id };
};
const crash = async (tab) => {
  // A crashed renderer never answers the command, so don't wait for a reply.
  await Promise.race([tab.page.send('Page.crash').catch(() => undefined), sleep(1500)]);
  await sleep(500);
};
const inApp = (tab, body) =>
  tab.page.evaluate(`(async () => {
    const { commands, workspaceLifecycle } = await import('/src/commands/index.ts');
    const { USER_ACTOR: me } = await import('/src/domain/types/actor.ts');
    const { getWorkspace } = await import('/src/stores/workspace.ts');
    const { getRuns } = await import('/src/stores/runs.ts');
    const { getAppStatus } = await import('/src/stores/appStatus.ts');
    const { defaultGrants } = await import('/src/domain/rules/access.ts');
    const { agentRuntime } = await import('/src/app/agentRuntime.ts');
    const ok = (r) => { if (!r.ok) throw new Error(r.error.message); return r.value; };
    ${body}
  })()`);
const until = async (tab, expression, timeout = 15000) => {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await tab.page
      .evaluate(
        `(async () => { const { getWorkspace } = await import('/src/stores/workspace.ts'); const { getRuns } = await import('/src/stores/runs.ts'); const w = getWorkspace(); const r = getRuns(); return Boolean(${expression}); })()`,
      )
      .catch(() => false);
    if (value) return;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${expression}`);
    await sleep(150);
  }
};
/** Raw IndexedDB, read in the page exactly as stored (not through the app). */
const disk = (tab) =>
  tab.page.evaluate(`new Promise((resolve, reject) => {
    const open = indexedDB.open('project-hq');
    open.onsuccess = () => {
      const db = open.result;
      const names = [...db.objectStoreNames];
      const tx = db.transaction(names);
      const out = { version: db.version, stores: names };
      const record = tx.objectStore('workspace').get('current');
      record.onsuccess = () => { out.record = record.result; };
      const backups = tx.objectStore('backups').getAll();
      backups.onsuccess = () => { out.backups = backups.result; };
      if (names.includes('runs')) {
        const runs = tx.objectStore('runs').getAll();
        runs.onsuccess = () => { out.runs = runs.result; };
        out.indexes = [...tx.objectStore('runs').indexNames];
      }
      tx.oncomplete = () => { db.close(); resolve(out); };
      tx.onerror = () => reject(tx.error);
    };
    open.onerror = () => reject(open.error);
  })`);
const shoot = async (tab, name) => {
  const result = await tab.a.shoot(name);
  if (result.overflow) overflowed.push(name);
  console.log(`  shot ${name}${result.overflow ? '  !! overflow' : ''}`);
};
const chatsSince = (mark) => chats.length - mark;
/** Phase 2.4: an assignment plans (one step listing `tool`) and begins it before changing anything. */
const planCalls = (tool) => [
  [
    'submit_plan',
    { objective: 'Do the assignment.', steps: [{ id: 's1', title: 'Do it', tools: [tool] }] },
  ],
  ['begin_step', { step_id: 's1' }],
];
/** Stored runs without their storage-owned version (the domain records). */
const strip = (runs) =>
  runs
    .map((run) => {
      const copy = { ...run };
      delete copy.version;
      return copy;
    })
    // getAll() returns key (ID) order; compare as sets.
    .sort((a, b) => a.id.localeCompare(b.id));
const closeTab = async (tab) => {
  await fetch(`http://127.0.0.1:${cdpPort}/json/close/${tab.id}`).catch(() => undefined);
  await sleep(300);
};

const first = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
let A = await openTab('/');
for (const target of first)
  if (target.type === 'page') await fetch(`http://127.0.0.1:${cdpPort}/json/close/${target.id}`);
await A.page.evaluate(`localStorage.setItem('project-hq:office-intro-seen', 'true')`);

// ── 0. A company and a model connection ─────────────────────────────────────
await inApp(
  A,
  `
  const site = ok(commands.createProject(me, { name: 'Website relaunch' }));
  ok(commands.updateProject(me, { projectId: site.id, patch: { status: 'active' } }));
  ok(commands.createTask(me, { projectId: site.id, departmentId: 'dept_management', title: 'Plan the launch', assigneeId: 'emp_alex_morgan' }));
  for (const [employeeId, departmentId] of [['emp_alex_morgan', 'dept_management'], ['emp_sarah_chen', 'dept_design']]) {
    ok(commands.updateAccessProfile(me, { employeeId, status: 'active', grants: defaultGrants({ departmentId }) }));
  }
`,
);
await A.a.go('/settings?tab=ai');
await A.page.waitFor(`document.body.innerText.includes('Model connections')`);
await A.a.type(A.a.labelled('document', 'Name'), 'Fake model');
await A.a.type(A.a.labelled('document', 'Base URL'), 'http://127.0.0.1:8899/v1');
await A.a.click(A.a.button('Save connection'));
await A.page.waitFor(`document.body.innerText.includes('http://127.0.0.1:8899/v1')`);
await inApp(
  A,
  `for (const employeeId of ['emp_alex_morgan', 'emp_sarah_chen'])
     ok(commands.updateAgentConfig(me, { employeeId, patch: { provider: 'oai-fake-model', model: 'fake-model' } }));`,
);
const projectId = await A.a.workspace(
  `Object.values(w.projects).find(p => p.name === 'Website relaunch').id`,
);
const taskId = await A.a.workspace(`Object.values(w.tasks)[0].id`);

// ── 1. A realistic history made by the app (Phase 2.2 behaviour) ─────────────
// completed · a failed action · its retry · interrupted (reload mid-call) · waiting
queue.push(reply('', [['list_projects', {}]]), reply('Read the projects.'));
await inApp(A, `await agentRuntime.start('emp_alex_morgan', 'Review the projects.'); return true;`);
queue.push(
  reply('', [
    ...planCalls('propose_change_task_status'),
    ['propose_change_task_status', { taskId, status: 'in_review', explanation: 'Too early.' }],
  ]),
  reply('That did not work.'),
);
await inApp(
  A,
  `const r = await agentRuntime.start('emp_alex_morgan', 'Submit the plan.');
   ok(commands.changeTaskStatus(me, { taskId: '${taskId}', status: 'in_progress' }));
   await agentRuntime.retryAction(r.run.id, r.run.steps[0].executionId); return true;`,
);
queue.push('hang');
void inApp(A, `agentRuntime.start('emp_alex_morgan', 'Think forever.'); return true;`);
await until(A, `r.at(-1)?.instruction === 'Think forever.' && r.at(-1)?.status === 'running'`);
await A.a.go('/'); // reload mid-call
await until(A, `r.at(-1)?.error?.code === 'interrupted'`);
await inApp(
  A,
  `ok(commands.updateAccessProfile(me, { employeeId: 'emp_alex_morgan', grants: defaultGrants({ departmentId: 'dept_management' }).map(g => g.permission === 'task.create' ? { ...g, requiresApproval: true } : g) }));`,
);
queue.push(
  reply('', [
    ...planCalls('propose_create_task'),
    [
      'propose_create_task',
      { projectId, departmentId: 'dept_qa', title: 'Test the launch', explanation: 'Needed.' },
    ],
  ]),
);
await inApp(A, `await agentRuntime.start('emp_alex_morgan', 'Plan testing.'); return true;`);
await until(A, `r.at(-1)?.status === 'waiting_for_approval'`);
const history = await inApp(
  A,
  `await workspaceLifecycle.flush(); return getRuns().map(x => [x.origin, x.status, x.error?.code ?? null]);`,
);
console.log('  history made:', JSON.stringify(history));
check(
  'a realistic history exists: completed, failed action, retry, interrupted, waiting',
  JSON.stringify(history) ===
    JSON.stringify([
      ['instruction', 'completed', null],
      ['instruction', 'completed', null],
      ['retry', 'completed', null],
      ['instruction', 'failed', 'interrupted'],
      ['instruction', 'waiting_for_approval', null],
    ]),
);

// ── 2. Turn the database back into a Phase 2.2 one: IDB v1, v6 record, runs embedded ──
const before = await disk(A);
const phase22 = await A.page.evaluate(`(async () => {
  const before = ${JSON.stringify({ record: before.record, runs: before.runs })};
  const runs = before.runs.map((run) => { const copy = { ...run }; delete copy.version; return copy; });
  const record = { ...before.record, schemaVersion: 6, workspace: { ...before.record.workspace, runs } };
  // The app steps aside for a delete (its "blocking" handler closes its connection).
  await new Promise((resolve, reject) => {
    const del = indexedDB.deleteDatabase('project-hq');
    del.onsuccess = resolve; del.onerror = () => reject(del.error);
  });
  await new Promise((resolve, reject) => {
    const open = indexedDB.open('project-hq', 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('workspace', { keyPath: 'id' });
      open.result.createObjectStore('backups', { keyPath: 'id', autoIncrement: true });
    };
    open.onsuccess = () => {
      const tx = open.result.transaction('workspace', 'readwrite');
      tx.objectStore('workspace').put(record);
      tx.oncomplete = () => { open.result.close(); resolve(true); };
      tx.onerror = () => reject(tx.error);
    };
    open.onerror = () => reject(open.error);
  });
  return { runs };
})()`);
const asOld = await disk(A);
check(
  'the database now looks exactly as Phase 2.2 left it (IDB v1, no run store, v6 record with 5 runs)',
  asOld.version === 1 &&
    !asOld.stores.includes('runs') &&
    asOld.record.schemaVersion === 6 &&
    asOld.record.workspace.runs.length === 5,
);

// ── 3. The current app opens it: upgrade + migration, verified ───────────────
await A.a.go('/');
const after = await disk(A);
const migratedRuns = strip(after.runs);
// The app's CURRENT versions (later phases raise them: 2.4 moved to database v3 /
// schema 8). A Phase 2.2 database must upgrade straight to whatever is current.
const current = await A.page.evaluate(`(async () => ({
  database: (await import('/src/services/storage/indexedDbStorage.ts')).DATABASE_VERSION,
  schema: (await import('/src/domain/snapshot/format.ts')).SNAPSHOT_SCHEMA_VERSION,
}))()`);
check(
  'IndexedDB upgraded (v1 → current) with a run store indexed by employee, status and start time',
  after.version === current.database &&
    current.database >= 2 &&
    after.stores.includes('runs') &&
    ['employeeId', 'startedAt', 'status'].every((name) => after.indexes.includes(name)),
);
check(
  'all 5 runs moved intact (IDs, employees, statuses, steps, transcripts, usage, timestamps)',
  JSON.stringify(migratedRuns) === JSON.stringify(phase22.runs) &&
    after.runs.every((run) => run.version === 1),
);
check(
  'the workspace record is at the current schema (v7 or later) with no runs inside',
  after.record.schemaVersion === current.schema &&
    current.schema >= 7 &&
    !('runs' in after.record.workspace),
);
check(
  'the Phase 2.2 record was kept as a pre-migration backup, runs included',
  after.backups.some(
    (backup) =>
      backup.reason === 'pre-migration' &&
      backup.payload.schemaVersion === 6 &&
      backup.payload.workspace.runs.length === 5,
  ),
);
await A.a.go('/approvals?tab=runs');
// Phase 2.6: the old Runs tab link redirects to the Runs page, which lists all 5.
await A.page.waitFor(
  `location.pathname === '/runs' && document.body.innerText.includes('History · 5')`,
);
await shoot(A, 'runs-after-migration-1280');
// The migrated waiting run resumes after approval, in the UI.
let mark = chats.length;
queue.push(reply('Created after the upgrade.'));
await A.a.go('/approvals');
await A.page.waitFor(`document.body.innerText.includes('Test the launch')`);
await A.a.click(
  `[...document.querySelectorAll('button')].find(b => b.textContent.startsWith('Approve') && b.closest('li')?.textContent.includes('Test the launch'))`,
);
await sleep(400);
await A.a.click(A.a.button('Approve and apply', A.a.dialog('Approve this request?')));
await until(A, `r.at(-1)?.status === 'completed'`);
check(
  'the migrated waiting run resumed exactly once after approval and completed',
  chatsSince(mark) === 1 &&
    (await A.a.workspace(
      `Object.values(w.tasks).filter(t => t.title === 'Test the launch').length`,
    )) === 1,
);

// ── 4. Independence: a run writing in tab A, edits in tab B, no conflict ─────
let B = await openTab('/projects');
await inApp(
  A,
  `ok(commands.updateAccessProfile(me, { employeeId: 'emp_alex_morgan', grants: defaultGrants({ departmentId: 'dept_management' }) }));`,
);
await sleep(800);
const revisionBefore = (await disk(A)).record.revision;
mark = chats.length;
queue.push(
  slow(400, reply('', [['list_projects', {}]])),
  slow(400, reply('', [['list_employees', {}]])),
  slow(400, reply('', [['read_my_profile', {}]])),
  slow(400, reply('Read a lot.')),
);
const running = inApp(
  A,
  `const r = await agentRuntime.start('emp_alex_morgan', 'Read slowly.'); return r.ok ? r.run.status : r.error.code;`,
);
const edits = 4;
for (let i = 0; i < edits; i++) {
  await sleep(300);
  await inApp(
    B,
    `ok(commands.createProject(me, { name: 'Edited in B ${String(i)}' })); return true;`,
  );
}
const finished = await running;
await sleep(1500);
const status = async (tab) =>
  inApp(tab, `const s = getAppStatus(); return [s.save.state, s.runSave.state];`);
const statusA = await status(A);
const statusB = await status(B);
const afterEdits = await disk(B);
const runVersion = afterEdits.runs.find((run) => run.instruction === 'Read slowly.')?.version;
console.log(
  '  independence:',
  JSON.stringify({
    statusA,
    statusB,
    revisionBefore,
    revisionAfter: afterEdits.record.revision,
    runVersion,
  }),
);
check(
  'while a run wrote many updates in tab A, tab B saved 4 edits with no conflict in either tab',
  finished === 'completed' &&
    chatsSince(mark) === 4 &&
    statusA[0] !== 'error' &&
    statusA[1] !== 'error' &&
    statusB[0] !== 'error' &&
    statusB[1] !== 'error',
);
check(
  'only the 4 business edits moved the workspace revision; the run advanced its own version',
  afterEdits.record.revision === revisionBefore + edits && runVersion >= 4,
);
check(
  'tab B shows the run tab A just finished (signal + read from the run store)',
  (await inApp(B, `return getRuns().at(-1)?.result;`)) === 'Read a lot.',
);

// ── 5. Two tabs write two different runs at the same time ────────────────────
mark = chats.length;
queue.push(slow(700, reply('Alex done.')), slow(300, reply('Sarah done.')));
const both = await Promise.all([
  inApp(
    A,
    `const r = await agentRuntime.start('emp_alex_morgan', 'Alex, at once.'); return r.ok ? r.run.status : r.error.code;`,
  ),
  inApp(
    B,
    `const r = await agentRuntime.start('emp_sarah_chen', 'Sarah, at once.'); return r.ok ? r.run.status : r.error.code;`,
  ),
]);
await sleep(1200);
const concurrent = (await disk(A)).runs.filter((run) => run.instruction.endsWith('at once.'));
check(
  'two tabs ran two employees at the same moment: both completed, both stored, no conflict',
  both.every((outcome) => outcome === 'completed') &&
    chatsSince(mark) === 2 &&
    concurrent.length === 2 &&
    concurrent.every((run) => run.status === 'completed') &&
    (await status(A)).every((state) => state !== 'error') &&
    (await status(B)).every((state) => state !== 'error'),
);

// ── 6. Crash with an action in flight: consistent, listed, never repeated ────
mark = chats.length;
// Phase 2.4: creating a task always waits for the founder, so the change at stake
// is a task edit, which applies at once (not under the approval floor).
queue.push(
  reply('', [
    ...planCalls('propose_update_task'),
    ['propose_update_task', { taskId, description: 'Crash-window edit', explanation: 'Testing.' }],
  ]),
);
onChat = () => {
  onChat = null;
  void crash(A);
};
void inApp(
  A,
  `agentRuntime.start('emp_alex_morgan', 'Crash after the answer.'); return true;`,
).catch(() => undefined);
await until(
  B,
  `r.find(x => x.instruction === 'Crash after the answer.')?.status === 'failed'`,
  20000,
);
await sleep(1000);
const crashRun = await inApp(
  B,
  `const run = getRuns().find(x => x.instruction === 'Crash after the answer.');
   const executions = getWorkspace().executions.filter(e => e.requestId.startsWith(run.id + ':'));
   return { code: run.error?.code, listed: run.steps.filter(s => s.executionId).map(s => s.executionId),
            executions: executions.map(e => e.id),
            tasks: Object.values(getWorkspace().tasks).filter(t => t.description === 'Crash-window edit').length };`,
);
console.log('  crash outcome:', JSON.stringify(crashRun));
check(
  'after a real crash the run is closed as interrupted; every action it submitted is listed on it, at most once',
  crashRun.code === 'interrupted' &&
    crashRun.tasks <= 1 &&
    crashRun.tasks === crashRun.executions.length &&
    crashRun.executions.every((id) => crashRun.listed.includes(id)),
);
check('the model call was never replayed after the crash', chatsSince(mark) === 1);

// ── 7. Export both stores; reset; import back exactly ───────────────────────
A = await openTab('/settings?tab=data');
const exported = await inApp(
  A,
  `await workspaceLifecycle.flush(); const r = await workspaceLifecycle.exportWorkspace(); return r.ok ? r.value : null;`,
);
const file = JSON.parse(exported.contents);
const runsBeforeExport = strip((await disk(A)).runs);
check(
  'the export holds the workspace and every run (consistent read of both stores)',
  file.schemaVersion === current.schema &&
    file.runs.length === runsBeforeExport.length &&
    JSON.stringify(strip(file.runs)) === JSON.stringify(runsBeforeExport) &&
    file.summary.runs === runsBeforeExport.length &&
    exported.skippedRuns === 0,
);
await closeTab(B);
await inApp(A, `ok(await workspaceLifecycle.resetWorkspace()); return true;`);
check('reset empties the run store', (await disk(A)).runs.length === 0);
const damaged = structuredClone(file);
damaged.runs[0].status = 'bogus';
await A.a.go('/settings?tab=data');
const fileInput = `document.querySelector('input[type=file]')`;
const choose = (text, name) =>
  A.page.evaluate(`(() => {
    const input = ${fileInput};
    const data = new DataTransfer();
    data.items.add(new File([${JSON.stringify(text)}], ${JSON.stringify(name)}, { type: 'application/json' }));
    input.files = data.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
await choose(JSON.stringify(damaged), 'damaged.json');
// The details sit in a collapsed <details>: textContent, not innerText.
await A.page.waitFor(`document.body.textContent.includes('runs[0].status')`);
await shoot(A, 'import-malformed-run-1280');
check(
  'an import with a malformed run is refused before anything changes, naming the bad field',
  (await disk(A)).runs.length === 0,
);
await A.a.go('/settings?tab=data');
await choose(exported.contents, exported.filename);
await A.page.waitFor(`document.body.innerText.includes('Agent runs')`);
await shoot(A, 'import-preview-with-runs-1280');
await A.a.click(A.a.button('Replace workspace', A.a.dialog('Replace your workspace?')));
await sleep(1500);
const restored = strip((await disk(A)).runs);
check(
  'importing the export restores both stores exactly',
  JSON.stringify(restored) === JSON.stringify(runsBeforeExport),
);

// ── 8. Storage settings report both stores ──────────────────────────────────
await A.a.go('/settings?tab=storage');
await A.page.waitFor(`document.body.innerText.includes('Run history')`);
const storageText = await A.page.evaluate(`document.querySelector('main').innerText`);
check(
  'Settings → Storage reports the run store from disk',
  storageText.includes(`${String(runsBeforeExport.length)} runs stored`),
);
for (const width of [1440, 1280, 768, 390]) {
  await A.a.viewport(width);
  await A.a.go('/settings?tab=storage');
  await A.page.waitFor(`document.body.innerText.includes('Run history')`);
  await shoot(A, `storage-run-history-${String(width)}`);
}
await A.a.viewport(1280);
await A.a.go('/settings?tab=storage', 'light');
await A.page.waitFor(`document.body.innerText.includes('Run history')`);
await shoot(A, 'storage-run-history-1280-light');

// ── 9. Housekeeping ─────────────────────────────────────────────────────────
const final = await status(A);
check(
  'no failed save (workspace or runs) at the end',
  final.every((state) => state !== 'error'),
);
check('no console errors', A.page.errors.length === 0);
check('no horizontal overflow', overflowed.length === 0);
[...new Set(A.page.errors)]
  .slice(0, 10)
  .forEach((error) => console.log(`  ${error.slice(0, 300)}`));
writeFileSync(
  join(outDir, 'checks.txt'),
  `${results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.label}`).join('\n')}\n`,
);
A.page.close();
fake.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
