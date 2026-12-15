// Issue #24: a tab that leaves the app by a full page load must not keep, or stall, an
// employee's run lock. Real Chrome tabs of one profile, the real app and commands, the
// real provider service, and a scripted OpenAI-compatible model on 127.0.0.1:8899.
//  1. the confirmed sequence (docs/ISSUE_24_INVESTIGATION.md): tab A runs an assignment,
//     tab W already waits for the lock, tab B leaves while it works under the lock; then the
//     request is approved, rejected, withdrawn, expired, or the run is stopped. Two employees;
//  2. the control: the same with no other tab waiting;
//  3. decisions: late, from two tabs at once, and saved just before the tab leaves;
//  4. Back: a page that lost a lock starts again, once; one that held nothing is kept;
//  5. a run under way: leaving, reloading, switching tabs, freezing, in-app links;
//  6. rapid navigation.
// The moment is forced by slowing tab B's check of the saved runs, from outside the app.
// navigator.locks.query() is never called before a round is judged: reading the list makes
// Chrome free a frozen page's lock, which hides the fault.
//
// Usage: node scripts/browser/page-departure.mjs <origin> <cdpPort> <outDir>
//   ROUNDS=<n>: forced rounds per outcome (default 4).

import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { app, checks, connect, ledgerLine, sleep } from './cdp.mjs';

