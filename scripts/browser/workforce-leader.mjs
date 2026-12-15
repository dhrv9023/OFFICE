// R1.1 workforce leadership in real Chrome tabs of one profile (shared IndexedDB,
// Web Locks, BroadcastChannel), the real provider service and a scripted
// OpenAI-compatible model on 127.0.0.1:8899 that completes every run.
//
// Every scenario launches an objective (a1 and a2 in parallel, a3 after both)
// and checks: one leader at a time, at most one run per assignment (read from
// IndexedDB, the authoritative store across tabs), and no assignment left
// "ready" without a run (stranded).
//
// Usage: node scripts/browser/workforce-leader.mjs <origin> <cdpPort> <outDir>
// Fresh Chrome profile; provider service with an empty connections file.

import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { app, checks, connect, sleep } from './cdp.mjs';

const [origin, cdpPort, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const { check, results } = checks();

/* ───────── Scripted model: every run plans one step, reads, reports ───────── */
let callId = 0;
let chats = 0;
const call = (name, args) => ({
  id: `call_${String(++callId)}`,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
const works = () => ({
  choices: [
    {
      finish_reason: 'tool_calls',
      message: {
        role: 'assistant',
        content: '',
        tool_calls: [
          call('submit_plan', {
            objective: 'Do it.',
            steps: [{ id: 's1', title: 'Work', tools: ['list_projects'] }],
          }),
          call('begin_step', { step_id: 's1' }),
          call('list_projects', {}),
          call('complete_step', { step_id: 's1', outcome: 'Done.' }),
          call('submit_report', { summary: 'Done.' }),
        ],
      },
    },
  ],
  usage: { prompt_tokens: 100, completion_tokens: 20 },
});
const fake = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: 'fake-model' }] }));
      return;
    }
    chats += 1;
    res.end(JSON.stringify(works()));
  });
});
await new Promise((resolve) => fake.listen(8899, '127.0.0.1', resolve));

/* ───────── Tabs ───────── */
const tabs = new Map();
const openTab = async (label, path = '/') => {
  const target = await (
    await fetch(`http://127.0.0.1:${cdpPort}/json/new?about:blank`, { method: 'PUT' })
  ).json();
  const page = await connect(target.webSocketDebuggerUrl);
  await page.send('Page.enable');
  await page.send('Page.navigate', { url: origin + path });
  const a = app(page, origin, outDir);
  await a.viewport(1280);
  await ready(page);
  const tab = { label, page, a, id: target.id };
  tabs.set(label, tab);
  return tab;
};
const ready = async (page) => {
  await page.waitFor(
    `document.querySelector('main') && !document.body.innerText.includes('Loading')`,
    30000,
  );
  await sleep(600);
};
const closeTab = async (tab) => {
  tabs.delete(tab.label);
  tab.page.close();
  await fetch(`http://127.0.0.1:${cdpPort}/json/close/${tab.id}`);
};
const inApp = (tab, body) =>
  tab.page.evaluate(`(async () => {
    const { commands, workspaceLifecycle } = await import('/src/commands/index.ts');
    const { USER_ACTOR: me } = await import('/src/domain/types/actor.ts');
    const { getWorkspace } = await import('/src/stores/workspace.ts');
    const ok = (r) => { if (!r.ok) throw new Error(r.error.message); return r.value; };
    ${body}
  })()`);
/** This tab's leadership status, from the app's own module. */
const role = (tab) =>
  tab.page
    .evaluate(
      `import('/src/app/workforce.ts').then((m) => { const s = m.workforceLeadership.status(); return s.role + (s.reason ? ': ' + s.reason : ''); })`,
    )
    .catch(() => 'unreachable');
const roles = async () => {
  const out = {};
  for (const [label, tab] of tabs) out[label] = await role(tab);
  return out;
};
const leaders = async () =>
  Object.entries(await roles())
    .filter(([, r]) => r === 'leader')
    .map(([label]) => label);
/** Waits until exactly one open tab leads; returns its label. */
const oneLeader = async (timeout = 15000) => {
  const deadline = Date.now() + timeout;
  for (;;) {
    const now = await leaders();
    if (now.length === 1) return now[0];
    if (Date.now() > deadline)
      throw new Error(`no single leader: ${JSON.stringify(await roles())}`);
    await sleep(200);
  }
};

/** Runs and assignment states of one objective, from IndexedDB and a tab's rules. */
const objective = (tab, planId) =>
  tab.page.evaluate(`(async () => {
    const runs = await new Promise((resolve) => {
      const open = indexedDB.open('project-hq');
      open.onsuccess = () => {
        const req = open.result.transaction('runs').objectStore('runs').getAll();
        req.onsuccess = () => { resolve(req.result); open.result.close(); };
      };
    });
    const mine = runs.filter((r) => r.link?.kind === 'assignment' && r.link.planId === ${JSON.stringify(planId)});
    const { getWorkspace } = await import('/src/stores/workspace.ts');
    const { getRuns } = await import('/src/stores/runs.ts');
    const { assignmentStatus } = await import('/src/domain/rules/coordination.ts');
    const w = getWorkspace();
    const plan = w.plans.find((p) => p.id === ${JSON.stringify(planId)});
    const per = {};
    for (const a of plan?.assignments ?? []) {
      const own = mine.filter((r) => r.link.assignmentId === a.id);
      per[a.id] = { runs: own.length, statuses: own.map((r) => r.status + (r.error ? ':' + r.error.code : '')),
        state: assignmentStatus(plan, a, w, getRuns()) };
    }
    return per;
  })()`);
