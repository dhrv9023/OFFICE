// Phase 2.2 browser verification: TWO REAL TABS of one Chrome profile (shared
// IndexedDB, Web Locks and BroadcastChannel), the real provider service, and a
// scripted OpenAI-compatible model served by this script on 127.0.0.1:8899 and
// added through the app's "Model connections" settings. Crashes are real
// renderer crashes (CDP Page.crash).
//
// Usage: node scripts/browser/phase-2-2.mjs <origin> <cdpPort> <outDir>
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
    if (next === 'down') {
      // The model endpoint is unreachable behind the provider service (scenario 9).
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Service unavailable' } }));
      onChat?.();
      return;
    }
    const response = typeof next === 'function' ? next(request) : next;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(response));
    onChat?.();
  });
});
await new Promise((resolve) => fake.listen(8899, '127.0.0.1', resolve));

/* ───────── Tabs ───────── */
const openTab = async (path = '/') => {
  const target = await (
    await fetch(`http://127.0.0.1:${cdpPort}/json/new?${encodeURIComponent(origin + path)}`, {
      method: 'PUT',
    })
  ).json();
  const page = await connect(target.webSocketDebuggerUrl);
  const a = app(page, origin, outDir);
  await a.viewport(1280);
  await page.waitFor(
    `document.querySelector('main') && !document.body.innerText.includes('Loading')`,
    20000,
  );
  await sleep(800);
  return { page, a, id: target.id, crashed: false };
};
const crash = async (tab) => {
  tab.crashed = true;
  // A crashed renderer never answers the command, so don't wait for a reply.
  await Promise.race([tab.page.send('Page.crash').catch(() => undefined), sleep(1500)]);
  await sleep(500);
};
const inApp = (tab, body) =>
  tab.page.evaluate(`(async () => {
    const { commands } = await import('/src/commands/index.ts');
    const { USER_ACTOR: me } = await import('/src/domain/types/actor.ts');
    const { getWorkspace } = await import('/src/stores/workspace.ts');
    const { getRuns } = await import('/src/stores/runs.ts');
    const { defaultGrants } = await import('/src/domain/rules/access.ts');
    const { agentRuntime } = await import('/src/app/agentRuntime.ts');
    const ok = (r) => { if (!r.ok) throw new Error(r.error.message); return r.value; };
    ${body}
  })()`);
