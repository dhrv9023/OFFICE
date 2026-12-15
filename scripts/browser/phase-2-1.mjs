// Phase 2.1 browser verification: the real app, real IndexedDB, the real provider
// service and the real network path (browser → Vite proxy → provider service →
// "Gemini"). The Gemini API itself is replaced by a SCRIPTED FAKE that this script
// serves on 127.0.0.1:8899 (the service is started with
// PROJECT_HQ_GEMINI_BASE=http://127.0.0.1:8899, which it accepts only for
// loopback). No real model is called here; see the opt-in live test for that.
//
// Usage: node scripts/browser/phase-2-1.mjs <origin> <cdpPort> <outDir>
// Fresh Chrome profile; provider service with an empty credentials file.

import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { app, checks, connect, sleep } from './cdp.mjs';

const [origin, cdpPort, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const { check, results } = checks();
const overflowed = [];
const KEY = 'AIzaBROWSER-TEST-KEY-0123456789abcdef';

/* ───────── Fake Gemini upstream (scripted) ───────── */
const queue = [];
const seen = [];
const usage = { promptTokenCount: 120, candidatesTokenCount: 30 };
const fc = (...calls) => ({
  candidates: [
    {
      finishReason: 'STOP',
      content: {
        role: 'model',
        parts: calls.map(([name, args]) => ({ functionCall: { name, args } })),
      },
    },
  ],
  usageMetadata: usage,
});
/**
 * Phase 2.4: an assignment plans before it changes anything. A one-step plan
 * listing `tool`, and beginning that step (sent in the same model turn).
 */
const planCalls = (tool) => [
  [
    'submit_plan',
    { objective: 'Do the assignment.', steps: [{ id: 's1', title: 'Do it', tools: [tool] }] },
  ],
  ['begin_step', { step_id: 's1' }],
];
const text = (value) => ({
  candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: value }] } }],
  usageMetadata: usage,
});
const fake = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', async () => {
    seen.push({
      url: req.url,
      key: req.headers['x-goog-api-key'],
      body: body ? JSON.parse(body) : null,
    });
    if (req.url.startsWith('/v1beta/models?')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          models: [
            {
              name: 'models/fake-model',
              displayName: 'Fake model (browser test)',
              supportedGenerationMethods: ['generateContent'],
            },
          ],
        }),
      );
      return;
    }
    const next = queue.shift();
    const reply =
      typeof next === 'function' ? await next(JSON.parse(body)) : (next ?? text('Done.'));
    if (reply === 'hang') return; // never answers (the page goes away)
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(reply));
  });
});
await new Promise((resolve) => fake.listen(8899, '127.0.0.1', resolve));