const settledStates = new Set(['completed', 'failed', 'blocked', 'cancelled']);
/** Waits until every assignment has settled (or the time is up); returns the last view. */
const settle = async (tab, planId, timeout = 45000) => {
  const deadline = Date.now() + timeout;
  let view = {};
  for (;;) {
    view = await objective(tab, planId).catch(() => view);
    const values = Object.values(view);
    if (values.length > 0 && values.every((v) => settledStates.has(v.state))) return view;
    if (Date.now() > deadline) return view;
    await sleep(300);
  }
};
let planCount = 0;
const launch = (tab) =>
  inApp(
    tab,
    `const project = Object.values(getWorkspace().projects).find((p) => p.name === 'Leadership tests');
     const p = ok(commands.createPlan(me, { objective: 'Leadership objective ${String(++planCount)}', projectId: project.id, assignments: [
       { id: 'a1', title: 'Design part ${String(planCount)}', employeeId: 'emp_sarah_chen' },
       { id: 'a2', title: 'Build part ${String(planCount)}', employeeId: 'emp_ryan_miller' },
       { id: 'a3', title: 'Plan release ${String(planCount)}', employeeId: 'emp_alex_morgan', dependsOn: ['a1', 'a2'] },
     ] }));
     ok(commands.launchPlan(me, { planId: p.id })); return p.id;`,
  );
/** The invariants every scenario must keep. */
const verify = (label, view, { allComplete = true } = {}) => {
  const values = Object.values(view);
  check(
    `${label}: at most one run per assignment`,
    values.length === 3 && values.every((v) => v.runs <= 1),
  );
  check(
    `${label}: no assignment stranded (ready but never started)`,
    values.every((v) => v.state !== 'ready' || v.runs > 0),
  );
  if (allComplete) {
    check(
      `${label}: every assignment completed`,
      values.every((v) => v.state === 'completed'),
    );
  }
  console.log(`  ${label}: ${JSON.stringify(view)}`);
};

/* ───────── Setup: a company, three AI employees, the scripted model ───────── */
const initial = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const A = await openTab('A');
for (const target of initial)
  if (target.type === 'page') await fetch(`http://127.0.0.1:${cdpPort}/json/close/${target.id}`);
await inApp(
  A,
  `const p = ok(commands.createProject(me, { name: 'Leadership tests' }));
   ok(commands.updateProject(me, { projectId: p.id, patch: { status: 'active' } }));
   const { defaultGrants } = await import('/src/domain/rules/access.ts');
   for (const [id, dept] of [['emp_alex_morgan','dept_management'],['emp_sarah_chen','dept_design'],['emp_ryan_miller','dept_frontend']])
     ok(commands.updateAccessProfile(me, { employeeId: id, status: 'active', grants: defaultGrants({ departmentId: dept }) }));`,
);
await A.a.go('/settings?tab=ai');
await A.page.waitFor(`document.body.innerText.includes('Model connections')`);
await A.a.type(A.a.labelled('document', 'Name'), 'Fake model');
await A.a.type(A.a.labelled('document', 'Base URL'), 'http://127.0.0.1:8899/v1');
await A.a.click(A.a.button('Save connection'));
await A.page.waitFor(`document.body.innerText.includes('http://127.0.0.1:8899/v1')`);
await inApp(
  A,
  `for (const id of ['emp_alex_morgan','emp_sarah_chen','emp_ryan_miller'])
     ok(commands.updateAgentConfig(me, { employeeId: id, patch: { provider: 'oai-fake-model', model: 'fake-model' } }));`,
);
await A.a.go('/');

// ── S1. Two tabs: exactly one leader ──────────────────────────────────────────
await openTab('B', '/workforce');
const first = await oneLeader();
check(
  'S1 two tabs: exactly one leader, the other waits',
  Object.values(await roles())
    .sort()
    .join() === 'leader,waiting',
);
console.log(`  S1 roles: ${JSON.stringify(await roles())}`);

// ── S2. Several ready assignments and a dependency, with a non-leader open ────
const nonLeader = tabs.get(first === 'A' ? 'B' : 'A');
let plan = await launch(nonLeader);
verify('S2 launched in the non-leader tab', await settle(nonLeader, plan));

// ── S3. The leader is backgrounded ────────────────────────────────────────────
let leader = tabs.get(await oneLeader());
let other = tabs.get(leader.label === 'A' ? 'B' : 'A');
await other.page.send('Page.bringToFront');
await sleep(500);
const hidden = await leader.page.evaluate('document.visibilityState');
plan = await launch(other);
verify('S3 leader in a background tab', await settle(other, plan));
check(
  'S3 the backgrounded leader stayed leader',
  hidden === 'hidden' && (await role(leader)) === 'leader',
);

