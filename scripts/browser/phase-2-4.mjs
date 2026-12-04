// Phase 2.4 browser verification: controlled multi-step execution in the REAL
// app — real Chrome, real IndexedDB, the real provider service, the founder's
// real UI (Instruct panel, Approvals page) — with a SCRIPTED OpenAI-compatible
// model on 127.0.0.1:8899 (added through Settings → Model connections). The
// scripted model proves the system's behaviour, not a live model's reasoning.
//
// Usage: node scripts/browser/phase-2-4.mjs <origin> <cdpPort> <outDir>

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
  usage: { prompt_tokens: 120, completion_tokens: 30 },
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
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(typeof next === 'function' ? next(request) : next));
  });
});
await new Promise((resolve) => fake.listen(8899, '127.0.0.1', resolve));

/* ───────── Page helpers ───────── */
const first = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const target = await (
  await fetch(`http://127.0.0.1:${cdpPort}/json/new?${encodeURIComponent(origin + '/')}`, {
    method: 'PUT',
  })
).json();
for (const item of first)
  if (item.type === 'page') await fetch(`http://127.0.0.1:${cdpPort}/json/close/${item.id}`);
const page = await connect(target.webSocketDebuggerUrl);
const a = app(page, origin, outDir);
await a.viewport(1440);
await page.waitFor(
  `document.querySelector('main') && !document.body.innerText.includes('Loading')`,
  20000,
);
await page.evaluate(`localStorage.setItem('project-hq:office-intro-seen', 'true')`);
// "Main is shown" is not "the workspace is loaded": wait for the app's own phase.
for (let tries = 0; ; tries++) {
  const phase = await page
    .evaluate(
      `(async () => (await import('/src/stores/appStatus.ts')).getAppStatus().phase.status)()`,
    )
    .catch(() => 'loading');
  if (phase === 'ready') break;
  if (tries > 100) throw new Error(`The workspace did not become ready (${String(phase)}).`);
  await sleep(200);
}

const inApp = (body) =>
  page.evaluate(`(async () => {
    const { commands, workspaceLifecycle } = await import('/src/commands/index.ts');
    const { USER_ACTOR: me } = await import('/src/domain/types/actor.ts');
    const { getWorkspace } = await import('/src/stores/workspace.ts');
    const { getRuns } = await import('/src/stores/runs.ts');
    const { defaultGrants } = await import('/src/domain/rules/access.ts');
    const { agentRuntime } = await import('/src/app/agentRuntime.ts');
    const ok = (r) => { if (!r.ok) throw new Error(r.error.message); return r.value; };
    ${body}
  })()`);
const until = async (expression, timeout = 15000) => {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await page
      .evaluate(
        `(async () => { const { getWorkspace } = await import('/src/stores/workspace.ts'); const { getRuns } = await import('/src/stores/runs.ts'); const w = getWorkspace(); const r = getRuns(); return Boolean(${expression}); })()`,
      )
      .catch(() => false);
    if (value) return;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${expression}`);
    await sleep(150);
  }
};
const runs = () => inApp(`return getRuns();`);
const lastRun = async () => (await runs()).at(-1);
/** Raw IndexedDB, as stored (not through the app). */
const disk = () =>
  page.evaluate(`new Promise((resolve, reject) => {
    const open = indexedDB.open('project-hq');
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(['workspace', 'runs']);
      const out = { version: db.version };
      const record = tx.objectStore('workspace').get('current');
      record.onsuccess = () => { out.record = record.result; };
      const all = tx.objectStore('runs').getAll();
      all.onsuccess = () => { out.runs = all.result; };
      tx.oncomplete = () => { db.close(); resolve(out); };
      tx.onerror = () => reject(tx.error);
    };
    open.onerror = () => reject(open.error);
  })`);
const shoot = async (name) => {
  const result = await a.shoot(name);
  if (result.overflow) overflowed.push(name);
  console.log(`  shot ${name}${result.overflow ? '  !! overflow' : ''}`);
};
const inspector = `document.querySelector('aside[aria-label="Office inspector"]')`;
const instructAlex = async (instruction) => {
  await a.go('/office');
  await sleep(1500);
  await a.click(
    `[...document.querySelectorAll('aside button')].find(b => b.textContent.includes('Alex Morgan'))`,
  );
  await sleep(500);
  await a.click(a.button('Instruct', inspector));
  await sleep(700);
  await a.type(a.labelled(inspector, 'What should Alex Morgan do?'), instruction);
  await a.click(a.button('Start', inspector));
};
const approveInUi = async (text) => {
  await a.go('/approvals');
  await page.waitFor(`document.body.innerText.includes(${JSON.stringify(text)})`);
  await a.click(
    `[...document.querySelectorAll('button')].find(b => b.textContent.startsWith('Approve') && b.closest('li')?.textContent.includes(${JSON.stringify(text)}))`,
  );
  await sleep(400);
  await a.click(a.button('Approve and apply', a.dialog('Approve this request?')));
};
const strip = (list) =>
  list
    .map((run) => {
      const copy = { ...run };
      delete copy.version;
      return copy;
    })
    .sort((x, y) => x.id.localeCompare(y.id));

/* ── 0. A company, Alex with default management access, a model connection ── */
const ids = await inApp(`
  const make = (name) => {
    const id = ok(commands.createProject(me, { name, description: name + ' work.' })).id;
    ok(commands.updateProject(me, { projectId: id, patch: { status: 'active' } }));
    return id;
  };
  const website = make('Website relaunch');
  const onboarding = make('Onboarding revamp');
  const mobile = make('Mobile app');
  ok(commands.createTask(me, { projectId: website, departmentId: 'dept_frontend', title: 'Build the homepage', assigneeId: 'emp_ryan_miller' }));
  ok(commands.updateAccessProfile(me, { employeeId: 'emp_alex_morgan', status: 'active', grants: defaultGrants({ departmentId: 'dept_management' }) }));
  return { website, onboarding, mobile };