const ws = (tab, expression) => tab.a.workspace(expression);
const until = async (tab, expression, timeout = 15000) => {
  // Polls the awaited value (waitFor would treat a pending promise as truthy).
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await tab.page
      .evaluate(
        `(async () => { const { getWorkspace } = await import('/src/stores/workspace.ts'); const { getRuns } = await import('/src/stores/runs.ts'); const w = { ...getWorkspace(), runs: getRuns() }; return Boolean(${expression}); })()`,
      )
      .catch(() => false);
    if (value) return;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${expression}`);
    await sleep(150);
  }
};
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

// The initial blank target is closed; we work with our own tabs.
const first = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
let A = await openTab('/');
for (const target of first)
  if (target.type === 'page') await fetch(`http://127.0.0.1:${cdpPort}/json/close/${target.id}`);
await A.page.evaluate(`localStorage.setItem('project-hq:office-intro-seen', 'true')`);

// ── 0. A company, and a model connection added through the settings UI ───────
await inApp(
  A,
  `
  const site = ok(commands.createProject(me, { name: 'Website relaunch' }));
  ok(commands.updateProject(me, { projectId: site.id, patch: { status: 'active' } }));
  ok(commands.createTask(me, { projectId: site.id, departmentId: 'dept_design', title: 'Design the new homepage', assigneeId: 'emp_sarah_chen' }));
  ok(commands.updateAccessProfile(me, { employeeId: 'emp_alex_morgan', status: 'active',
    grants: defaultGrants({ departmentId: 'dept_management' }).map(g => g.permission === 'task.create' ? { ...g, requiresApproval: true } : g) }));
`,
);
await A.a.go('/settings?tab=ai');
await A.page.waitFor(`document.body.innerText.includes('Model connections')`);
await A.a.type(A.a.labelled('document', 'Name'), 'Fake model');
await A.a.type(A.a.labelled('document', 'Base URL'), 'http://127.0.0.1:8899/v1');
await A.a.click(A.a.button('Save connection'));
await A.page.waitFor(`document.body.innerText.includes('http://127.0.0.1:8899/v1')`);
await A.a.click(
  `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Test' && b.closest('li')?.textContent.includes('Fake model'))`,
);
await A.page.waitFor(`document.body.innerText.includes('Connected to Fake model')`);
check(
  'a model connection (any OpenAI-compatible endpoint) is added and tested from Settings',
  true,
);
await shoot(A, 'connections-1280');
await inApp(
  A,
  `ok(commands.updateAgentConfig(me, { employeeId: 'emp_alex_morgan', patch: { provider: 'oai-fake-model', model: 'fake-model' } }));`,
);

// ── 1. A second tab sees changes without reloading ───────────────────────────
let B = await openTab('/projects');
await inApp(A, `ok(commands.createProject(me, { name: 'Seen in both tabs' }));`);
await until(B, `Object.values(w.projects).some(p => p.name === 'Seen in both tabs')`);
check(
  'a change saved in tab A appears in tab B without a reload (BroadcastChannel + disk sync)',
  true,
);

// ── 2–3. Start in A; B observes; approve in B; exactly one resume ────────────
const projectId = await ws(
  A,
  `Object.values(w.projects).find(p => p.name === 'Website relaunch').id`,
);
let mark = chats.length;
queue.push(
  reply('', [['list_projects', {}]]),
  reply('', [
    ...planCalls('propose_create_task'),
    [
      'propose_create_task',
      {
        projectId,
        departmentId: 'dept_frontend',
        title: 'Build the homepage',
        explanation: 'Design is underway.',
      },
    ],
  ]),
  (request) => {
    const last = request.messages.at(-1);
    return reply(
      JSON.parse(last.content).status === 'succeeded' ? 'Created after approval.' : 'Not created.',
    );
  },
);
const startedA = await inApp(
  A,
  `const r = await agentRuntime.start('emp_alex_morgan', 'Plan the next step.'); return r.ok ? r.run.status : r.error.code;`,
);
check('tab A starts a run, which waits for approval', startedA === 'waiting_for_approval');
await until(B, `w.runs.at(-1)?.status === 'waiting_for_approval'`);
const secondStart = await inApp(
  B,
  `const r = await agentRuntime.start('emp_alex_morgan', 'Also plan.'); return r.ok ? 'started' : r.error.code;`,
);
check('tab B cannot start a second run for the same employee', secondStart === 'run_conflict');

await B.a.go('/approvals');
await B.page.waitFor(`document.body.innerText.includes('Build the homepage')`);
await B.a.click(
  `[...document.querySelectorAll('button')].find(b => b.textContent.startsWith('Approve') && b.closest('li')?.textContent.includes('Build the homepage'))`,
);
await sleep(400);
await B.a.click(B.a.button('Approve and apply', B.a.dialog('Approve this request?')));
// Extra wake-ups in both tabs: repeated "resume events" must not resume twice.
for (let i = 0; i < 3; i++) {
  await A.page.evaluate(
    `(async () => { const { workspaceLifecycle } = await import('/src/commands/index.ts'); await workspaceLifecycle.syncFromDisk(); })()`,
  );
  await B.page.evaluate(
    `(async () => { const { workspaceLifecycle } = await import('/src/commands/index.ts'); await workspaceLifecycle.syncFromDisk(); })()`,
  );
}
await until(A, `w.runs.at(-1)?.status === 'completed'`);
await until(B, `w.runs.at(-1)?.status === 'completed'`);
await sleep(1500);
const afterApproval = await ws(
  B,
  `({ tasks: Object.values(w.tasks).filter(t => t.title === 'Build the homepage').length, result: w.runs.at(-1).result })`,
);
check(
  'approved in tab B, the run resumed exactly once across both tabs (3 model calls in all)',
  chatsSince(mark) === 3,
);
check(
  'the task exists exactly once and both tabs show the completed run',
  afterApproval.tasks === 1 && afterApproval.result === 'Created after approval.',
);

// ── 4. Both tabs start the same employee at the same moment ─────────────────
mark = chats.length;
queue.push(reply('Quick answer.'));
const race = await Promise.all([
  inApp(
    A,
    `const r = await agentRuntime.start('emp_alex_morgan', 'Race from A.'); return r.ok ? r.run.status : r.error.code;`,
  ),
  inApp(
    B,
    `const r = await agentRuntime.start('emp_alex_morgan', 'Race from B.'); return r.ok ? r.run.status : r.error.code;`,
  ),
]);
await sleep(1000);
check(
  'two tabs starting the same employee at once: one run, one refusal',
  race.filter((outcome) => outcome === 'completed').length === 1 &&
    race.filter((outcome) => outcome === 'run_conflict').length === 1 &&
    chatsSince(mark) === 1,
);

// ── 5. Cancel from tab B while tab A is executing ────────────────────────────
queue.push('hang');
void inApp(A, `agentRuntime.start('emp_alex_morgan', 'Think for a long time.'); return true;`);
await until(
  B,
  `w.runs.at(-1)?.status === 'running' && w.runs.at(-1)?.instruction === 'Think for a long time.'`,
);
await B.a.go('/approvals?tab=runs');
await B.page.waitFor(`document.body.innerText.includes('In another tab')`);
check('tab B shows that the run is executing in another tab', true);
await shoot(B, 'run-in-another-tab-1280');
const forwarded = await inApp(
  B,
  `const r = await agentRuntime.cancel(getRuns().at(-1).id); return r.ok && r.forwarded === true;`,
);
await until(A, `w.runs.at(-1)?.status === 'cancelled'`);
await until(B, `w.runs.at(-1)?.status === 'cancelled'`);
check(
  'a cancel from tab B is forwarded to tab A, which stops the run; both show it cancelled',
  forwarded,
);

// ── 6. The owner tab crashes during a provider request ──────────────────────
mark = chats.length;
queue.push(reply('', [['list_projects', {}]]), 'hang');
void inApp(A, `agentRuntime.start('emp_alex_morgan', 'Crash during the call.'); return true;`);
await until(
  B,
  `w.runs.at(-1)?.instruction === 'Crash during the call.' && w.runs.at(-1)?.status === 'running' && w.runs.at(-1)?.steps.length > 0`,
);
await sleep(500);
await crash(A);
await until(B, `w.runs.at(-1)?.status === 'failed'`, 20000);
const takeover = await ws(
  B,
  `({ code: w.runs.at(-1).error.code, steps: w.runs.at(-1).steps.length })`,
);
check(
  'tab A crashed mid-call: tab B took over and closed the run as interrupted (no re-run)',
  takeover.code === 'interrupted' && chatsSince(mark) === 2,
);

// ── 7. The owner crashes right after the model answered (response maybe unsaved) ─
A = await openTab('/');
mark = chats.length;
// Phase 2.4: creating a task always waits for the founder now, so the change at
// stake is a task edit, which applies at once (not under the approval floor).
const crashTask = await ws(
  B,
  `Object.values(w.tasks).find(t => t.title === 'Design the new homepage').id`,
);
queue.push(
  reply('', [
    ...planCalls('propose_update_task'),
    [
      'propose_update_task',
      { taskId: crashTask, description: 'Crash-window edit', explanation: 'Testing.' },
    ],
  ]),
);
// Allow the proposal straight away (no approval) so the business action is at stake.
await inApp(
  B,
  `ok(commands.updateAccessProfile(me, { employeeId: 'emp_alex_morgan', grants: defaultGrants({ departmentId: 'dept_management' }) }));`,
);
await sleep(800);
onChat = () => {
  onChat = null;
  void crash(A);
};
let startedInA = 'pending';
void inApp(
  A,
  `const r = await agentRuntime.start('emp_alex_morgan', 'Crash after the answer.'); return r.ok ? r.run.status : r.error.code + ': ' + r.error.message;`,
)
  .then((value) => (startedInA = String(value)))
  .catch((error) => (startedInA = `no answer (${String(error).slice(0, 80)})`));
try {
  await until(
    B,
    `w.runs.at(-1)?.instruction === 'Crash after the answer.' && ['failed', 'completed'].includes(w.runs.at(-1)?.status)`,
    20000,
  );
} catch (error) {
  console.log(
    '  DIAGNOSTIC start in A:',
    startedInA,
    '| model requests since mark:',
    chatsSince(mark),
  );
  console.log(
    '  DIAGNOSTIC B runs:',
    JSON.stringify(
      await ws(
        B,
        `w.runs.slice(-2).map(r => ({ i: r.instruction, s: r.status, e: r.error?.code ?? null, steps: r.steps.length }))`,
      ),
    ),
  );
  throw error;
}
await sleep(1000);
const window = await ws(
  B,
  `({
  status: w.runs.at(-1).status,
  code: w.runs.at(-1).error?.code ?? null,
  edited: Object.values(w.tasks).filter(t => t.description === 'Crash-window edit').length,
  executions: w.executions.filter(e => e.action.type === 'updateTask' && e.status === 'succeeded' && e.action.input.patch?.description === 'Crash-window edit').length,
})`,
);
console.log('  crash window outcome:', JSON.stringify(window));
check(
  'a crash between the model’s answer and saving it leaves a consistent state: the run is closed, and the action happened at most once (with its record) or not at all',
  window.edited <= 1 &&
    window.edited === window.executions &&
    (window.status === 'failed' || window.status === 'completed'),
);
check(
  'write-ahead: the run was on disk before the model call, so the tab that took over found it and closed it as interrupted',
  window.status === 'failed' && window.code === 'interrupted',
);
check(
  'the answered-but-maybe-unsaved model call was never replayed by the tab that took over',
  chatsSince(mark) === 1,
);

// ── 8. A reload while waiting: whichever tab gets the lock resumes it, once ───
A = await openTab('/');
await inApp(
  B,
  `ok(commands.updateAccessProfile(me, { employeeId: 'emp_alex_morgan',
  grants: defaultGrants({ departmentId: 'dept_management' }).map(g => g.permission === 'task.create' ? { ...g, requiresApproval: true } : g) }));`,
);
await sleep(800);
mark = chats.length;
queue.push(
  reply('', [
    ...planCalls('propose_create_task'),
    [
      'propose_create_task',
      {
        projectId,
        departmentId: 'dept_backend',
        title: 'Load-test the API',
        explanation: 'Before launch.',
      },
    ],
  ]),
  reply('Done after the reload.'),
);
await inApp(A, `await agentRuntime.start('emp_alex_morgan', 'Plan the load test.'); return true;`);
await until(B, `w.runs.at(-1)?.status === 'waiting_for_approval'`);
await A.a.go('/'); // reload tab A
await inApp(
  B,
  `ok(commands.approveRequest(me, { approvalId: getWorkspace().approvals.find(x => x.status === 'pending').id }));`,
);
await until(B, `w.runs.at(-1)?.status === 'completed'`, 20000);
await sleep(1500);
check(
  'after a reload, an approval from the other tab resumes the run exactly once',
  chatsSince(mark) === 2 && (await ws(A, `w.runs.at(-1).result`)) === 'Done after the reload.',
);

// ── 9. Permissions still apply across tabs ──────────────────────────────────
await inApp(
  B,
  `ok(commands.updateAccessProfile(me, { employeeId: 'emp_alex_morgan',
  grants: defaultGrants({ departmentId: 'dept_management' }).filter(g => !['project.read', 'task.create'].includes(g.permission)) }));`,
);
await sleep(800);
mark = chats.length;
queue.push(
  reply('', [
    ['list_projects', {}],
    [
      'propose_create_task',
      { projectId, departmentId: 'dept_qa', title: 'Not allowed', explanation: 'x' },
    ],
  ]),
  reply('I was not allowed.'),
);
const restricted = await inApp(
  A,
  `const r = await agentRuntime.start('emp_alex_morgan', 'Try anyway.'); return r.ok ? r.run.steps.map(s => s.status) : r.error.code;`,
);
check(
  // Phase 2.4: the change is refused before the pipeline (no plan step for it).
  'a permission removed in tab B applies to a run in tab A: read refused, proposal refused',
  JSON.stringify(restricted) === JSON.stringify(['refused', 'refused']) && chatsSince(mark) === 2,
);

// ── 11. The model endpoint goes down briefly while tab A executes (scenario 9) ─
await inApp(
  B,
  `ok(commands.updateAccessProfile(me, { employeeId: 'emp_alex_morgan', grants: defaultGrants({ departmentId: 'dept_management' }) }));`,
);
await sleep(800);
mark = chats.length;
queue.push('down', reply('Back after the outage.'));
const outage = inApp(
  A,
  `const r = await agentRuntime.start('emp_alex_morgan', 'Work through an outage.'); return r.ok ? r.run.status : r.error.code;`,
);
await until(
  B,
  `w.runs.at(-1)?.instruction === 'Work through an outage.' && w.runs.at(-1)?.steps.some(s => s.name === 'provider_retry')`,
  20000,
);
const duringOutage = await inApp(
  B,
  `const r = await agentRuntime.start('emp_alex_morgan', 'Meanwhile.'); return r.ok ? 'started' : r.error.code;`,
);
await B.a.go('/approvals?tab=runs');
await B.page.waitFor(`document.body.innerText.includes('In another tab')`);
await shoot(B, 'provider-retry-in-another-tab-1280');
check(
  'during the outage tab B sees the visible retry step and cannot start a second run',
  duringOutage === 'run_conflict',
);
check(
  'after the outage the run completes once in tab A (2 model requests, one of them refused)',
  (await outage) === 'completed' && chatsSince(mark) === 2,
);
await until(B, `w.runs.at(-1)?.status === 'completed'`);

// ── 12. A third tab opens while a run is executing (scenario 5) ─────────────
mark = chats.length;
queue.push('hang');
const lateRun = inApp(
  A,
  `const r = await agentRuntime.start('emp_alex_morgan', 'Long task while a tab opens.'); return r.ok ? r.run.status : r.error.code;`,
);
await until(
  B,
  `w.runs.at(-1)?.instruction === 'Long task while a tab opens.' && w.runs.at(-1)?.status === 'running'`,
);
const C = await openTab('/approvals?tab=runs');
await sleep(2500); // C's start-up recovery has run
const inC = await ws(C, `w.runs.at(-1).status`);
check('a tab opened mid-run does NOT close the live run as interrupted', inC === 'running');
await C.page.waitFor(`document.body.innerText.includes('In another tab')`);
// The badge at every width, both themes.
for (const width of [1440, 1280, 768, 390]) {
  await C.a.viewport(width);
  await C.a.go('/approvals?tab=runs');
  await C.page.waitFor(`document.body.innerText.includes('In another tab')`);
  await shoot(C, `run-in-another-tab-${String(width)}`);
}
await C.a.viewport(1280);
await C.a.go('/approvals?tab=runs', 'light');
await C.page.waitFor(`document.body.innerText.includes('In another tab')`);
await shoot(C, 'run-in-another-tab-1280-light');
const cancelFromC = await inApp(
  C,
  `const r = await agentRuntime.cancel(getRuns().at(-1).id); return r.ok && r.forwarded === true;`,
);
await until(C, `w.runs.at(-1)?.status === 'cancelled'`);
check(
  'the new tab forwards a cancel to the owner, and every tab shows it cancelled',
  cancelFromC && (await lateRun) === 'cancelled' && chatsSince(mark) === 1,
);
C.page.close();

// ── 10. Housekeeping ────────────────────────────────────────────────────────
for (const tab of [A, B]) {
  const save = await tab.page.evaluate(
    `(async () => { const { getAppStatus } = await import('/src/stores/appStatus.ts'); return getAppStatus().save.state; })()`,
  );
  check(`no failed save in the open tab (${tab === A ? 'A' : 'B'})`, save !== 'error');
}
const errors = [...A.page.errors, ...B.page.errors];
check('no console errors in the open tabs', errors.length === 0);
check('no horizontal overflow', overflowed.length === 0);
[...new Set(errors)].slice(0, 10).forEach((error) => console.log(`  ${error.slice(0, 300)}`));
writeFileSync(
  join(outDir, 'checks.txt'),
  `${results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.label}`).join('\n')}\n`,
);
A.page.close();
B.page.close();
fake.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
