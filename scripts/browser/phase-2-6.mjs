// Phase 2.6 browser verification: operational reliability in REAL Chrome tabs of
// one profile (shared IndexedDB, Web Locks, BroadcastChannel), the real provider
// service, and a scripted OpenAI-compatible model on 127.0.0.1:8899 added
// through Settings. Checks what the founder sees (Runs, run detail, Approvals,
// the office scene itself) against what the records say.
//
// Usage: node scripts/browser/phase-2-6.mjs <origin> <cdpPort> <outDir>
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
    if (next === 'garbage') {
      // A broken provider response, after the run already changed something.
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html>upstream proxy error</html>');
      return;
    }
    const response = typeof next === 'function' ? next(request) : next;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(response));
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
  return { page, a, id: target.id };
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
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await tab.page
      .evaluate(
        `(async () => { const { getWorkspace } = await import('/src/stores/workspace.ts'); const { getRuns } = await import('/src/stores/runs.ts'); const w = { ...getWorkspace(), runs: getRuns() }; return Boolean(${expression}); })()`,
      )
      .catch(() => false);
    if (value) return;
    if (Date.now() > deadline) {
      // R1.1 diagnostics: what each open tab saw, saved and ran.
      // Tabs declared later in the script are not readable yet: guard each one.
      const tabOrNull = (get) => {
        try {
          return get();
        } catch {
          return null;
        }
      };
      for (const [label, other] of [
        ['A', tabOrNull(() => A)],
        ['B', tabOrNull(() => B)],
        ['C', tabOrNull(() => C)],
      ]) {
        if (!other) continue;
        const seen = await other.page
          .evaluate(
            `(async () => { const { getRuns } = await import('/src/stores/runs.ts'); const { getAppStatus } = await import('/src/stores/appStatus.ts');
              const { getWorkspace } = await import('/src/stores/workspace.ts'); const st = getAppStatus(); const w = getWorkspace();
              const role = await import('/src/app/workforce.ts').then((m) => m.workforceLeadership?.status().role).catch(() => null);
              const run = getRuns().at(-1);
              const q = navigator.locks ? await navigator.locks.query() : { held: [], pending: [] };
              const agentLocks = { held: q.held.filter((l) => l.name.startsWith('project-hq:agent:')).map((l) => l.name.slice(17)),
                pending: q.pending.filter((l) => l.name.startsWith('project-hq:agent:')).map((l) => l.name.slice(17)) };
              return JSON.stringify({ visibility: document.visibilityState, role, save: [st.save.state, st.save.kind ?? '', st.runSave.state],
                lastRun: run ? [run.status, run.error?.code ?? null, run.steps.slice(-3).map((s) => s.kind + ':' + s.status)] : null,
                lastApproval: w.approvals.at(-1) ? [w.approvals.at(-1).status, w.approvals.at(-1).decisionNote ?? null] : null, agentLocks }); })()`,
          )
          .catch((error) => `? ${String(error).slice(0, 150)}`);
        console.log(`  tab ${label} at timeout: ${seen}`);
      }
      throw new Error(`Timed out waiting for: ${expression}`);
    }
    await sleep(150);
  }
};
const text = (tab) => tab.page.evaluate('document.body.innerText');
const shoot = async (tab, name) => {
  const result = await tab.a.shoot(name);
  if (result.overflow) overflowed.push(name);
  console.log(`  shot ${name}${result.overflow ? '  !! overflow' : ''}`);
};
const plan = (tool) => [
  [
    'submit_plan',
    { objective: 'Do the assignment.', steps: [{ id: 's1', title: 'Do it', tools: [tool] }] },
  ],
  ['begin_step', { step_id: 's1' }],
];
const createTask = (projectId, title) => [
  'propose_create_task',
  {
    projectId,
    departmentId: 'dept_management',
    title,
    assigneeId: 'emp_alex_morgan',
    explanation: 'Needed for the launch.',
  },
];
const tasksTitled = (tab, title) =>
  ws(tab, `Object.values(w.tasks).filter(t => t.title === ${JSON.stringify(title)}).length`);