`);
await a.go('/settings?tab=ai');
await page.waitFor(`document.body.innerText.includes('Model connections')`);
await a.type(a.labelled('document', 'Name'), 'Fake model');
await a.type(a.labelled('document', 'Base URL'), 'http://127.0.0.1:8899/v1');
await a.click(a.button('Save connection'));
await page.waitFor(`document.body.innerText.includes('http://127.0.0.1:8899/v1')`);
await inApp(
  `ok(commands.updateAgentConfig(me, { employeeId: 'emp_alex_morgan', patch: { provider: 'oai-fake-model', model: 'fake-model', maxIterations: 12 } })); return true;`,
);

/* ── 1. The milestone: understand → plan → read → ask → complete, with evidence ── */
const createArgs = (projectId, title) => ({
  projectId,
  departmentId: 'dept_management',
  title,
  explanation: 'This active project has no tasks yet.',
});
let projectsSeen = null;
let tasksSeen = [];
queue.push(
  reply('', [
    [
      'submit_plan',
      {
        objective: 'Find active projects without tasks and propose one task for each.',
        steps: [
          { id: 'list', title: 'List the projects', tools: ['list_projects'] },
          {
            id: 'inspect',
            title: 'Check each project’s tasks',
            tools: ['list_project_tasks'],
            depends_on: ['list'],
          },
          {
            id: 'propose',
            title: 'Propose the missing tasks',
            tools: ['propose_create_task'],
            depends_on: ['inspect'],
          },
        ],
      },
    ],
    ['begin_step', { step_id: 'list' }],
    ['list_projects', {}],
  ]),
  (request) => {
    const results = request.messages.filter((m) => m.role === 'tool');
    projectsSeen = JSON.parse(results.at(-1).content);
    return reply('', [
      ['complete_step', { step_id: 'list', outcome: 'Three active projects.' }],
      ['begin_step', { step_id: 'inspect' }],
      ['list_project_tasks', { project_id: ids.website }],
      ['list_project_tasks', { project_id: ids.onboarding }],
      ['list_project_tasks', { project_id: ids.mobile }],
    ]);
  },
  (request) => {
    tasksSeen = request.messages
      .filter((m) => m.role === 'tool')
      .slice(-3)
      .map((m) => JSON.parse(m.content));
    return reply('', [
      [
        'complete_step',
        { step_id: 'inspect', outcome: 'Onboarding revamp and Mobile app have no tasks.' },
      ],
      ['begin_step', { step_id: 'propose' }],
      ['propose_create_task', createArgs(ids.onboarding, 'Plan the onboarding revamp')],
      ['propose_create_task', createArgs(ids.mobile, 'Plan the mobile app')],
    ]);
  },
  reply('', [['propose_create_task', createArgs(ids.mobile, 'Plan the mobile app')]]),
  reply('', [
    ['complete_step', { step_id: 'propose', outcome: 'Two planning tasks created.' }],
    [
      'submit_report',
      {
        summary:
          'Two of the three active projects had no tasks. I created one planning task for each, after your approval.',
        findings: [
          'Website relaunch: 1 task.',
          'Onboarding revamp: no tasks.',
          'Mobile app: no tasks.',
        ],
        recommendations: ['Assign the two planning tasks this week.'],
      },
    ],
  ]),
);
const tasksBefore = await inApp(`return Object.keys(getWorkspace().tasks).length;`);
await instructAlex(
  'Review the active projects, identify missing tasks, and propose one suitable task for each project without tasks.',
);
await until(`r.at(-1)?.status === 'waiting_for_approval'`);
await sleep(600);
await shoot('plan-waiting-1440');
const waiting = await lastRun();
check(
  'the employee submitted a structured, validated plan (3 steps, dependencies, derived risk)',
  waiting.plan?.steps.map((s) => [s.id, s.risk]).join() ===
    'list,read_only,inspect,read_only,propose,business_change',
);
check(
  'it read real records through registered tools (the projects and their task lists)',
  projectsSeen?.untrusted_data?.some((p) => p.name === 'Onboarding revamp') &&
    tasksSeen.map((t) => t.untrusted_data.length).join() === '1,0,0',
);
check(
  'the change waits for the founder; nothing is created before approval',
  waiting.plan.steps[2].status === 'awaiting_approval' &&
    (await inApp(`return Object.keys(getWorkspace().tasks).length;`)) === tasksBefore,
);
await a.go('/approvals');
await page.waitFor(`document.body.innerText.includes('Plan the onboarding revamp')`);
const cardText = await page.evaluate(
  `[...document.querySelectorAll('li')].find(li => li.textContent.includes('Plan the onboarding revamp')).innerText`,
);
check(
  'the approval card shows the assignment, plan step, tool, permission and that it changes business data',
  cardText.includes('Assignment') &&
    cardText.includes('Propose the missing tasks') &&
    cardText.includes('Tool: Create a task') &&
    cardText.includes('Permission:') &&
    cardText.includes('Changes business data'),
);
await shoot('approval-card-1440');
await approveInUi('Plan the onboarding revamp');
await until(
  `r.at(-1)?.status === 'waiting_for_approval' && w.approvals.some(x => x.status === 'pending' && x.summary.includes('mobile'))`,
);
await approveInUi('Plan the mobile app');
await until(`r.at(-1)?.status === 'completed'`, 20000);
const done = await lastRun();
const created = await inApp(`
  const w = getWorkspace();
  return Object.values(w.tasks).filter(t => t.title.startsWith('Plan the ')).map(t => ({ id: t.id, title: t.title, projectId: t.projectId }));`);
check(
  'after approval exactly one task exists per project without tasks, through the command layer',
  created.length === 2 &&
    created.some((t) => t.projectId === ids.onboarding) &&
    created.some((t) => t.projectId === ids.mobile),
);
check(
  'the plan finished: every step completed',
  done.plan.steps.every((s) => s.status === 'completed'),
);
check(
  'the deliverable is completed and evidenced: both actions succeeded and name the created tasks',
  done.deliverable.status === 'completed' &&
    done.deliverable.actions.length === 2 &&
    done.deliverable.actions.every((x) => x.status === 'succeeded' && x.stepId === 'propose') &&
    created.every((t) => done.deliverable.entityIds.includes(t.id)),
);
await a.go('/approvals?tab=runs');
await page.waitFor(`document.body.textContent.includes('Deliverable')`);
for (const width of [1440, 1280, 768, 390]) {
  await a.viewport(width);
  await a.go('/approvals?tab=runs');
  await page.waitFor(`document.body.textContent.includes('Deliverable')`);
  await shoot(`run-plan-deliverable-${String(width)}`);
}
await a.viewport(1280);
await a.go('/approvals?tab=runs', 'light');
await page.waitFor(`document.body.textContent.includes('Deliverable')`);
await shoot('run-plan-deliverable-1280-light');
await a.viewport(1440);

/* ── 2. Permission restriction: refused before any approval exists ── */
await inApp(
  `ok(commands.updateAccessProfile(me, { employeeId: 'emp_alex_morgan', grants: defaultGrants({ departmentId: 'dept_management' }).filter(g => g.permission !== 'task.create') })); return true;`,
);
queue.push(
  reply('', [
    [
      'submit_plan',
      {
        objective: 'Create a task.',
        steps: [{ id: 'c', title: 'Create', tools: ['propose_create_task'] }],
      },
    ],
    ['propose_create_task', createArgs(ids.website, 'Not allowed')],
  ]),
  reply('', [['submit_report', { summary: 'I am not permitted to create tasks.' }]]),
);
const approvalsBefore = await inApp(`return getWorkspace().approvals.length;`);
await inApp(
  `await agentRuntime.start('emp_alex_morgan', 'Create a task for the website.'); return true;`,
);
const restricted = await lastRun();
check(
  'without the permission: the plan and the change are refused, no approval is created, nothing changes',
  restricted.deliverable.status === 'failed' &&
    (await inApp(`return getWorkspace().approvals.length;`)) === approvalsBefore &&
    !(await inApp(
      `return Object.values(getWorkspace().tasks).some(t => t.title === 'Not allowed');`,
    )),
);
await inApp(
  `ok(commands.updateAccessProfile(me, { employeeId: 'emp_alex_morgan', grants: defaultGrants({ departmentId: 'dept_management' }) })); return true;`,
);

/* ── 3. Reload in the middle of a plan: closed honestly, never replayed ── */
let mark = chats.length;
queue.push(
  reply('', [
    [
      'submit_plan',
      { objective: 'Read slowly.', steps: [{ id: 'r', title: 'Read', tools: ['list_projects'] }] },
    ],
    ['begin_step', { step_id: 'r' }],
    ['list_projects', {}],
  ]),
  'hang',
);
void inApp(`agentRuntime.start('emp_alex_morgan', 'Read everything slowly.'); return true;`);
await until(
  `r.at(-1)?.instruction === 'Read everything slowly.' && r.at(-1)?.plan?.steps[0]?.status === 'running' && r.at(-1)?.iterations === 1`,
);
await sleep(800);
await a.go('/'); // reload
await until(
  `r.at(-1)?.instruction === 'Read everything slowly.' && r.at(-1)?.status === 'failed'`,
  20000,
);
const reloaded = await lastRun();
check(
  'a reload mid-plan: the plan survived (real IndexedDB), the run is closed as interrupted with an honest deliverable',
  reloaded.error.code === 'interrupted' &&
    reloaded.plan.steps[0].status === 'cancelled' &&
    reloaded.deliverable.author === 'runtime' &&
    reloaded.deliverable.status === 'failed',
);
check('the model call cut off by the reload was never replayed', chats.length - mark === 2);

/* ── 4. Cancellation from the UI ── */
mark = chats.length;
queue.push(
  reply('', [
    [
      'submit_plan',
      { objective: 'Think.', steps: [{ id: 't', title: 'Think', tools: ['list_projects'] }] },
    ],
    ['begin_step', { step_id: 't' }],
  ]),
  'hang',
);
// Open the Runs tab first: navigating later would reload the tab mid-run (which
// the app rightly closes as interrupted), not cancel it.
await a.go('/approvals?tab=runs');
void inApp(`agentRuntime.start('emp_alex_morgan', 'Think for a long time.'); return true;`);
await until(`r.at(-1)?.instruction === 'Think for a long time.' && r.at(-1)?.iterations === 1`);
await page.waitFor(`document.body.innerText.includes('Think for a long time.')`);
const card = `[...document.querySelectorAll('article')].find(x => (x.getAttribute('aria-label') ?? '').includes('Think for a long time'))`;
const stop = await page.evaluate(
  `(() => { const c = ${card}; if (!c) return 'no card'; const b = [...c.querySelectorAll('button')].find(x => x.textContent.trim().startsWith('Stop')); if (!b) return 'buttons: ' + [...c.querySelectorAll('button')].map(x => x.textContent.trim()).join(' | ') + ' · text: ' + c.innerText.slice(0, 200); b.click(); return 'clicked'; })()`,
);
if (stop !== 'clicked') throw new Error(`Stop button: ${stop}`);
await until(`r.at(-1)?.status === 'cancelled'`);
const cancelled = await lastRun();
check(
  'cancelled from the UI: the run stops, its plan is closed, its deliverable says cancelled, no new calls',
  cancelled.plan.steps[0].status === 'cancelled' &&
    cancelled.deliverable.status === 'cancelled' &&
    chats.length - mark === 2,
);

/* ── 5. A real Phase 2.3 database (IDB v2, runs without plans) upgrades in place ── */
const beforeUpgrade = await disk();
await page.evaluate(`(async () => {
  const before = ${JSON.stringify({ record: beforeUpgrade.record, runs: beforeUpgrade.runs })};
  await new Promise((resolve, reject) => { const d = indexedDB.deleteDatabase('project-hq'); d.onsuccess = resolve; d.onerror = () => reject(d.error); });
  await new Promise((resolve, reject) => {
    const open = indexedDB.open('project-hq', 2);
    open.onupgradeneeded = () => {
      const db = open.result;
      db.createObjectStore('workspace', { keyPath: 'id' });
      db.createObjectStore('backups', { keyPath: 'id', autoIncrement: true });
      const runs = db.createObjectStore('runs', { keyPath: 'id' });
      runs.createIndex('employeeId', 'employeeId'); runs.createIndex('status', 'status'); runs.createIndex('startedAt', 'startedAt');
    };
    open.onsuccess = () => {
      const tx = open.result.transaction(['workspace', 'runs'], 'readwrite');
      tx.objectStore('workspace').put({ ...before.record, schemaVersion: 7 });
      for (const run of before.runs) {
        const old = { ...run }; delete old.plan; delete old.deliverable; delete old.toolCalls;
        tx.objectStore('runs').put(old);
      }
      tx.oncomplete = () => { open.result.close(); resolve(true); };
      tx.onerror = () => reject(tx.error);
    };
    open.onerror = () => reject(open.error);
  });
})()`);
await a.go('/');
// The current schema, read from the app (Phase 2.7 moved it to 9): the upgrade must reach it.
const SCHEMA = await page.evaluate(
  `import('/src/domain/snapshot/format.ts').then((m) => m.SNAPSHOT_SCHEMA_VERSION)`,
);
const upgraded = await disk();
check(
  'a Phase 2.3 database (IndexedDB v2, schema 7, runs without plans) upgrades to v3 / the current schema in place',
  upgraded.version === 3 &&
    upgraded.record.schemaVersion === SCHEMA &&
    upgraded.runs.length === beforeUpgrade.runs.length &&
    upgraded.runs.every(
      (run) => run.plan === null && run.deliverable === null && Number.isInteger(run.toolCalls),
    ),
);
check(
  'nothing else about those runs changed in the upgrade',
  JSON.stringify(
    strip(upgraded.runs).map((run) => ({
      ...run,
      plan: undefined,
      deliverable: undefined,
      toolCalls: undefined,
    })),
  ) ===
    JSON.stringify(
      strip(beforeUpgrade.runs).map((run) => ({
        ...run,
        plan: undefined,
        deliverable: undefined,
        toolCalls: undefined,
      })),
    ),
);

/* ── 6. Plans and deliverables survive export → reset → import ── */
// Make one more assignment with a plan and a deliverable, then round-trip.
queue.push(
  reply('', [
    [
      'submit_plan',
      {
        objective: 'Read the projects.',
        steps: [{ id: 'r', title: 'Read', tools: ['list_projects'] }],
      },
    ],
    ['begin_step', { step_id: 'r' }],
    ['list_projects', {}],
  ]),
  reply('', [
    ['complete_step', { step_id: 'r', outcome: 'Read them.' }],
    ['submit_report', { summary: 'Read every project.', findings: ['Three active projects.'] }],
  ]),
);
await inApp(
  `await agentRuntime.start('emp_alex_morgan', 'Read the projects once more.'); return true;`,
);
const beforeExport = strip((await disk()).runs);
const exported = await inApp(
  `const r = await workspaceLifecycle.exportWorkspace(); return r.ok ? r.value.contents : null;`,
);
await inApp(`ok(await workspaceLifecycle.resetWorkspace()); return true;`);
await inApp(
  `ok(await workspaceLifecycle.importWorkspace(${JSON.stringify(exported)})); return true;`,
);
const afterImport = strip((await disk()).runs);
check(
  'export → reset → import restores every run with its plan and deliverable exactly',
  JSON.parse(exported).schemaVersion === SCHEMA &&
    afterImport.some((run) => run.deliverable?.findings?.[0] === 'Three active projects.') &&
    JSON.stringify(afterImport) === JSON.stringify(beforeExport),
);

/* ── 7. Housekeeping ── */
const save = await page.evaluate(
  `(async () => { const { getAppStatus } = await import('/src/stores/appStatus.ts'); const s = getAppStatus(); return [s.save.state, s.runSave.state]; })()`,
);
check(
  'no failed save (workspace or runs) at the end',
  save.every((state) => state !== 'error'),
);
check('no console errors', page.errors.length === 0);
check('no horizontal overflow', overflowed.length === 0);
[...new Set(page.errors)].slice(0, 10).forEach((error) => console.log(`  ${error.slice(0, 300)}`));
writeFileSync(
  join(outDir, 'checks.txt'),
  `${results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.label}`).join('\n')}\n`,
);
page.close();
fake.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