// ── S4. The leader reloads ───────────────────────────────────────────────────
leader = tabs.get(await oneLeader());
other = tabs.get(leader.label === 'A' ? 'B' : 'A');
await leader.page.send('Page.reload');
await ready(leader.page);
const afterReload = await oneLeader();
check('S4 after the leader reloads there is again exactly one leader', Boolean(afterReload));
plan = await launch(other);
verify('S4 after a leader reload', await settle(other, plan));

// ── S5. The leader navigates away (kept in the back/forward cache) and back ───
leader = tabs.get(await oneLeader());
other = tabs.get(leader.label === 'A' ? 'B' : 'A');
let bfcacheUsed = true;
leader.page.ws.addEventListener('message', (event) => {
  const m = JSON.parse(event.data);
  if (m.method === 'Page.backForwardCacheNotUsed') bfcacheUsed = false;
});
const history = await leader.page.send('Page.getNavigationHistory');
await leader.page.send('Page.navigate', { url: `${origin}/settings` });
await ready(leader.page);
const t0 = Date.now();
const newLeader = await oneLeader(10000).catch(() => null);
check(
  `S5 a leader that navigates away hands over (${String(Date.now() - t0)} ms; back/forward cache used: ${String(bfcacheUsed)})`,
  newLeader !== null,
);
plan = await launch(other);
verify('S5 after the leader left for another page', await settle(other, plan));
await leader.page.send('Page.navigateToHistoryEntry', { entryId: history.entries.at(-1).id });
await ready(leader.page);
await sleep(1000);
check('S5 after coming back there is still exactly one leader', (await leaders()).length === 1);

// ── S6. The leader cannot save (a real revision conflict), then recovers ─────
leader = tabs.get(await oneLeader());
other = tabs.get(leader.label === 'A' ? 'B' : 'A');
// The other tab "saves" a newer copy and announces it; only the leader misses the
// announcement (a BroadcastChannel never delivers to its sender). The leader then
// writes from a stale copy, and its save conflicts. The other tab stays healthy.
await leader.page.evaluate(`new Promise((resolve, reject) => {
  const open = indexedDB.open('project-hq');
  open.onsuccess = () => {
    const db = open.result; const tx = db.transaction('workspace', 'readwrite'); const store = tx.objectStore('workspace');
    let revision = null;
    const get = store.get('current');
    get.onsuccess = () => { revision = get.result.revision + 1; store.put({ ...get.result, revision }); };
    tx.oncomplete = () => { db.close();
      import('/src/services/tabChannel.ts').then(({ tabChannel }) => { tabChannel.post({ type: 'saved', revision }); resolve(true); }); };
    tx.onerror = () => reject(tx.error);
  };
})`);
await sleep(800);
await inApp(leader, `ok(commands.createProject(me, { name: 'Conflict probe' })); return true;`);
const deadline = Date.now() + 10000;
while (Date.now() < deadline && (await role(leader)) === 'leader') await sleep(200);
const conflicted = await role(leader);
const takeover = await oneLeader(10000).catch(() => null);
check(
  `S6 a leader that cannot save steps down (${conflicted}) and the other tab leads`,
  conflicted.startsWith('standby') && takeover === other.label,
);
plan = await launch(other);
verify('S6 while the old leader cannot save', await settle(other, plan));
// The founder picks "Reload (use the other tab's version)": the tab saves again and rejoins.
await leader.page.send('Page.reload');
await ready(leader.page);
await sleep(1000);
check(
  'S6 after reloading, the recovered tab waits and one leader remains',
  (await role(leader)) === 'waiting' && (await leaders()).length === 1,
);

// ── S7. The leader closes while new work is being launched ────────────────────
leader = tabs.get(await oneLeader());
other = tabs.get(leader.label === 'A' ? 'B' : 'A');
const launched = launch(other);
await sleep(30);
await closeTab(leader);
plan = await launched;
const takeoverAfterClose = await oneLeader(10000).catch(() => null);
check(
  'S7 the remaining tab takes over after the leader closes',
  takeoverAfterClose === other.label,
);
const view = await settle(other, plan);
// A run the closed tab had already started is cut off (interrupted), never repeated.
const interrupted = Object.values(view).some((v) =>
  v.statuses.some((s) => s.includes('interrupted')),
);
verify('S7 leader closed during launch', view, { allComplete: !interrupted });
if (interrupted)
  console.log(
    '  S7 note: the closed leader had started a run; it ended as interrupted (not repeated)',
  );

// ── Housekeeping ─────────────────────────────────────────────────────────────
const errors = [...new Set([...tabs.values()].flatMap((t) => t.page.errors))].filter(
  (e) => !e.includes('Failed to load resource'),
);
check('no console errors in the open tabs', errors.length === 0);
errors.slice(0, 5).forEach((e) => console.log(`  ${e.slice(0, 300)}`));
console.log(`  model requests: ${String(chats)}`);
writeFileSync(
  join(outDir, 'checks.txt'),
  `${results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.label}`).join('\n')}\n`,
);
for (const tab of tabs.values()) tab.page.close();
fake.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