/* ───────── Browser ───────── */
const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const page = await connect(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
const a = app(page, origin, outDir);
const shoot = async (name) => {
  const result = await a.shoot(name);
  if (result.overflow) overflowed.push(name);
  console.log(`  shot ${name}${result.overflow ? '  !! horizontal overflow' : ''}`);
};
const inApp = (body) =>
  page.evaluate(`(async () => {
    const { commands } = await import('/src/commands/index.ts');
    const { USER_ACTOR: me } = await import('/src/domain/types/actor.ts');
    const { getWorkspace } = await import('/src/stores/workspace.ts');
    const { defaultGrants } = await import('/src/domain/rules/access.ts');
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
const rewrite = (body) =>
  page.evaluate(`new Promise((resolve, reject) => {
    const open = indexedDB.open('project-hq');
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('workspace', 'readwrite');
      const store = tx.objectStore('workspace');
      const get = store.get('current');
      get.onsuccess = () => { const record = get.result; ${body}; store.put(record); };
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => reject(tx.error);
    };
  })`);
const waitRun = (predicate, timeout = 15000) =>
  page.waitFor(
    `(() => { const w = window.__phqRuns?.(); return w && (${predicate})(w); })()`,
    timeout,
  );
// R5: Instruct, Talk and Configure moved from inspector panels into the profile's tabs.
const inspector = a.PROFILE;
const TAB = { Instruct: 'Work', Talk: 'Talk', Configure: 'Settings' };
const openAlex = async (button) => {
  await a.go('/office');
  await sleep(1500);
  await a.openProfile('Alex Morgan', TAB[button]);
  if (button === 'Configure') await a.click(a.button('Configure AI', inspector));
  await sleep(700);
};
const installProbe = () =>
  page.evaluate(`(async () => {
    const { getRuns } = await import('/src/stores/runs.ts');
    window.__phqRuns = () => getRuns();
  })()`);

await page.send('Page.navigate', { url: `${origin}/` });
await sleep(1500);
await a.viewport(1440);
await a.go('/');

// ── 1. A company saved, rewritten as a real schema-v5 record, upgraded to v6 ──
await inApp(`
  const site = ok(commands.createProject(me, { name: 'Website relaunch', description: 'Relaunch the marketing site.' }));
  ok(commands.updateProject(me, { projectId: site.id, patch: { status: 'active' } }));
  ok(commands.createTask(me, { projectId: site.id, departmentId: 'dept_design', title: 'Design the new homepage', assigneeId: 'emp_sarah_chen' }));
  ok(commands.createTask(me, { projectId: site.id, departmentId: 'dept_frontend', title: 'Build the homepage', assigneeId: 'emp_ryan_miller' }));
`);
await sleep(1200);
await rewrite(`record.schemaVersion = 5; delete record.workspace.runs; delete record.workspace.settings;
  for (const approval of record.workspace.approvals) delete approval.expiresAt;`);
await a.go('/');
const upgraded = await a.workspace(
  `({ runs: w.runs.length, expiry: w.settings.approvalExpiryMinutes })`,
);
check(
  'a saved v5 workspace upgrades to v6: empty run history, default approval expiry',
  upgraded.runs === 0 && upgraded.expiry === 1440,
);
check(
  'the upgrade keeps the v5 record as a backup',
  (await idb('backups')).some(
    (backup) => backup.reason === 'pre-migration' && backup.payload.schemaVersion === 5,
  ),
);

// ── 2. The key is entered once, write-only, and kept by the service ──────────
await a.go('/settings?tab=ai');
await page.waitFor(`document.body.innerText.includes('No key')`);
check('settings show the provider service running with no key', true);
await a.type(`document.querySelector('input[name="gemini-api-key"]')`, KEY);
await a.click(a.button('Save key'));
await page.waitFor(`document.body.innerText.includes('Configured')`);
const fieldValue = await page.evaluate(
  `document.querySelector('input[name="gemini-api-key"]').value`,
);
check(
  'saving clears the field and shows "Configured", never the key',
  fieldValue === '' &&
    !(await page.evaluate(`document.body.innerHTML.includes(${JSON.stringify(KEY)})`)),
);
await a.click(a.button('Test connection'));
await page.waitFor(`document.body.innerText.includes('Connected to Google Gemini')`);
check(
  '"Test connection" reaches the provider through the service with the stored key',
  seen.at(-1)?.key === KEY,
);
await shoot('settings-ai-1440');

// ── 3. The founder configures Alex in the UI; access via the founder's commands ─
await inApp(`ok(commands.updateAccessProfile(me, { employeeId: 'emp_alex_morgan', status: 'active',
  grants: defaultGrants({ departmentId: 'dept_management' }).map(g => g.permission === 'task.create' ? { ...g, requiresApproval: true } : g) }));`);
await openAlex('Configure');
const configDialog = a.dialog('AI configuration for Alex Morgan');
await a.type(a.labelled(configDialog, 'Provider'), 'gemini');
await sleep(400);
await a.click(a.button('Load available models', configDialog));
await sleep(800);
await a.type(a.labelled(configDialog, 'Model'), 'fake-model');
await shoot('agent-config-1440');
await a.click(a.button('Save configuration', configDialog));
await sleep(500);
const config = await a.workspace(`w.agentConfigs.emp_alex_morgan`);
check(
  'the configuration is saved through the founder-only command (provider and model only, no key)',
  config.provider === 'gemini' &&
    config.model === 'fake-model' &&
    !JSON.stringify(config).includes(KEY),
);

// ── 4. The acceptance scenario: review, propose, approve, resume, report ──────
const projectId = await a.workspace(`Object.values(w.projects)[0].id`);
queue.push(
  fc(['list_projects', {}]),
  fc(['list_project_tasks', { project_id: projectId }]),
  fc(...planCalls('propose_create_task'), [
    'propose_create_task',
    {
      projectId,
      departmentId: 'dept_qa',
      title: 'Write the homepage test plan',
      description: 'Design and build are underway; QA needs a plan before release.',
      explanation: 'Testing is the missing next step on the active project.',
    },
  ]),
  (body) => {
    // The resumed call must carry the real approval outcome.
    // (Phase 2.4: the same turn also answers the planning calls; find the proposal's.)
    const last = body.contents
      .at(-1)
      .parts.find((part) => part.functionResponse?.name === 'propose_create_task').functionResponse
      .response.result;
    return text(
      last.status === 'succeeded'
        ? 'I reviewed Website relaunch and, after your approval, created "Write the homepage test plan" for QA.'
        : `The task was not created (${last.status}).`,
    );
  },
);
await openAlex('Instruct');
await installProbe();
await a.type(
  a.labelled(inspector, 'What should Alex Morgan do?'),
  'Review the active project and identify the most important outstanding task. Create a task describing the next concrete action.',
);
await a.click(a.button('Start', inspector));
await waitRun((runs) => runs.at(-1)?.status === 'waiting_for_approval');
await sleep(500);
await shoot('run-waiting-1440');
const waiting = await a.workspace(
  `({ run: w.runs.at(-1), tasks: Object.keys(w.tasks).length, approval: w.approvals.find(x => x.status === 'pending') })`,
);
check(
  'the employee read the project and its tasks through authorized tools',
  waiting.run.steps
    .filter((s) => s.kind === 'read' && s.status === 'ok')
    .map((s) => s.name)
    .join(',') === 'list_projects,list_project_tasks',
);
check(
  'its proposal went to the gateway and waits for the founder; nothing was created',
  waiting.run.steps.at(-1).status === 'awaiting_approval' &&
    waiting.tasks === 2 &&
    waiting.approval?.action.type === 'createTask',
);
const keyInRequests = seen.filter((request) =>
  JSON.stringify(request.body ?? '').includes(KEY),
).length;
check(
  'the key travels only as the service’s upstream header, never in request bodies',
  keyInRequests === 0 && seen.every((request) => request.key === KEY),
);

await a.go('/approvals');
await page.waitFor(`document.body.innerText.includes('Write the homepage test plan')`);
check(
  'the approval request shows its expiry',
  await page.evaluate(`document.body.innerText.includes('expires')`),
);
await a.click(
  `[...document.querySelectorAll('button')].find(b => b.textContent.startsWith('Approve') && b.closest('li')?.textContent.includes('Write the homepage test plan'))`,
);
await sleep(400);
await a.click(a.button('Approve and apply', a.dialog('Approve this request?')));
await installProbe();
await waitRun((runs) => runs.at(-1)?.status === 'completed');
const done = await a.workspace(
  `({ run: w.runs.at(-1), task: Object.values(w.tasks).find(t => t.title === 'Write the homepage test plan'), execution: w.executions.find(e => e.id === w.runs.at(-1).steps.find(s => s.kind === 'action')?.executionId) })`,
);
check(
  'after approval the runtime resumed with the real outcome and the task exists',
  done.run.result.includes('after your approval') && done.task !== undefined,
);
check(
  'the task was created by the pipeline, attributed to Alex, on the original execution record',
  done.execution?.status === 'succeeded' && done.execution.actorId === 'emp_alex_morgan',
);

// ── 5. History survives a reload ───────────────────────────────────────────
await sleep(1200);
await a.go('/approvals?tab=runs');
await page.waitFor(`document.body.innerText.includes('Completed')`);
check(
  'after a reload the run, its steps and usage are in the Runs history',
  await page.evaluate(
    `document.body.innerText.includes('Review the active project') && document.body.innerText.includes('tokens')`,
  ),
);
await shoot('runs-history-1440');

// ── 6. Talk: real messages, persisted ────────────────────────────────────
queue.push(
  fc(['read_messages', {}]),
  text('Website relaunch is active; QA now has a test-plan task.'),
);
await openAlex('Talk');
await installProbe();
await a.type(
  `[...document.querySelectorAll('textarea')].find(t => !t.disabled)`,
  'What is the status of the website?',
);
await a.click(a.button('Send', inspector));
await page.waitFor(`document.body.innerText.includes('QA now has a test-plan task')`);
await shoot('talk-1440');
await a.go('/office');
const thread = await a.workspace(`w.messages.map(m => m.from)`);
check(
  'the conversation persists across a reload (founder message, then the employee’s reply through the gateway)',
  JSON.stringify(thread) === JSON.stringify(['user', 'emp_alex_morgan']),
);

// ── 7. Approval after a reload: the new page resumes the run ────────────────
queue.push(
  fc(...planCalls('propose_create_task'), [
    'propose_create_task',
    {
      projectId,
      departmentId: 'dept_backend',
      title: 'Load-test the pricing API',
      explanation: 'Before launch.',
    },
  ]),
  text('Created the load-test task after your approval.'),
);
await openAlex('Instruct');
await installProbe();
await a.type(a.labelled(inspector, 'What should Alex Morgan do?'), 'Plan the backend launch work.');
await a.click(a.button('Start', inspector));
await waitRun((runs) => runs.at(-1)?.status === 'waiting_for_approval');
await sleep(800);
await a.go('/approvals'); // a full reload: the runtime starts again from IndexedDB
await installProbe();
await inApp(
  `ok(commands.approveRequest(me, { approvalId: getWorkspace().approvals.find(x => x.status === 'pending').id }));`,
);
await waitRun((runs) => runs.at(-1)?.status === 'completed');
check(
  'a run waiting for approval resumes after a reload once the founder approves',
  (await a.workspace(`w.runs.at(-1).result`)).includes('load-test'),
);

// ── 8. Reload during an active call: closed as interrupted, never resumed ────
queue.push('hang');
await openAlex('Instruct');
await installProbe();
await a.type(a.labelled(inspector, 'What should Alex Morgan do?'), 'Think about the roadmap.');
await a.click(a.button('Start', inspector));
await waitRun((runs) => runs.at(-1)?.status === 'running');
await sleep(800);
await a.go('/');
await installProbe();
await waitRun((runs) => runs.at(-1)?.status === 'failed');
check(
  'a run cut off by a reload is closed as interrupted',
  (await a.workspace(`w.runs.at(-1).error.code`)) === 'interrupted',
);

// ── 9. Expiry: an overdue approval expires on start-up and ends its run ───────
queue.push(
  fc(...planCalls('propose_create_task'), [
    'propose_create_task',
    { projectId, departmentId: 'dept_qa', title: 'Expired idea', explanation: 'x' },
  ]),
);
await openAlex('Instruct');
await installProbe();
await a.type(a.labelled(inspector, 'What should Alex Morgan do?'), 'Suggest one more task.');
await a.click(a.button('Start', inspector));
await waitRun((runs) => runs.at(-1)?.status === 'waiting_for_approval');
await sleep(1200);
await rewrite(
  `for (const approval of record.workspace.approvals) if (approval.status === 'pending') approval.expiresAt = '2020-01-01T00:00:00.000Z'`,
);
await a.go('/approvals');
await installProbe();
await waitRun((runs) => runs.at(-1)?.status === 'timed_out');
const expired = await a.workspace(
  `({ code: w.runs.at(-1).error.code, approval: w.approvals.at(-1).status, task: Object.values(w.tasks).some(t => t.title === 'Expired idea') })`,
);
check(
  'an expired approval is never applied and its run ends as timed out (approval_expired)',
  expired.code === 'approval_expired' && expired.approval === 'expired' && !expired.task,
);

// ── 10. Without permissions the scenario fails safely ───────────────────────
await inApp(`ok(commands.updateAccessProfile(me, { employeeId: 'emp_alex_morgan',
  grants: defaultGrants({ departmentId: 'dept_management' }).filter(g => !['project.read', 'task.read', 'task.create'].includes(g.permission)) }));`);
queue.push(
  fc(['list_projects', {}], ['list_project_tasks', { project_id: projectId }]),
  fc([
    'propose_create_task',
    { projectId, departmentId: 'dept_qa', title: 'Unauthorized task', explanation: 'x' },
  ]),
  text('I could not read the project or create tasks.'),
);
const tasksBefore = await a.workspace(`Object.keys(w.tasks).length`);
await openAlex('Instruct');
await installProbe();
await a.type(
  a.labelled(inspector, 'What should Alex Morgan do?'),
  'Review the active project and create the next task.',
);
await a.click(a.button('Start', inspector));
await waitRun((runs) => runs.at(-1)?.status === 'completed');
const restricted = await a.workspace(
  `({ steps: w.runs.at(-1).steps.map(s => s.status), tasks: Object.keys(w.tasks).length })`,
);
const lastToolResult = seen
  .filter((request) => request.body?.contents)
  .at(-1)
  .body.contents.at(-1).parts;
check(
  // Phase 2.4: the change is refused before the pipeline (it needs a plan step,
  // and a tool Alex no longer has cannot be in his plan) instead of denied by it.
  'with reads and task creation revoked: reads refused, the proposal refused, nothing created',
  JSON.stringify(restricted.steps) === JSON.stringify(['refused', 'refused', 'refused']) &&
    restricted.tasks === tasksBefore,
);
check(
  'the model is told only "not available" / "refused", not what exists',
  JSON.stringify(lastToolResult).includes('refused') &&
    !seen
      .slice(-3)
      .some((request) => JSON.stringify(request.body).includes('Design the new homepage')),
);
await shoot('run-restricted-1440');

// ── 11. Removing the key stops runs with an explicit reason ─────────────────
await a.go('/settings?tab=ai');
await page.waitFor(`document.body.innerText.includes('Configured')`);
await a.click(a.button('Remove key'));
await page.waitFor(`document.body.innerText.includes('No key')`);
const missing = await page.evaluate(`(async () => {
  const { agentRuntime } = await import('/src/app/agentRuntime.ts');
  const result = await agentRuntime.start('emp_alex_morgan', 'Anything.');
  return result.ok ? result.run.error?.code : result.error.code;
})()`);
check(
  'without a key, a run fails as "missing credential" before any model call',
  missing === 'missing_credential',
);

// ── 12. The key is nowhere in the browser ──────────────────────────────────
const everywhere = await page.evaluate(`(async () => {
  const dump = (store) => new Promise((resolve) => {
    const open = indexedDB.open('project-hq');
    open.onsuccess = () => { const req = open.result.transaction(store).objectStore(store).getAll(); req.onsuccess = () => { resolve(JSON.stringify(req.result)); open.result.close(); }; };
  });
  // Phase 2.3: the run store too.
  return [await dump('workspace'), await dump('runs'), await dump('backups'), JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), document.documentElement.outerHTML].join('|');
})()`);
check(
  'the API key is in no IndexedDB record, run, backup, local/session storage or page',
  !everywhere.includes(KEY),
);
const exported = await page.evaluate(
  `(async () => { const { workspaceLifecycle } = await import('/src/commands/index.ts'); const r = await workspaceLifecycle.exportWorkspace(); return r.ok ? r.value.contents : ''; })()`,
);
check(
  'the workspace export contains runs but no key',
  exported.includes('"runs"') && !exported.includes(KEY),
);

// ── 13. Housekeeping ─────────────────────────────────────────────────────
await a.viewport(390);
await openAlex('Instruct');
await shoot('run-panel-390');
await a.viewport(1440);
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
writeFileSync(
  join(outDir, 'upstream-requests.json'),
  JSON.stringify(
    seen.map((request) => ({ url: request.url, keyHeaderPresent: request.key === KEY })),
    null,
    2,
  ),
);
page.close();
fake.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