const [origin, cdpPort, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const { check, error, results } = checks();
const ROUNDS = Number(process.env.ROUNDS ?? 4);

/* ───────── Scripted model ───────── */
const queue = [];
const held = [];
let chats = 0;
let callId = 0;
const reply = (content, calls = []) => ({
  choices: [
    {
      finish_reason: calls.length ? 'tool_calls' : 'stop',
      message: {
        role: 'assistant',
        content,
        ...(calls.length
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
  req.resume();
  req.on('end', () => {
    const send = (body) => {
      if (res.destroyed) return;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/v1/models') {
      send({ data: [{ id: 'fake-model' }] });
      return;
    }
    chats += 1;
    const next = queue.shift() ?? reply('Done.');
    if (next === 'hold') held.push(send);
    // A model takes a moment: the other tabs see the run at work, and get in line.
    else setTimeout(send, 200, next);
  });
});
await new Promise((resolve) => fake.listen(8899, '127.0.0.1', resolve));

/* ───────── Tabs ───────── */
const openTab = async (label, path = '/runs') => {
  const target = await (
    await fetch(`http://127.0.0.1:${cdpPort}/json/new?about:blank`, { method: 'PUT' })
  ).json();
  const page = await connect(target.webSocketDebuggerUrl);
  // Counts this tab's app pages, and the times an old one came back from the history cache.
  await page.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `if (location.origin !== 'null') { const add = (k) => sessionStorage.setItem(k, String(Number(sessionStorage.getItem(k) ?? 0) + 1)); add('loads'); document.addEventListener('resume', () => add('restored')); }`,
  });
  await page.send('Page.navigate', { url: origin + path });
  const a = app(page, origin, outDir);
  await a.viewport(1280);
  const tab = { label, page, a, id: target.id };
  await ready(tab);
  return tab;
};
const ready = async (tab) => {
  await tab.page.waitFor(
    `document.querySelector('main') && !document.body.innerText.includes('Loading')`,
    30000,
  );
  await sleep(400);
};
const closeTab = async (tab) => {
  tab.page.close();
  await fetch(`http://127.0.0.1:${cdpPort}/json/close/${tab.id}`);
};
const leave = (tab, path) => tab.page.send('Page.navigate', { url: origin + path });
const inApp = (tab, body) =>
  tab.page.evaluate(`(async () => {
    const { commands, workspaceLifecycle } = await import('/src/commands/index.ts');
    const { USER_ACTOR: me, SYSTEM_ACTOR } = await import('/src/domain/types/actor.ts');
    const { getWorkspace } = await import('/src/stores/workspace.ts');
    const { getRuns } = await import('/src/stores/runs.ts');
    const { defaultGrants } = await import('/src/domain/rules/access.ts');
    const { agentRuntime } = await import('/src/app/agentRuntime.ts');
    const ok = (r) => { if (!r.ok) throw new Error(r.error.message); return r.value; };
    ${body}
  })()`);
const until = async (read, what, timeout = 12000) => {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await read().catch(() => null);
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(60);
  }
};
const runOf = (tab, id) =>
  inApp(
    tab,
    `const r = getRuns().find((x) => x.id === '${id}'); return r ? { status: r.status, code: r.error?.code ?? null, result: r.result } : null;`,
  );
const ended = (tab, id, timeout) =>
  until(
    async () => {
      const run = await runOf(tab, id);
      return ['completed', 'failed', 'cancelled', 'timed_out'].includes(run?.status) ? run : null;
    },
    'the run to end',
    timeout,
  );
const section = async (name, body) => {
  try {
    await body();
  } catch (err) {
    error(name, err);
  }
};
/** From now on every check this page makes under a run lock takes `ms` longer. */
const slowChecks = (tab, ms) =>
  inApp(
    tab,
    `const real = workspaceLifecycle.syncRuns.bind(workspaceLifecycle);
     window.__checking = 0;
     workspaceLifecycle.syncRuns = async (query) => { if (!query?.employeeId) return real(query); window.__checking++; try { await new Promise((r) => setTimeout(r, ${ms})); return await real(query); } finally { window.__checking--; } };
     return true;`,
  );

const ALEX = 'emp_alex_morgan';
const SARAH = 'emp_sarah_chen';
const DEPT = { [ALEX]: 'dept_management', [SARAH]: 'dept_design' };
let projectId = '';
let n = 0;
const proposal = (employeeId, title) =>
  reply('', [
    [
      'submit_plan',
      {
        objective: 'Do it.',
        steps: [{ id: 's1', title: 'Do it', tools: ['propose_create_task'] }],
      },
    ],
    ['begin_step', { step_id: 's1' }],
    [
      'propose_create_task',
      {
        projectId,
        departmentId: DEPT[employeeId],
        title,
        assigneeId: employeeId,
        explanation: 'Needed.',
      },
    ],
  ]);
/** A run in `tab` that waits for approval. */
const waitingRun = async (tab, employeeId) => {
  const title = `Item ${String(++n)}`;
  queue.push(proposal(employeeId, title));
  const run = await inApp(
    tab,
    `const r = await agentRuntime.start('${employeeId}', 'Add ${title}.'); if (!r.ok) throw new Error(r.error.message); return { id: r.run.id, status: r.run.status };`,
  );
  if (run.status !== 'waiting_for_approval') throw new Error(`the run is ${run.status}`);
  return { id: run.id, title };
};
const approvalFor = (run) =>
  `getWorkspace().approvals.find((x) => x.status === 'pending' && getWorkspace().executions.some((e) => e.id === x.executionId && e.requestId.startsWith('${run.id}:'))).id`;
const DECISIONS = {
  approve: {
    run: (tab, run) =>
      inApp(
        tab,
        `ok(commands.approveRequest(me, { approvalId: ${approvalFor(run)} })); return true;`,
      ),
    ends: 'completed',
    tasks: 1,
  },
  reject: {
    run: (tab, run) =>
      inApp(
        tab,
        `ok(commands.rejectRequest(me, { approvalId: ${approvalFor(run)}, note: 'No.' })); return true;`,
      ),
    ends: 'completed',
    tasks: 0,
  },
  withdraw: {
    run: (tab, run) =>
      inApp(
        tab,
        `ok(commands.cancelRequest(me, { approvalId: ${approvalFor(run)} })); return true;`,
      ),
    ends: 'completed',
    tasks: 0,
  },
  expire: {
    // The command reads the clock: 60 days later, for this one call.
    run: (tab) =>
      inApp(
        tab,
        `const Real = Date; window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + 60 * 86400000); } static now() { return Real.now() + 60 * 86400000; } }; try { ok(commands.expireApprovals(SYSTEM_ACTOR)); } finally { window.Date = Real; } return true;`,
      ),
    ends: 'timed_out',
    tasks: 0,
  },
  stop: {
    run: (tab, run) =>
      inApp(tab, `const r = await agentRuntime.cancel('${run.id}'); return r.ok && !r.forwarded;`),
    ends: 'cancelled',
    tasks: 0,
  },
};
/** Nothing doubled: one run for the instruction, one execution, the expected tasks. */
const tally = (tab, run) =>
  inApp(
    tab,
    `const w = getWorkspace(); return { runs: getRuns().filter((r) => r.instruction === 'Add ${run.title}.').length, executions: w.executions.filter((e) => e.requestId.startsWith('${run.id}:') && e.action.type === 'createTask').length, tasks: Object.values(w.tasks).filter((t) => t.title === '${run.title}').length };`,
  );

const first = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const A = await openTab('A', '/settings?tab=ai');
for (const target of first)
  if (target.type === 'page') await fetch(`http://127.0.0.1:${cdpPort}/json/close/${target.id}`);
await A.page.evaluate(`localStorage.setItem('project-hq:office-intro-seen', 'true')`);
await A.page.waitFor(`document.body.innerText.includes('Model connections')`);
await A.a.type(A.a.labelled('document', 'Name'), 'Fake model');
await A.a.type(A.a.labelled('document', 'Base URL'), 'http://127.0.0.1:8899/v1');
await A.a.click(A.a.button('Save connection'));
await A.page.waitFor(`document.body.innerText.includes('http://127.0.0.1:8899/v1')`);
projectId = await inApp(
  A,
  `const project = ok(commands.createProject(me, { name: 'Website relaunch' }));
   ok(commands.updateProject(me, { projectId: project.id, patch: { status: 'active' } }));
   for (const [employeeId, departmentId] of ${JSON.stringify(Object.entries(DEPT))}) {
     ok(commands.updateAccessProfile(me, { employeeId, status: 'active', grants: defaultGrants({ departmentId }).map((g) => g.permission === 'task.create' ? { ...g, requiresApproval: true } : g) }));
     ok(commands.updateAgentConfig(me, { employeeId, patch: { provider: 'oai-fake-model', model: 'fake-model' } }));
   }
   await workspaceLifecycle.flush();
   return project.id;`,
);
const W = await openTab('W');
let B = await openTab('B');

/**
 * B leaves while it works under the lock of every given employee. `waiter`: a tab that is
 * certainly in line at that moment (the app's own tabs are, or not, by a few milliseconds).
 */
const leaveHolding = async (employees, waiter = W) => {
  await slowChecks(B, 700 + 1300 * (employees.length - 1));
  const runs = [];
  for (const employeeId of employees) runs.push(await waitingRun(A, employeeId));
  await until(
    () => B.page.evaluate(`window.__checking >= ${String(employees.length)}`),
    'tab B to work under the lock',
    5000,
  );
  for (const employeeId of waiter ? employees : []) {
    await waiter.page.evaluate(
      `window.__served ??= 0; void navigator.locks.request('project-hq:agent:${employeeId}', async () => { window.__served++; }); 0`,
    );
  }
  // To another address: loading the same one again is a reload, which freezes nothing.
  const here = await B.page.evaluate('location.pathname');
  await leave(B, here === '/approvals' ? '/projects' : '/approvals');
  await ready(B);
  return runs;
};

// ── 1. The confirmed sequence ────────────────────────────────────────────────
for (const [name, decision] of Object.entries(DECISIONS)) {
  await section(`1. ${name}`, async () => {
    let fine = 0;
    const problems = [];
    const took = [];
    const servedBefore = await W.page.evaluate('window.__served ?? 0');
    for (let i = 0; i < ROUNDS; i++) {
      const employeeId = i % 2 === 0 ? ALEX : SARAH;
      const before = chats;
      const [run] = await leaveHolding([employeeId]);
      const at = Date.now();
      await decision.run(i % 4 < 2 ? A : B, run);
      const end = await ended(W, run.id, 6000).catch(() => null);
      took.push(Date.now() - at);
      const count = await tally(W, run);
      const calls = chats - before;
      const expected = name === 'expire' || name === 'stop' ? 1 : 2;
      if (
        end?.status === decision.ends &&
        count.runs === 1 &&
        count.executions === 1 &&
        count.tasks === decision.tasks &&
        calls === expected
      )
        fine++;
      else {
        problems.push({ i, end, count, calls });
        // Let the next round start from a working lock: withdrawing a request moves the queue.
        await A.page.evaluate(
          `(async () => { const c = new AbortController(); const p = navigator.locks.request('project-hq:agent:${employeeId}', { signal: c.signal }, async () => 1).catch(() => 0); setTimeout(() => c.abort(), 50); await p; })()`,
        );
        await ended(A, run.id, 6000).catch(() => null);
      }
    }
    const served = (await W.page.evaluate('window.__served')) - servedBefore;
    check(
      `${name}: tab B left while working under the lock with another tab waiting; the run ended once, nothing doubled: ${String(fine)} of ${String(ROUNDS)} (slowest ${String(Math.max(...took))} ms), the waiting tab served ${String(served)}${problems.length ? ` ${JSON.stringify(problems).slice(0, 300)}` : ''}`,
      fine === ROUNDS && served === ROUNDS,
    );
  });
}
await section('1. two employees at once', async () => {
  const runs = await leaveHolding([ALEX, SARAH]);
  await DECISIONS.approve.run(A, runs[0]);
  // Writing from two tabs in the same instant is another matter (open issue #18).
  await ended(W, runs[0].id);
  await sleep(300);
  await DECISIONS.reject.run(W, runs[1]);
  const ends = [await ended(W, runs[0].id), await ended(A, runs[1].id)];
  const counts = [await tally(A, runs[0]), await tally(A, runs[1])];
  check(
    'tab B left holding two employees’ locks: one approved, one rejected, both runs end, once each',
    ends.every((e) => e.status === 'completed') &&
      counts[0].tasks === 1 &&
      counts[1].tasks === 0 &&
      counts.every((c) => c.runs === 1 && c.executions === 1),
  );
});

// ── 3. Decisions ─────────────────────────────────────────────────────────────
await section('3. decisions', async () => {
  const [late] = await leaveHolding([ALEX]);
  const approvalId = await inApp(A, `return ${approvalFor(late)};`);
  await DECISIONS.expire.run(A, late);
  await ended(W, late.id);
  const refused = await inApp(
    W,
    `const r = commands.approveRequest(me, { approvalId: '${approvalId}' }); return !r.ok;`,
  );
  check(
    'a decision after the request expired is refused and creates nothing',
    refused && (await tally(W, late)).tasks === 0,
  );

  const [both] = await leaveHolding([SARAH]);
  await Promise.allSettled([DECISIONS.approve.run(A, both), DECISIONS.approve.run(W, both)]);
  const end = await ended(B, both.id);
  const count = await tally(B, both);
  check(
    `two tabs approve at the same moment: one task, one execution, one run (${JSON.stringify({ end: end.status, ...count })})`,
    end.status === 'completed' && count.tasks === 1 && count.executions === 1 && count.runs === 1,
  );
  // Two tabs wrote at once: one may hold a refused save (open issue #18). Start them afresh.
  for (const tab of [A, W, B]) {
    await tab.page.send('Page.reload');
    await ready(tab);
  }

  const leaving = await waitingRun(A, ALEX);
  await until(async () => (await runOf(B, leaving.id))?.status === 'waiting_for_approval', 'B');
  await inApp(
    B,
    `ok(commands.approveRequest(me, { approvalId: ${approvalFor(leaving)} })); await workspaceLifecycle.flush(); return true;`,
  );
  await leave(B, '/projects');
  const saved = await ended(W, leaving.id);
  const left = await tally(W, leaving);
  check(
    `approved in tab B, which leaves at once: the saved decision stands, the run ends (${saved.status}${saved.code ? ', ' + saved.code : ''}), one task`,
    left.tasks === 1 && left.executions === 1 && left.runs === 1,
  );
  await ready(B);
});

// ── 4. Back ──────────────────────────────────────────────────────────────────
await section('4. back', async () => {
  const counts = () =>
    B.page.evaluate(
      `({ loads: Number(sessionStorage.getItem('loads')), restored: Number(sessionStorage.getItem('restored') ?? 0), mark: window.__mark ?? null, path: location.pathname })`,
    );
  // Held nothing: the page comes back as it was.
  await leave(B, '/runs');
  await ready(B);
  await B.page.evaluate('window.__mark = "kept"');
  await leave(B, '/projects');
  await ready(B);
  await B.page.evaluate('history.back()');
  await sleep(1500);
  const kept = await counts();
  check(
    `Back to a page that held nothing: kept as it was (${JSON.stringify(kept)})`,
    kept.path === '/runs' && (kept.mark === 'kept' || kept.restored === 0),
  );
  // Held a lock. Chrome may restore the old page, which must then start again from what is
  // saved, once; or, when another tab said something meanwhile, it has discarded that page
  // and loads a new one. Every round must end right, and one at least must be a real restore.
  let restores = 0;
  for (const [name, decideFirst] of [
    ['after the decision', true],
    ['at once', false],
    ['at once, again', false],
    ['at once, third', false],
    ['at once, fourth', false],
  ]) {
    if (restores > 0) break;
    await B.page.evaluate('window.__mark = "old"');
    const before = await counts();
    const [run] = await leaveHolding([ALEX]);
    if (decideFirst) {
      await DECISIONS.approve.run(A, run);
      await ended(W, run.id);
    }
    await B.page.evaluate('history.back()');
    await sleep(2500);
    await ready(B);
    const after = await counts();
    if (!decideFirst) await DECISIONS.approve.run(A, run);
    await ended(W, run.id);
    await sleep(2500);
    const later = await counts();
    const seen = await runOf(B, run.id);
    const count = await tally(B, run);
    if (after.restored > before.restored) restores++;
    check(
      `Back ${name} to a page that lost a lock: ${after.restored > before.restored ? 'restored, then reloaded' : 'loaded afresh by Chrome'}, once and no more, showing the ended run (${JSON.stringify({ before, after, later })})`,
      after.mark === null &&
        after.path === '/runs' &&
        after.loads === before.loads + 2 &&
        later.loads === after.loads &&
        seen?.status === 'completed' &&
        count.tasks === 1 &&
        count.runs === 1,
    );
  }
  check('a page that lost a lock was really restored from the history cache', restores > 0);
  queue.push(reply('Works.'));
  const again = await inApp(
    B,
    `const r = await agentRuntime.start('${ALEX}', 'Work after Back.'); return r.ok ? r.run.status : r.error.message;`,
  );
  check('that page can run work again', again === 'completed');
});

// ── 5. A run under way ───────────────────────────────────────────────────────
const startHeld = async (tab, employeeId, instruction) => {
  queue.push('hold');
  const asked = held.length;
  await inApp(
    tab,
    `void agentRuntime.start('${employeeId}', ${JSON.stringify(instruction)}); return true;`,
  );
  await until(() => Promise.resolve(held.length > asked), 'the model to be asked');
  return until(
    () =>
      inApp(
        W,
        `return getRuns().find((r) => r.instruction === ${JSON.stringify(instruction)} && r.status === 'running')?.id ?? null;`,
      ),
    'the run in tab W',
  );
};
const runsNamed = (tab, instruction) =>
  inApp(
    tab,
    `return getRuns().filter((r) => r.instruction === ${JSON.stringify(instruction)}).length;`,
  );
await section('5. a run under way', async () => {
  const answer = () => held.pop()?.(reply('Finished.'));

  let id = await startHeld(B, ALEX, 'Left while working.');
  await leave(B, '/projects');
  let end = await ended(W, id);
  answer();
  await sleep(600);
  check(
    `leaving during a run: another tab closes it as interrupted (${JSON.stringify(end)}); a late answer changes nothing; it is not run again`,
    end.code === 'interrupted' &&
      (await runOf(W, id)).code === 'interrupted' &&
      (await runsNamed(W, 'Left while working.')) === 1,
  );
  await ready(B);

  id = await startHeld(B, SARAH, 'Reloaded while working.');
  await B.page.send('Page.reload');
  end = await ended(W, id);
  answer();
  await ready(B);
  check(
    'reloading during a run: interrupted, and not run again',
    end.code === 'interrupted' && (await runsNamed(W, 'Reloaded while working.')) === 1,
  );

  await B.page.send('Page.bringToFront');
  id = await startHeld(B, ALEX, 'Tab switched while working.');
  await A.page.send('Page.bringToFront');
  await sleep(2500);
  const hidden = await B.page.evaluate('document.visibilityState');
  const meanwhile = (await runOf(W, id)).status;
  answer();
  end = await ended(W, id);
  check(
    `switching to another tab (tab B is ${hidden}): the run goes on and completes`,
    hidden === 'hidden' && meanwhile === 'running' && end.status === 'completed',
  );

  id = await startHeld(B, SARAH, 'Frozen while working.');
  await B.page.send('Page.setWebLifecycleState', { state: 'frozen' });
  await sleep(2500);
  const frozen = (await runOf(W, id)).status;
  const second = await inApp(
    W,
    `const r = await agentRuntime.start('${SARAH}', 'A second run.'); return r.ok ? 'started' : r.error.code;`,
  );
  await B.page.send('Page.setWebLifecycleState', { state: 'active' });
  answer();
  end = await ended(W, id);
  check(
    'a background tab frozen by the browser keeps its run: no other tab takes it or starts a second; it completes on return',
    frozen === 'running' && second === 'run_conflict' && end.status === 'completed',
  );

  // The dev server's client reloads a tab whose connection dropped while it was frozen,
  // once the tab is visible again (a production build has no such client).
  await B.page.send('Page.bringToFront');
  await sleep(2000);
  await ready(B);
  id = await startHeld(B, ALEX, 'Moved around while working.');
  for (const path of ['/projects', '/tasks', '/runs']) {
    await B.page.evaluate(
      `(history.pushState({}, '', '${path}'), dispatchEvent(new PopStateEvent('popstate')))`,
    );
    await sleep(250);
  }
  const moving = (await runOf(W, id)).status;
  answer();
  end = await ended(W, id);
  check(
    'moving between pages inside the app: the run goes on and completes',
    moving === 'running' && end.status === 'completed',
  );
});

// ── 6. Rapid navigation ──────────────────────────────────────────────────────
await section('6. rapid navigation', async () => {
  const [run] = await leaveHolding([ALEX]);
  for (const [i, path] of ['/projects', '/runs', '/tasks', '/approvals', '/runs', '/'].entries()) {
    await leave(B, path);
    await sleep(60 + i * 90);
  }
  await ready(B);
  await DECISIONS.approve.run(A, run);
  const end = await ended(W, run.id);
  check(
    'six page loads in quick succession, then a decision: the run ends, once',
    end.status === 'completed' && (await tally(W, run)).tasks === 1,
  );
});

// ── Lock list, now that every round is judged ────────────────────────────────
await section('locks', async () => {
  await sleep(1000);
  const list = await W.page.evaluate(
    `navigator.locks.query().then((q) => ({ held: q.held.map((l) => l.name), pending: q.pending.map((l) => l.name) }))`,
  );
  check(
    `nothing left behind: no run lock held or waited for, one workforce leader (${JSON.stringify(list)})`,
    ![...list.held, ...list.pending].some((name) => name.includes(':agent:')) &&
      list.held.filter((name) => name.includes('leader')).length === 1,
  );
});

// ── 2. Control: nobody else waiting ──────────────────────────────────────────
await section('2. control', async () => {
  await closeTab(W);
  await sleep(500);
  let fine = 0;
  for (let i = 0; i < ROUNDS; i++) {
    const [run] = await leaveHolding([i % 2 ? SARAH : ALEX], null);
    await DECISIONS.approve.run(A, run);
    const end = await ended(A, run.id, 6000).catch(() => null);
    if (end?.status === 'completed' && (await tally(A, run)).tasks === 1) fine++;
  }
  check(
    `control, two tabs and nobody else waiting: the run ended once, ${String(fine)} of ${String(ROUNDS)}`,
    fine === ROUNDS,
  );
});

const errors = [...new Set([A, B].flatMap((tab) => tab.page.errors))];
check('no console errors', errors.length === 0);
errors.slice(0, 5).forEach((e) => console.log(`  ${e.slice(0, 300)}`));
writeFileSync(join(outDir, 'checks.txt'), `${results.map(ledgerLine).join('\n')}\n`);
fake.close();
A.page.close();
B.page.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
