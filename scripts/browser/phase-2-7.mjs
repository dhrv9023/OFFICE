// Phase 2.7 browser verification: coordinated work in REAL Chrome tabs of one
// profile (shared IndexedDB, Web Locks, BroadcastChannel), the real provider
// service, and a scripted OpenAI-compatible model on 127.0.0.1:8899 added
// through Settings. The founder defines objectives, the coordinator drafts,
// the founder launches, the driver starts assignments in dependency order,
// approvals and notifications flow across tabs, meetings prepare and decide.
//
// Usage: node scripts/browser/phase-2-7.mjs <origin> <cdpPort> <outDir>

import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { app, checks, connect, sleep } from './cdp.mjs';

const [origin, cdpPort, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const { check, results } = checks();
const overflowed = [];

/* ───────── Scripted OpenAI-compatible model (one FIFO queue) ───────── */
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
    if (next === 'hang' || next === undefined) return;
    if (next === 'garbage') {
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

const works = (summary, extra = {}) =>
  reply('', [
    [
      'submit_plan',
      { objective: 'Do it.', steps: [{ id: 's1', title: 'Work', tools: ['list_projects'] }] },
    ],
    ['begin_step', { step_id: 's1' }],
    ['list_projects', {}],
    ['complete_step', { step_id: 's1', outcome: 'Done.' }],
    ['submit_report', { summary, ...extra }],
  ]);

/* ───────── Tabs ───────── */
/**
 * R1.1 diagnostics: a timeline of this tab's Web Lock requests (survives nothing:
 * a reload starts a new one), printed when a wait times out.
 */
const LOCK_LOG = `(() => {
  if (!navigator.locks) return;
  const log = (window.__lockLog = []);
  const t = () => Math.round(performance.now());
  const request = navigator.locks.request.bind(navigator.locks);
  navigator.locks.request = (name, ...rest) => {
    const callback = rest.pop();
    const id = log.length;
    log.push([t(), 'request', name, id]);
    return request(name, ...rest, async (lock) => {
      log.push([t(), lock ? 'granted' : 'not-granted', name, id]);
      try { return await callback(lock); } finally { log.push([t(), 'released', name, id]); }
    });
  };
})();`;
const openTab = async (path = '/') => {
  const target = await (
    await fetch(`http://127.0.0.1:${cdpPort}/json/new?about:blank`, { method: 'PUT' })
  ).json();
  const page = await connect(target.webSocketDebuggerUrl);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: LOCK_LOG });
  await page.send('Page.navigate', { url: origin + path });
  const a = app(page, origin, outDir);
  await a.viewport(1280);
  await page.waitFor(
    `document.querySelector('main') && !document.body.innerText.includes('Loading')`,
    20000,
  );
  await sleep(800);
  return { page, a, id: target.id };
};
/** In-app navigation (no reload: a reload would interrupt a run this tab owns). */
const nav = async (tab, path) => {
  await tab.page.evaluate(
    `(() => { history.pushState({ usr: null, key: 'k${String(Date.now())}', idx: (history.state?.idx ?? 0) + 1 }, '', ${JSON.stringify(path)}); dispatchEvent(new PopStateEvent('popstate', { state: history.state })); })()`,
  );
  await sleep(700);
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
/** R1/R1.1 diagnostics: which tab leads, what each tab sees and saves. */
const diagnoseTabs = async (when) => {
  for (const [label, other] of [
    ['A', typeof A === 'undefined' ? null : A],
    ['B', typeof B === 'undefined' ? null : B],
  ]) {
    if (!other) continue;
    const seen = await other.page
      .evaluate(
        `(async () => { const { getWorkspace } = await import('/src/stores/workspace.ts'); const { getRuns } = await import('/src/stores/runs.ts');
          const { deriveWorkforceEvents } = await import('/src/domain/rules/workforceEvents.ts');
          const { getAppStatus } = await import('/src/stores/appStatus.ts'); const st = getAppStatus();
          const leadership = await import('/src/app/workforce.ts').then((m) => m.workforceLeadership?.status()).catch(() => null);
          const locks = navigator.locks ? await navigator.locks.query() : null; const w = getWorkspace();
          return JSON.stringify({ url: location.pathname, visibility: document.visibilityState,
            role: leadership ? leadership.role + (leadership.reason ? ': ' + leadership.reason : '') : null,
            save: [st.save.state, st.save.kind ?? '', st.runSave.state],
            plans: w.plans.map((p) => p.id.slice(0, 12) + ':' + p.status),
            heading: (document.querySelector('main h1')?.textContent ?? '').slice(0, 60),
            leaderLockHeldBy: locks?.held.filter(l => l.name === 'project-hq:workforce-leader').map(l => l.clientId) ?? null,
            leaderLockPending: locks?.pending.filter(l => l.name === 'project-hq:workforce-leader').map(l => l.clientId) ?? null,
            lockLog: (window.__lockLog ?? []).filter(e => e[2] === 'project-hq:workforce-leader'),
            notificationKeys: w.notifications.map(n => n.key).filter(Boolean).slice(-6),
            derivedNow: deriveWorkforceEvents(w, getRuns(), new Date().toISOString().slice(0, 10)).map(e => e.key).slice(-6) }); })()`,
      )
      .catch((error) => `? ${String(error).slice(0, 200)}`);
    console.log(`  tab ${label} at ${when}: ${seen}`);
  }
};
// Any failure (not only `until` timeouts) prints both tabs' state before exiting.
let diagnosed = false;
const onFatal = (error) => {
  if (diagnosed) return;
  diagnosed = true;
  void diagnoseTabs('failure').finally(() => {
    console.error(error);
    process.exit(1);
  });
};
process.on('uncaughtException', onFatal);
process.on('unhandledRejection', onFatal);
const until = async (tab, expression, timeout = 20000) => {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await tab.page
      .evaluate(
        `(async () => { const { getWorkspace } = await import('/src/stores/workspace.ts'); const { getRuns } = await import('/src/stores/runs.ts'); const w = { ...getWorkspace(), runs: getRuns() }; return Boolean(${expression}); })()`,
      )
      .catch(() => false);
    if (value) return;
    if (Date.now() > deadline) {
      const runs = await tab.page
        .evaluate(
          `(async () => { const { getRuns } = await import('/src/stores/runs.ts'); const { getWorkspace } = await import('/src/stores/workspace.ts'); const { getAppStatus } = await import('/src/stores/appStatus.ts'); const w = getWorkspace(); const st = getAppStatus(); return JSON.stringify({ runs: getRuns().map(r => [r.link?.assignmentId, r.status, r.error?.code]), plans: w.plans.map(p => [p.status, p.assignments.map(a => a.taskId)]), notes: w.notifications.filter(n => (n.key||'').startsWith('assignment-not-started')).map(n => n.message), app: [st.phase.status, st.phase.storage, st.save.state, st.runSave.state, st.runStore.state, st.operation] }); })()`,
        )
        .catch(() => '?');
      console.log(
        `  runs at timeout: ${runs}; model requests so far: ${String(chats.length)}; queue left: ${String(queue.length)}`,
      );
      await diagnoseTabs('timeout');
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
const clickButton = (tab, label, scope = 'document') => tab.a.click(tab.a.button(label, scope));
const setField = (tab, label, value) => tab.a.type(tab.a.labelled('document', label), value);
const planStatus = (tab, planId, assignmentId) =>
  tab.page.evaluate(`(async () => {
    const { getWorkspace } = await import('/src/stores/workspace.ts');
    const { getRuns } = await import('/src/stores/runs.ts');
    const { assignmentStatus } = await import('/src/domain/rules/coordination.ts');
    const w = getWorkspace(); const plan = w.plans.find(p => p.id === ${JSON.stringify(planId)});
    return assignmentStatus(plan, plan.assignments.find(a => a.id === ${JSON.stringify(assignmentId)}), w, getRuns());
  })()`);

const first = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const A = await openTab('/');
for (const target of first)
  if (target.type === 'page') await fetch(`http://127.0.0.1:${cdpPort}/json/close/${target.id}`);
await A.page.evaluate(`localStorage.setItem('project-hq:office-intro-seen', 'true')`);

// ── 0. Company, three AI employees, a model connection added in Settings ─────
await inApp(
  A,
  `
  const p = ok(commands.createProject(me, { name: 'Product launch' }));
  ok(commands.updateProject(me, { projectId: p.id, patch: { status: 'active' } }));
  for (const [id, dept] of [['emp_alex_morgan','dept_management'],['emp_sarah_chen','dept_design'],['emp_ryan_miller','dept_frontend']])
    ok(commands.updateAccessProfile(me, { employeeId: id, status: 'active', grants: defaultGrants({ departmentId: dept }) }));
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
  `for (const id of ['emp_alex_morgan','emp_sarah_chen','emp_ryan_miller'])
     ok(commands.updateAgentConfig(me, { employeeId: id, patch: { provider: 'oai-fake-model', model: 'fake-model' } }));`,
);
const projectId = await ws(
  A,
  `Object.values(w.projects).find(p => p.name === 'Product launch').id`,
);

// ── 1. Workforce overview from real state ────────────────────────────────────
await A.a.go('/workforce');
await A.page.waitFor(`document.body.innerText.includes('Employees')`);
const overview = await text(A);
check(
  'the Workforce page shows real counts and every employee with a derived state and reasons',
  overview.includes('AI access active') &&
    overview.includes('No active run and no open assignment.'),
);
const B = await openTab('/workforce');

// ── 2. The coordinator drafts; nothing is assigned before launch ─────────────
await nav(A, '/workforce/plans/new');
await A.page.waitFor(`document.body.innerText.includes('New business objective')`);
await setField(A, 'Objective', 'Prepare the launch strategy for our new product');
await A.a.type(A.a.labelled('document', 'Project'), projectId);
let mark = chats.length;
queue.push(
  reply('', [
    [
      'propose_assignments',
      {
        rationale:
          'Research first; positioning builds on it; launch requirements build on positioning.',
        assignments: [
          {
            id: 'a1',
            title: 'Competitor analysis',
            instructions: 'Map the main competitors.',
            employee_id: 'emp_alex_morgan',
          },
          {
            id: 'a2',
            title: 'Positioning and campaign plan',
            instructions: 'Draft positioning.',
            employee_id: 'emp_sarah_chen',
            depends_on: ['a1'],
          },
          {
            id: 'a3',
            title: 'Launch requirements',
            instructions: 'List technical launch work and propose the key task.',
            employee_id: 'emp_ryan_miller',
            depends_on: ['a2'],
          },
        ],
      },
    ],
  ]),
);
await clickButton(A, 'Draft with coordinator');
await A.page.waitFor(`document.body.innerText.includes('Drafted by the coordinator')`, 20000);
const coordinatorRequest = chats[mark];
check(
  'the coordinator is one bounded call with a single drafting tool and no workspace tools',
  chats.length - mark === 1 &&
    coordinatorRequest.tools.length === 1 &&
    coordinatorRequest.tools[0].function.name === 'propose_assignments',
);
const planId = await ws(A, `w.plans.at(-1).id`);
check(
  'the draft is saved as a draft: no tasks, no runs, until the founder launches',
  (await ws(A, `w.plans.at(-1).status`)) === 'draft' &&
    (await ws(
      A,
      `Object.values(w.tasks).filter(t => t.title === 'Competitor analysis').length`,
    )) === 0 &&
    (await ws(A, `w.runs.length`)) === 0,
);
await A.a.viewport(1440);
await shoot(A, 'objective-draft-review-1440');
await A.a.viewport(1280);
await until(B, `w.notifications.filter(n => n.key === 'plan-draft:${planId}').length === 1`);
check(
  'a "plan ready for review" notification is raised once, seen in both tabs',
  (await ws(A, `w.notifications.filter(n => n.key === 'plan-draft:${planId}').length`)) === 1,
);

// ── 3. Launch; assignments start in dependency order ─────────────────────────
queue.push(
  works('Three competitors found.', {
    findings: ['Rival A is cheaper.'],
    recommendations: ['Prioritize competitor pricing analysis.'],
  }),
  works('Positioning drafted around price.'),
  reply('', [
    [
      'submit_plan',
      {
        objective: 'Requirements.',
        steps: [{ id: 's1', title: 'Propose', tools: ['propose_create_task'] }],
      },
    ],
    ['begin_step', { step_id: 's1' }],
    [
      'propose_create_task',
      {
        projectId,
        departmentId: 'dept_frontend',
        title: 'Set up the launch landing page',
        assigneeId: 'emp_ryan_miller',
        explanation: 'Required for launch.',
      },
    ],
  ]),
);
await clickButton(A, 'Review and launch');
await A.page.waitFor(`document.querySelector('[role=alertdialog]')`);
await clickButton(A, 'Launch 3 assignments', A.a.dialog('Launch this objective?'));
await until(A, `w.plans.find(p => p.id === '${planId}').status === 'launched'`);
check(
  'launching creates one task per assignment, owned, with task dependencies mirroring the plan',
  await A.page.evaluate(`(async () => {
    const { getWorkspace } = await import('/src/stores/workspace.ts');
    const w = getWorkspace(); const p = w.plans.find(x => x.id === '${planId}');
    const t = (id) => w.tasks[p.assignments.find(a => a.id === id).taskId];
    return t('a1').assigneeId === 'emp_alex_morgan' && t('a2').dependencies[0] === t('a1').id && t('a3').dependencies[0] === t('a2').id;
  })()`),
);
await until(
  A,
  `w.runs.some(r => r.link?.planId === '${planId}' && r.link.assignmentId === 'a3' && r.status === 'waiting_for_approval')`,
  30000,
);
check(
  'a1 then a2 completed in order, a3 started after them and waits for the founder',
  (await planStatus(A, planId, 'a1')) === 'completed' &&
    (await planStatus(A, planId, 'a2')) === 'completed' &&
    (await planStatus(A, planId, 'a3')) === 'waiting_for_approval',
);
const a2Run = await ws(
  A,
  `w.runs.find(r => r.link?.planId === '${planId}' && r.link.assignmentId === 'a2')`,
);
check(
  'the dependent assignment received the earlier report, labelled as not verified',
  a2Run.instruction.includes('Rival A is cheaper.') && a2Run.instruction.includes('not verified'),
);

// ── 4. The office shows who is waiting and who is idle ───────────────────────
await A.a.go('/office');
await A.page.waitFor('window.__projectHqOffice?.state()?.employees?.emp_ryan_miller', 20000);
await sleep(1000);
let scene = await A.page.evaluate('window.__projectHqOffice.state().employees');
check(
  'the office scene: Ryan waits for approval (hourglass); Alex and Sarah, done, are not busy',
  scene.emp_ryan_miller?.bubble === 'bubble.agent.waiting_for_approval' &&
    scene.emp_alex_morgan?.bubble !== 'bubble.working' &&
    !scene.emp_sarah_chen?.typing,
);
// R5: workload and assignments are in the profile's Work tab; the waiting proposal
// is in the one readiness block (Overview).
await A.a.openProfile('Ryan Miller', 'Work');
await A.page.waitFor(`document.body.innerText.includes('Launch requirements')`);
const workTab = await text(A);
await A.a.click(
  `[...${A.a.PROFILE}.querySelectorAll('[role=tab]')].find(t => t.textContent.trim() === 'Overview')`,
);
await sleep(400);
check(
  'the employee profile shows workload, current assignment and the waiting proposal',
  workTab.includes('Waiting for you') &&
    (await text(A)).includes('One proposal of theirs is waiting for your decision.'),
);
await shoot(A, 'office-coordinated-1280');

// ── 5. Approval in the other tab; executed exactly once; notified once ───────
await until(A, `w.approvals.some(a => a.status === 'pending')`);
const approvalId = await ws(A, `w.approvals.find(a => a.status === 'pending').id`);
// Tab B learns of it by cross-tab sync; wait for that before counting.
await until(B, `w.notifications.some(n => n.key === 'approval:${approvalId}')`);
await sleep(1500);
check(
  'the approval request is notified exactly once (keyed), across both tabs',
  (await ws(A, `w.notifications.filter(n => n.key === 'approval:${approvalId}').length`)) === 1 &&
    (await ws(B, `w.notifications.filter(n => n.key === 'approval:${approvalId}').length`)) === 1,
);
queue.push(
  reply('', [
    ['complete_step', { step_id: 's1', outcome: 'Proposed and approved.' }],
    [
      'submit_report',
      {
        summary: 'Landing page task created after approval.',
        outstanding: ['Hosting not chosen.'],
      },
    ],
  ]),
);
await B.a.go('/approvals');
await B.page.waitFor(`document.body.innerText.includes('Set up the launch landing page')`);
await B.a.click(
  `[...document.querySelectorAll('button')].find(b => b.textContent.startsWith('Approve') && b.closest('li')?.textContent.includes('Set up the launch landing page'))`,
);
await sleep(400);
await B.a.click(B.a.button('Approve and apply', B.a.dialog('Approve this request?')));
await until(
  A,
  `w.runs.find(r => r.link?.planId === '${planId}' && r.link.assignmentId === 'a3')?.status === 'completed'`,
);
check(
  'approved in tab B, the task is created exactly once; all three assignments completed',
  (await ws(
    A,
    `Object.values(w.tasks).filter(t => t.title === 'Set up the launch landing page').length`,
  )) === 1 && (await planStatus(A, planId, 'a3')) === 'completed',
);

// ── 6. The consolidated report separates verified, reported and suggested ────
await nav(B, `/workforce/plans/${planId}`);
await B.page.waitFor(`document.body.innerText.includes('Consolidated report')`);
const landing = await ws(
  A,
  `Object.values(w.tasks).find(t => t.title === 'Set up the launch landing page').id`,
);
const report = await text(B);
check(
  'the report: verified facts with the created task ID, employee findings, AI recommendations apart',
  report.includes('Verified execution facts') &&
    report.includes(landing) &&
    report.includes('Employee-reported findings') &&
    report.includes('Rival A is cheaper.') &&
    report.includes('AI-generated recommendations') &&
    report.includes('None of these has been done'),
);
await until(A, `w.notifications.some(n => n.key === 'plan-report:${planId}')`);
check(
  'a "consolidated report ready" notification was raised once',
  (await ws(A, `w.notifications.filter(n => n.key === 'plan-report:${planId}').length`)) === 1,
);

// ── 7. A failure, a blocked dependent, a safe continue ───────────────────────
queue.push('garbage');
const plan2 = await inApp(
  A,
  `const p = ok(commands.createPlan(me, { objective: 'Pricing review', projectId: ${JSON.stringify(projectId)}, assignments: [
     { id: 'a1', title: 'Price survey', employeeId: 'emp_alex_morgan' },
     { id: 'a2', title: 'Price page copy', employeeId: 'emp_sarah_chen', dependsOn: ['a1'] } ] }));
   ok(commands.launchPlan(me, { planId: p.id })); return p.id;`,
);
await until(
  A,
  `w.runs.find(r => r.link?.planId === '${plan2}' && r.link.assignmentId === 'a1')?.status === 'failed'`,
);
check(
  'one assignment fails, its dependent is blocked, nothing is retried by itself',
  (await planStatus(A, plan2, 'a2')) === 'blocked' &&
    (await ws(A, `w.runs.filter(r => r.link?.planId === '${plan2}').length`)) === 1,
);
await A.a.go('/office');
await A.page.waitFor('window.__projectHqOffice?.state()?.employees?.emp_sarah_chen', 20000);
await sleep(1000);
scene = await A.page.evaluate('window.__projectHqOffice.state().employees');
check(
  'the office shows Sarah blocked by the failed prerequisite',
  scene.emp_sarah_chen?.bubble === 'bubble.blocked',
);
await until(A, `w.notifications.some(n => n.key?.startsWith('assignment-failed:'))`);
queue.push(works('Survey done.'), works('Copy written.'));
await nav(B, `/workforce/plans/${plan2}`);
await B.page.waitFor(`document.body.innerText.includes('Continue assignment')`);
await clickButton(B, 'Continue assignment');
await until(
  A,
  `w.runs.some(r => r.link?.planId === '${plan2}' && r.link.assignmentId === 'a2' && r.status === 'completed')`,
  30000,
);
check(
  'continuing completes it; the dependent then runs once; no assignment ran twice by itself',
  (await ws(
    A,
    `w.runs.filter(r => r.link?.planId === '${plan2}' && r.link.assignmentId === 'a1').length`,
  )) === 2 &&
    (await ws(
      A,
      `w.runs.filter(r => r.link?.planId === '${plan2}' && r.link.assignmentId === 'a2').length`,
    )) === 1,
);

// ── 8. Cancelling an objective stops it ──────────────────────────────────────
queue.push('hang');
const plan3 = await inApp(
  A,
  `const p = ok(commands.createPlan(me, { objective: 'Partnerships', projectId: ${JSON.stringify(projectId)}, assignments: [
     { id: 'a1', title: 'Partner list', employeeId: 'emp_alex_morgan' },
     { id: 'a2', title: 'Partner pitch', employeeId: 'emp_sarah_chen', dependsOn: ['a1'] } ] }));
   ok(commands.launchPlan(me, { planId: p.id })); return p.id;`,
);
await until(A, `w.runs.some(r => r.link?.planId === '${plan3}' && r.status === 'running')`);
await nav(B, `/workforce/plans/${plan3}`);
await B.page.waitFor(`document.body.innerText.includes('Cancel objective')`);
await clickButton(B, 'Cancel objective');
await B.page.waitFor(`document.querySelector('[role=alertdialog]')`);
await clickButton(B, 'Cancel objective', B.a.dialog('Cancel this objective?'));
await until(A, `w.runs.find(r => r.link?.planId === '${plan3}').status === 'cancelled'`);
check(
  'cancelling stops the running assignment (in the other tab) and cancels the unstarted task',
  (await ws(A, `w.plans.find(p => p.id === '${plan3}').status`)) === 'cancelled' &&
    (await planStatus(A, plan3, 'a2')) === 'cancelled',
);

// ── 9. A meeting: preparation, founder decisions, summary, follow-up ─────────
const meetingId = await inApp(
  A,
  `const m = ok(commands.scheduleMeeting(me, { title: 'Launch sync', participantIds: ['emp_alex_morgan','emp_sarah_chen'], roomId: 'room_meeting', startsAt: new Date().toISOString().slice(0,10) + 'T16:00', durationMinutes: 30, projectId: ${JSON.stringify(projectId)}, agenda: 'Status\\nBlockers\\nLaunch date' }));
   return m.id;`,
);
queue.push(
  works('Research on track.', {
    outstanding: ['Pricing not approved.'],
    recommendations: ['Move the launch a week.'],
  }),
  works('Designs ready.'),
);
await nav(A, '/meetings');
await A.page.waitFor(`document.body.innerText.includes('Launch sync')`);
await A.a.click(
  `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Details' && b.closest('li')?.textContent.includes('Launch sync'))`,
);
await A.page.waitFor(`document.body.innerText.includes('Ask participants to prepare')`);
await clickButton(A, 'Ask participants to prepare');
await until(
  A,
  `w.runs.filter(r => r.link?.kind === 'meeting_preparation' && r.link.meetingId === '${meetingId}' && r.endedAt).length === 2`,
  30000,
);
await A.page.waitFor(`document.body.innerText.includes('Move the launch a week.')`);
await setField(A, 'Record a decision', 'Launch on the 15th.');
await clickButton(A, 'Record');
await A.page.waitFor(`document.body.innerText.includes('Launch on the 15th.')`);
const meetingText = await text(A);
check(
  'preparation is written updates (no simulated conversation); decisions are founder-recorded, suggestions apart',
  meetingText.includes('Research on track.') &&
    meetingText.includes('Pricing not approved.') &&
    meetingText.includes('None is a decision or a task until you create one') &&
    (await ws(A, `w.meetings['${meetingId}'].decisions.map(d => d.text).join('|')`)) ===
      'Launch on the 15th.',
);
await A.a.click(
  `[...document.querySelectorAll('button')].find(b => b.textContent.includes('Create task') && b.closest('li')?.textContent.includes('Move the launch a week.'))`,
);
await until(A, `w.meetings['${meetingId}'].followUpTaskIds.length === 1`);
check(
  'a suggested follow-up becomes a task only when the founder creates it, linked to the meeting and project',
  (await ws(A, `w.tasks[w.meetings['${meetingId}'].followUpTaskIds[0]].projectId`)) === projectId,
);
await shoot(A, 'meeting-coordination-1280');
await inApp(
  A,
  `ok(commands.completeMeeting(me, { meetingId: '${meetingId}', notes: 'Good sync.' }));`,
);
await until(A, `w.notifications.some(n => n.key === 'meeting-summary:${meetingId}')`);
check(
  'a "meeting summary ready" notification is raised once',
  (await ws(A, `w.notifications.filter(n => n.key === 'meeting-summary:${meetingId}').length`)) ===
    1,
);

// ── 10. Department workspace ─────────────────────────────────────────────────
await nav(B, '/workforce/departments/dept_design');
await B.page.waitFor(`document.body.innerText.includes('Coordinated assignments')`);
check(
  'the department workspace shows its people, assignments by state and activity',
  (await text(B)).includes('Positioning and campaign plan') &&
    (await text(B)).includes('Sarah Chen'),
);
await clickButton(B, 'Edit department');
await B.page.waitFor(`document.querySelector('[role=dialog]')`);
await setField(B, 'Objective', 'Own the launch brand.');
await clickButton(B, 'Save', B.a.dialog('Edit UI/UX Design'));
await until(A, `w.departments.dept_design.objective === 'Own the launch brand.'`);
check('the department objective is saved through the command and reaches the other tab', true);

// ── 11. Notifications: dismissal sticks across tabs, no duplicate keys ───────
const toDismiss = await ws(A, `w.notifications.find(n => n.key === 'plan-report:${planId}').id`);
await inApp(B, `ok(commands.dismissNotification(me, { notificationId: '${toDismiss}' }));`);
await until(A, `w.notifications.find(n => n.id === '${toDismiss}').dismissed === true`);
await sleep(1500);
const keys = await ws(A, `w.notifications.filter(n => n.key).map(n => n.key)`);
check(
  'a dismissal reaches the other tab, is never re-raised, and no key appears twice',
  keys.length === new Set(keys).size &&
    keys.filter((key) => key === `plan-report:${planId}`).length === 1,
);
check(
  'no assignment ever had two runs started by the driver (only founder continuations)',
  await A.page.evaluate(`(async () => {
    const { getRuns } = await import('/src/stores/runs.ts');
    const starts = getRuns().filter(r => r.link?.kind === 'assignment' && !r.continuesRunId).map(r => r.link.planId + ':' + r.link.assignmentId);
    return starts.length === new Set(starts).size;
  })()`),
);

// ── 12. Reload: everything persisted ─────────────────────────────────────────
const before = await ws(A, `JSON.stringify(w.plans)`);
await A.a.go(`/workforce/plans/${planId}`);
await A.page.waitFor(`document.body.innerText.includes('Consolidated report')`);
check(
  'after a reload the objectives, assignments and report are unchanged (IndexedDB)',
  (await ws(A, `JSON.stringify(w.plans)`)) === before,
);

// ── 13. Responsive and themes (all runs have ended) ──────────────────────────
for (const width of [1440, 1280, 768, 390]) {
  await A.a.viewport(width);
  for (const theme of ['dark', 'light']) {
    for (const [name, path, marker] of [
      ['workforce', '/workforce', 'Objectives'],
      ['objective', `/workforce/plans/${planId}`, 'Consolidated report'],
      ['department', '/workforce/departments/dept_design', 'Coordinated assignments'],
    ]) {
      await A.a.go(path, theme);
      await A.page.waitFor(`document.body.innerText.includes(${JSON.stringify(marker)})`);
      await shoot(A, `${name}-${String(width)}-${theme}`);
    }
  }
}

// ── 14. Housekeeping ─────────────────────────────────────────────────────────
for (const [name, tab] of [
  ['A', A],
  ['B', B],
]) {
  const save = await tab.page.evaluate(
    `(async () => { const { getAppStatus } = await import('/src/stores/appStatus.ts'); return getAppStatus().save.state; })()`,
  );
  check(`no failed save in tab ${name}`, save !== 'error');
}
const html = await A.page.evaluate(
  'document.documentElement.outerHTML + JSON.stringify({ ...localStorage })',
);
check(
  'no credential-like text in the page or browser storage',
  !/AIza|sk-[A-Za-z0-9]{20}|Bearer /.test(html),
);
const errors = [...A.page.errors, ...B.page.errors];
check('no console errors in any tab', errors.length === 0);
check('no horizontal overflow', overflowed.length === 0);
[...new Set(errors)].slice(0, 10).forEach((error) => console.log(`  ${error.slice(0, 300)}`));
writeFileSync(
  join(outDir, 'checks.txt'),
  `${results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.label}`).join('\n')}\n`,
);
for (const tab of [A, B]) tab.page.close();
fake.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