const approveInUi = async (tab, title) => {
  await tab.a.go('/approvals');
  await tab.page.waitFor(`document.body.innerText.includes(${JSON.stringify(title)})`);
  await tab.a.click(
    `[...document.querySelectorAll('button')].find(b => b.textContent.startsWith('Approve') && b.closest('li')?.textContent.includes(${JSON.stringify(title)}))`,
  );
  await sleep(400);
  await tab.a.click(tab.a.button('Approve and apply', tab.a.dialog('Approve this request?')));
  await sleep(600);
};

const first = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const A = await openTab('/');
for (const target of first)
  if (target.type === 'page') await fetch(`http://127.0.0.1:${cdpPort}/json/close/${target.id}`);
await A.page.evaluate(`localStorage.setItem('project-hq:office-intro-seen', 'true')`);

// ── 0. A company, two AI employees, and a model connection added in Settings ─
await inApp(
  A,
  `
  const site = ok(commands.createProject(me, { name: 'Website relaunch' }));
  ok(commands.updateProject(me, { projectId: site.id, patch: { status: 'active' } }));
  ok(commands.updateAccessProfile(me, { employeeId: 'emp_alex_morgan', status: 'active', grants: defaultGrants({ departmentId: 'dept_management' }) }));
  ok(commands.updateAccessProfile(me, { employeeId: 'emp_sarah_chen', status: 'active', grants: defaultGrants({ departmentId: 'dept_design' }) }));
  ok(commands.createTask(me, { projectId: site.id, departmentId: 'dept_management', title: 'Review the launch copy', assigneeId: 'emp_alex_morgan' }));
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
  `for (const id of ['emp_alex_morgan', 'emp_sarah_chen'])
     ok(commands.updateAgentConfig(me, { employeeId: id, patch: { provider: 'oai-fake-model', model: 'fake-model' } }));`,
);
const projectId = await ws(
  A,
  `Object.values(w.projects).find(p => p.name === 'Website relaunch').id`,
);

// ── 1. Budgets: an older, too-low limit is shown, and fixed only by the founder ─
await inApp(
  A,
  `ok(commands.updateAgentConfig(me, { employeeId: 'emp_alex_morgan', patch: { maxIterations: 8, maxTokens: 50000, timeoutMs: 120000 } }));`,
);
check(
  'a new employee gets the recommended limits (24 turns, 200,000 tokens, 5 min)',
  (await ws(
    A,
    `[w.agentConfigs.emp_sarah_chen.maxIterations, w.agentConfigs.emp_sarah_chen.maxTokens, w.agentConfigs.emp_sarah_chen.timeoutMs].join()`,
  )) === '24,200000,300000',
);
await A.a.go('/office');
await A.page.waitFor('window.__projectHqOffice?.state()', 20000);
await A.a.openProfile('Alex Morgan', 'Settings'); // R5: AI configuration is in Settings
await A.a.click(A.a.button('Configure AI'));
await A.page.waitFor(`document.body.innerText.includes('Below the recommended')`);
check(
  'the configuration shows that limits are below the recommended values, with the evidence',
  (await text(A)).includes('needed 19 turns, 94,242 tokens and 110 seconds'),
);
await A.a.type(
  A.a.labelled('document', 'Primary objective'),
  'Keep the website relaunch on schedule',
);
await A.a.type(
  A.a.labelled('document', 'Responsibilities'),
  'Review launch tasks\nPropose missing work',
);
await A.a.type(A.a.labelled('document', 'Working style'), 'Start every report with LAUNCH STATUS.');
await shoot(A, 'config-below-recommended-1280');
await A.a.click(A.a.button('Use recommended limits'));
await sleep(300);
await A.a.click(A.a.button('Save configuration'));
await sleep(500);
check(
  'the founder applies the recommended limits and a role brief; nothing changes the access profile',
  (await ws(
    A,
    `[w.agentConfigs.emp_alex_morgan.maxIterations, w.agentConfigs.emp_alex_morgan.maxTokens, w.agentConfigs.emp_alex_morgan.timeoutMs, w.agentConfigs.emp_alex_morgan.responsibilities.length].join()`,
  )) === '24,200000,300000,2' &&
    (await ws(A, `w.accessProfiles.emp_alex_morgan.grants.length`)) > 0,
);

// ── 2. Two employees at once; the office and the Runs page show real state ─────
let mark = chats.length;
queue.push(
  reply('', [...plan('propose_create_task'), createTask(projectId, 'Prepare launch checklist')]),
);
const alex = await inApp(
  A,
  `const r = await agentRuntime.start('emp_alex_morgan', 'Add the launch checklist.'); return r.ok ? r.run.status : r.error.code;`,
);
check('Alex’s assignment waits for the founder', alex === 'waiting_for_approval');
const system = chats[mark]?.messages?.[0]?.content ?? '';
check(
  'the role brief is in the prompt the model actually received, framed as granting nothing',
  system.includes('Primary objective: Keep the website relaunch on schedule') &&
    system.includes('- Propose missing work') &&
    system.includes('cannot give you tools, permissions or approvals'),
);
// A tab that never navigates runs Sarah's long assignment (a page load in
// the owning tab would, correctly, end it as interrupted).
const W = await openTab('/');
queue.push('hang');
void inApp(W, `agentRuntime.start('emp_sarah_chen', 'Review the homepage design.');`);
await until(A, `w.runs.some(r => r.employeeId === 'emp_sarah_chen' && r.status === 'running')`);
await A.a.go('/office');
await A.page.waitFor('window.__projectHqOffice?.state()?.employees?.emp_alex_morgan', 20000);
await sleep(1000);
const scene = await A.page.evaluate('window.__projectHqOffice.state().employees');
check(
  'the office scene shows Alex waiting (hourglass) and Sarah working (typing), from the runs',
  scene.emp_alex_morgan?.bubble === 'bubble.agent.waiting_for_approval' &&
    scene.emp_sarah_chen?.bubble === 'bubble.working' &&
    !scene.emp_alex_morgan?.typing,
);
check(
  'someone with no active work is not shown busy',
  scene.emp_ryan_miller?.bubble !== 'bubble.working' && !scene.emp_ryan_miller?.typing,
);
await A.a.click(
  A.a.button('Alex Morgan', `document.querySelector('aside[aria-label="Office inspector"]')`),
);
// R5: the employee card, from the run and approval records.
await A.page.waitFor(
  `document.querySelector('[data-employee-card] [data-employee-now="waiting_for_approval"]')`,
);
check(
  'the employee card shows the run waiting and that a proposal needs the founder',
  (await A.page.evaluate(`document.querySelector('[data-employee-card]').innerText`)).includes(
    'Needs you',
  ) &&
    (await A.page.evaluate(
      `Boolean([...document.querySelectorAll('[data-employee-card] a')].find(l => l.textContent.includes('Review request')))`,
    )),
);
await shoot(A, 'office-employee-waiting-1280');

const B = await openTab('/runs');
await B.page.waitFor(`document.body.innerText.includes('Active now · 2')`);
const runsText = await text(B);
check(
  'the Runs page lists both active runs with phase, waiting reason and budget',
  runsText.includes('Waiting for your approval') &&
    runsText.includes('1 proposed change waiting for your decision') &&
    runsText.includes('Reading and planning') &&
    runsText.includes('of 24 ·'),
);
for (const width of [1440, 1280, 768, 390]) {
  await B.a.viewport(width);
  for (const theme of ['dark', 'light']) {
    await B.a.go('/runs', theme);
    await B.page.waitFor(`document.body.innerText.includes('Active now · 2')`);
    await shoot(B, `runs-active-${String(width)}-${theme}`);
  }
}
await B.a.viewport(1280);

// ── 3. Approval preview; the target changes; the stale request is refused ─────
await B.a.go('/approvals');
await B.page.waitFor(`document.body.innerText.includes('Before you decide')`);
check(
  'the request shows that approving now would apply',
  (await text(B)).includes('It applies: unchanged since the request'),
);
await shoot(B, 'approval-preview-applies-1280');
queue.push(reply('Created the checklist after approval.'));
await approveInUi(B, 'Prepare launch checklist');
await until(A, `w.runs.find(r => r.employeeId === 'emp_alex_morgan')?.status === 'completed'`);
check(
  'approved in tab B, the action executes exactly once in the run owned by tab A',
  (await tasksTitled(A, 'Prepare launch checklist')) === 1 &&
    (await ws(
      A,
      `w.executions.filter(e => e.summary.includes('Prepare launch checklist') && e.status === 'succeeded').length`,
    )) === 1,
);

// A proposal on an existing task; the founder edits that task before deciding.
const reviewTask = await ws(
  A,
  `Object.values(w.tasks).find(t => t.title === 'Review the launch copy').id`,
);
queue.push(
  reply('', [
    ...plan('propose_change_task_status'),
    [
      'propose_change_task_status',
      {
        taskId: reviewTask,
        status: 'cancelled',
        explanation: 'The copy review is no longer needed.',
      },
    ],
  ]),
);
await inApp(A, `await agentRuntime.start('emp_alex_morgan', 'Close the copy review.');`);
await until(A, `w.runs.at(-1).status === 'waiting_for_approval'`);
await B.a.go('/approvals');
await B.page.waitFor(`document.body.innerText.includes('Review the launch copy')`);
await inApp(
  A,
  `ok(commands.updateTask(me, { taskId: ${JSON.stringify(reviewTask)}, patch: { title: 'Review the launch copy (v2)' } }));`,
);
await B.page.waitFor(`document.body.innerText.includes('changed after the request was made')`);
check('after the target changes, the preview says approving marks it out of date', true);
await shoot(B, 'approval-preview-stale-1280');
queue.push(reply('The request was out of date.'));
await approveInUi(B, 'Review the launch copy');
await until(A, `w.runs.at(-1).status === 'completed'`);
check(
  'the stale approval applies nothing (the task is not cancelled), decided in the other tab',
  (await ws(A, `w.tasks[${JSON.stringify(reviewTask)}].status`)) === 'todo' &&
    (await ws(A, `w.approvals.at(-1).status`)) === 'stale',
);

// ── 4. Cancel from another tab; the run explains it and can be continued ──────
const sarahRun = await ws(A, `w.runs.find(r => r.employeeId === 'emp_sarah_chen').id`);
const cancelled = await inApp(
  B,
  `const r = await agentRuntime.cancel(${JSON.stringify(sarahRun)}); return r.ok && r.forwarded === true;`,
);
await until(A, `w.runs.find(r => r.id === ${JSON.stringify(sarahRun)}).status === 'cancelled'`);
await B.a.go(`/runs/${sarahRun}`);
await B.page.waitFor(`document.body.innerText.includes('Why it stopped')`);
check(
  'a cancel from tab B reaches the owner; the run shows "Stopped by you" and a safe continue',
  cancelled &&
    (await text(B)).includes('Stopped by you') &&
    (await text(B)).includes('Continue assignment'),
);

// ── 5. Provider failure right after an approved change; continue; no duplicate ─
queue.push(
  reply('', [...plan('propose_create_task'), createTask(projectId, 'Write release notes')]),
  'garbage',
);
await inApp(A, `await agentRuntime.start('emp_alex_morgan', 'Add release notes.');`);
await until(A, `w.runs.at(-1).status === 'waiting_for_approval'`);
await approveInUi(B, 'Write release notes');
await until(A, `w.runs.at(-1).status === 'failed'`);
const failedRun = await ws(A, `w.runs.at(-1).id`);
check(
  'the task was created once, then the provider failed: the run failed with invalid_response',
  (await tasksTitled(A, 'Write release notes')) === 1 &&
    (await ws(A, `w.runs.at(-1).error.code`)) === 'invalid_response',
);
const createdId = await ws(
  A,
  `Object.values(w.tasks).find(t => t.title === 'Write release notes').id`,
);
await B.a.go(`/runs/${failedRun}`);
await B.page.waitFor(`document.body.innerText.includes('Why it stopped')`);
const detail = await text(B);
check(
  'the run detail explains it: category, what is already done (with the task ID), safe to continue',
  detail.includes('Invalid model response') &&
    detail.includes(createdId) &&
    detail.includes('Is continuing safe?') &&
    detail.includes('What the employee said') &&
    detail.includes('What the system executed'),
);
for (const width of [1440, 1280, 768, 390]) {
  await B.a.viewport(width);
  for (const theme of ['dark', 'light']) {
    await B.a.go(`/runs/${failedRun}`, theme);
    await B.page.waitFor(`document.body.innerText.includes('Why it stopped')`);
    await shoot(B, `run-detail-failed-${String(width)}-${theme}`);
  }
}
await B.a.viewport(1280);
mark = chats.length;
queue.push(
  reply('', [...plan('propose_create_task'), createTask(projectId, 'Write release notes')]),
  reply('Release notes were already there.'),
);
await B.a.go(`/runs/${failedRun}`);
await B.page.waitFor(`document.body.innerText.includes('Continue assignment')`);
await B.a.click(B.a.button('Continue assignment'));
await until(
  A,
  `w.runs.some(r => r.continuesRunId === ${JSON.stringify(failedRun)} && r.status === 'completed')`,
  20000,
);
const continued = await ws(
  A,
  `w.runs.find(r => r.continuesRunId === ${JSON.stringify(failedRun)})`,
);
check(
  'continuing refuses the repeat: still exactly one task, no new approval, told what was done',
  (await tasksTitled(A, 'Write release notes')) === 1 &&
    (await ws(A, `w.approvals.filter(a => a.status === 'pending').length`)) === 0 &&
    continued.steps.some((s) => s.outcome.includes('Already done in the earlier attempt')) &&
    (chats[mark]?.messages ?? []).some(
      (m) => typeof m.content === 'string' && m.content.includes('Already done and confirmed'),
    ),
);
const again = await inApp(
  B,
  `const r = await agentRuntime.continueRun(${JSON.stringify(failedRun)}); return r.ok && r.repeated === true;`,
);
check('asking to continue again returns the same continuation (never a second run)', again);

// ── 6. The same run in two tabs stays consistent ──────────────────────────────
await A.a.go(`/runs/${continued.id}`);
await B.a.go(`/runs/${continued.id}`);
await A.page.waitFor(`document.querySelector('[aria-label="Steps"]')`);
await B.page.waitFor(`document.querySelector('[aria-label="Steps"]')`);
check(
  'the same run shows the same status and steps in both tabs',
  (await A.page.evaluate(`document.querySelector('[aria-label="Steps"]')?.innerText`)) ===
    (await B.page.evaluate(`document.querySelector('[aria-label="Steps"]')?.innerText`)),
);

// ── 7. Lost permission before approval: preview warns, approval is refused ─────
queue.push(
  reply('', [...plan('propose_create_task'), createTask(projectId, 'Plan the press kit')]),
);
await inApp(A, `await agentRuntime.start('emp_alex_morgan', 'Add the press kit task.');`);
await until(A, `w.runs.at(-1).status === 'waiting_for_approval'`);
await inApp(
  A,
  `ok(commands.updateAccessProfile(me, { employeeId: 'emp_alex_morgan', grants: getWorkspace().accessProfiles.emp_alex_morgan.grants.filter(g => g.permission !== 'task.create') }));`,
);
await B.a.go('/approvals');
await B.page.waitFor(`document.body.innerText.includes('Approving cannot override this')`);
check(
  'the preview says the employee no longer holds the permission, and approval cannot override it',
  true,
);
queue.push(reply('It was refused.'));
await approveInUi(B, 'Plan the press kit');
await until(A, `w.runs.at(-1).status === 'completed'`);
check(
  'the approval was refused as out of date and created nothing',
  (await tasksTitled(A, 'Plan the press kit')) === 0,
);
await inApp(
  A,
  `ok(commands.updateAccessProfile(me, { employeeId: 'emp_alex_morgan', grants: defaultGrants({ departmentId: 'dept_management' }) }));`,
);

// ── 8. An empty provider reply is re-asked, not taken as an answer ─────────────
queue.push(reply(''), reply('All checked.'));
await inApp(A, `await agentRuntime.start('emp_alex_morgan', 'Check the launch.');`);
await until(A, `w.runs.at(-1).status === 'completed'`);
check(
  'an empty reply is recorded and re-asked; the run then completes with the real answer',
  (await ws(A, `w.runs.at(-1).steps.some(s => s.name === 'empty_reply')`)) &&
    (await ws(A, `w.runs.at(-1).result`)) === 'All checked.',
);

// ── 9. Budget exhausted: stops cleanly, keeps everything, says so ─────────────
await inApp(
  A,
  `ok(commands.updateAgentConfig(me, { employeeId: 'emp_alex_morgan', patch: { maxIterations: 2 } }));`,
);
queue.push(reply('', [['list_projects', {}]]), reply('', [['list_projects', {}]]));
await inApp(A, `await agentRuntime.start('emp_alex_morgan', 'Read everything.');`);
await until(A, `w.runs.at(-1).status === 'failed'`);
const budgetRun = await ws(A, `w.runs.at(-1).id`);
await B.a.go(`/runs/${budgetRun}`);
await B.page.waitFor(`document.body.innerText.includes('Budget exhausted')`);
check(
  'reaching the turn limit stops the run with "Budget exhausted", 0 turns left, history kept',
  (await text(B)).includes('2 of 2 · 0 left') && (await ws(A, `w.runs.at(-1).steps.length`)) >= 2,
);
await shoot(B, 'run-budget-exhausted-1280');
await inApp(
  A,
  `ok(commands.updateAgentConfig(me, { employeeId: 'emp_alex_morgan', patch: { maxIterations: 24 } }));`,
);

// ── 10. A reload during execution: the run is closed as interrupted, explained ─
queue.push('hang');
void inApp(A, `agentRuntime.start('emp_alex_morgan', 'Long review.');`);
await until(
  B,
  `w.runs.at(-1).instruction === 'Long review.' && w.runs.at(-1).status === 'running'`,
);
await A.page.send('Page.reload');
await sleep(4000);
await until(
  B,
  `w.runs.at(-1).instruction === 'Long review.' && w.runs.at(-1).status !== 'running'`,
  20000,
);
const interrupted = await ws(B, `w.runs.at(-1)`);
await B.a.go(`/runs/${interrupted.id}`);
await B.page.waitFor(`document.body.innerText.includes('Why it stopped')`);
check(
  'a run whose tab reloaded mid-call is closed as interrupted and offers a safe continue',
  interrupted.error?.code === 'interrupted' && (await text(B)).includes('Interrupted'),
);

// ── 11. Close the browser tabs and reopen: the history is all there ──────────
const runCount = await ws(B, `w.runs.length`);
const C = await openTab('/runs');
await C.page.waitFor(`document.body.innerText.includes('History')`);
check(
  'a fresh tab reads the same run history from IndexedDB',
  (await ws(C, `w.runs.length`)) === runCount &&
    (await ws(C, `w.runs.filter(r => r.continuesRunId).length`)) === 1,
);
for (const width of [1440, 768, 390]) {
  await C.a.viewport(width);
  for (const theme of ['dark', 'light']) {
    await C.a.go('/runs', theme);
    await C.page.waitFor(`document.body.innerText.includes('History')`);
    await shoot(C, `runs-history-${String(width)}-${theme}`);
  }
}

// ── 12. Housekeeping ─────────────────────────────────────────────────────────
for (const [name, tab] of [
  ['A', A],
  ['B', B],
  ['C', C],
]) {
  const save = await tab.page.evaluate(
    `(async () => { const { getAppStatus } = await import('/src/stores/appStatus.ts'); return getAppStatus().save.state; })()`,
  );
  check(`no failed save in tab ${name}`, save !== 'error');
}
const html = await C.page.evaluate(
  'document.documentElement.outerHTML + JSON.stringify({ ...localStorage })',
);
check(
  'no credential-like text in the page or browser storage',
  !/AIza|sk-[A-Za-z0-9]{20}|Bearer /.test(html),
);
const errors = [...A.page.errors, ...B.page.errors, ...C.page.errors, ...W.page.errors];
check('no console errors in any tab', errors.length === 0);
check('no horizontal overflow', overflowed.length === 0);
[...new Set(errors)].slice(0, 10).forEach((error) => console.log(`  ${error.slice(0, 300)}`));
writeFileSync(
  join(outDir, 'checks.txt'),
  `${results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.label}`).join('\n')}\n`,
);
for (const tab of [A, B, C, W]) tab.page.close();
fake.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
