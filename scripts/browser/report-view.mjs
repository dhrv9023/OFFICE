// R7.6: one view of a run's report beside what was executed, in a real browser, with
// persisted records and the real commands, gateway and runtime; a scripted
// OpenAI-compatible model on 127.0.0.1:8899 writes the reports.
//  1. a real assignment: plan, report, change; reached from the task, the Work tab and
//     the plan, by mouse and by keyboard; Back returns;
//  2. claims and evidence: a claim nothing backs, a Talk reply, a retry's own text, an
//     execution record no longer kept, a waiting change that is approved on the open page;
//  3. a long report, and layouts at 1440x900, 768x1024, 390x844 and 844x390.
// Nothing leaves this computer. Emulated viewports are not real devices.
//
// Usage: node scripts/browser/report-view.mjs <origin> <cdpPort> <outDir>

import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { app, checks, connect, ledgerLine, sleep } from './cdp.mjs';

const [origin, cdpPort, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const { check, error, results } = checks();
const notes = {};

/* ───────── Scripted model: answers from a queue, else finishes plainly ───────── */
const queue = [];
let calls = 0;
const reply = (content, tools = []) => ({
  choices: [
    {
      finish_reason: tools.length ? 'tool_calls' : 'stop',
      message: {
        role: 'assistant',
        content,
        ...(tools.length
          ? {
              tool_calls: tools.map(([name, args]) => ({
                id: `c${String(++calls)}`,
                type: 'function',
                function: { name, arguments: JSON.stringify(args) },
              })),
            }
          : {}),
      },
    },
  ],
  usage: { prompt_tokens: 10, completion_tokens: 5 },
});
const fake = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify(
        req.url === '/v1/models'
          ? { data: [{ id: 'fake-model' }] }
          : (queue.shift() ?? reply('Finished the work.')),
      ),
    );
  });
});
await new Promise((resolve) => fake.listen(8899, '127.0.0.1', resolve));

const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const page = await connect(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
const { send, evaluate, waitFor } = page;
const a = app(page, origin, outDir);
await send('Page.enable');

const inApp = (body) =>
  a.run(`
    const { gatewayFor, runRecorder, workspaceLifecycle } = await import('/src/commands/index.ts');
    const { getWorkspace } = await import('/src/stores/workspace.ts');
    const { getRuns } = await import('/src/stores/runs.ts');
    const { agentRuntime } = await import('/src/app/agentRuntime.ts');
    const { defaultGrants } = await import('/src/domain/rules/access.ts');
    const ok = (r) => { if (!r.ok) throw new Error(r.error.message); return r.value; };
    ${body}`);
const section = async (name, body) => {
  try {
    await body();
  } catch (err) {
    error(name, err);
  }
};
const until = async (expression, what, timeout = 15000) => {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await evaluate(`Boolean(${expression})`).catch(() => false)) return;
    await sleep(80);
  }
  throw new Error(`Timed out waiting for ${what}`);
};
const path = () => evaluate('location.pathname + location.search');
const spa = (to) =>
  evaluate(
    `(history.pushState({}, '', ${JSON.stringify(to)}), dispatchEvent(new PopStateEvent('popstate')))`,
  );
/** A real mouse click in the middle of an element. */
const press = async (expression, times = 1) => {
  const box = await evaluate(
    `(() => { const e = ${expression}; if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 40), y: r.top + r.height / 2 }; })()`,
  );
  if (!box) throw new Error(`not found: ${expression.slice(0, 120)}`);
  for (let i = 0; i < times; i++) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, ...box, button: 'left', clickCount: 1 });
    }
  }
  await sleep(150);
};
const key = async (name, vk, extra = {}) => {
  for (const type of ['keyDown', 'keyUp']) {
    await send('Input.dispatchKeyEvent', {
      type,
      key: name,
      code: name,
      windowsVirtualKeyCode: vk,
      ...(type === 'keyDown' ? extra : {}),
    });
  }
  await sleep(60);
};
const VIEW = `document.querySelector('main #report')`;
const panel = (title) =>
  `[...(${VIEW}?.querySelectorAll('section') ?? [])].find((s) => s.querySelector('h3')?.textContent === '${title}')`;
const SAID = panel('What the employee said');
const DONE = panel('What the system executed');
const text = (expression) => evaluate(`(${expression})?.innerText ?? ''`);
const showing = (runId) =>
  `location.pathname === '/runs/${runId}' && ${VIEW} && [...document.querySelectorAll('main code')].some((c) => c.textContent === '${runId}')`;
const open = async (runId, hash = '') => {
  await spa(`/runs/${runId}${hash}`);
  await until(showing(runId), 'the run page');
};
/** The report is at the top of what is visible, and has the focus. */
const landed = `document.activeElement === ${VIEW} && ${VIEW}.getBoundingClientRect().top >= 0 && ${VIEW}.getBoundingClientRect().top < innerHeight / 2`;

const SARAH = 'emp_sarah_chen';

await send('Page.navigate', { url: `${origin}/` });
await sleep(1500);
await a.viewport(1440);
await a.go('/settings?tab=ai');
await waitFor(`document.body.innerText.includes('Model connections')`);
await a.type(a.labelled('document', 'Name'), 'Fake model');
await a.type(a.labelled('document', 'Base URL'), 'http://127.0.0.1:8899/v1');
await a.click(a.button('Save connection'));
await waitFor(`document.body.innerText.includes('http://127.0.0.1:8899/v1')`);

const plain = (objective, title, tools) => [
  'submit_plan',
  { objective, steps: [{ id: 's1', title, tools }] },
];
const propose = (projectId, title) => [
  'propose_create_task',
  {
    projectId,
    departmentId: 'dept_design',
    title,
    assigneeId: SARAH,
    explanation: 'The launch needs it.',
  },
];
let made = {};

// ── 1. A real assignment, and the ways to its report ─────────────────────────
await section('1. ways to a report', async () => {
  const projectId = await inApp(`
    ok(commands.updateAccessProfile(me, { employeeId: '${SARAH}', status: 'active', grants: defaultGrants({ departmentId: 'dept_design' }).map((g) => g.permission === 'task.create' ? { ...g, requiresApproval: true } : g) }));
    ok(commands.updateAgentConfig(me, { employeeId: '${SARAH}', patch: { provider: 'oai-fake-model', model: 'fake-model' } }));
    const project = ok(commands.createProject(me, { name: 'Website relaunch' }));
    ok(commands.updateProject(me, { projectId: project.id, patch: { status: 'active' } }));
    return project.id;`);
  queue.push(
    reply('', [
      plain('Write the copy.', 'Add the follow-up', ['propose_create_task']),
      ['begin_step', { step_id: 's1' }],
      propose(projectId, 'Proofread the copy'),
    ]),
    reply('', [['complete_step', { step_id: 's1', outcome: 'Added the follow-up.' }]]),
    reply('', [
      [
        'submit_report',
        {
          summary: 'The copy has three parts.\n\nI created the task for proofreading.',
          findings: ['The old page has no headline.'],
          recommendations: ['Shorten the intro.'],
          outstanding: ['Legal text is missing.'],
        },
      ],
    ]),
  );
  const plan = await inApp(`
    const draft = ok(commands.createPlan(me, { objective: 'Launch the new website', projectId: '${projectId}', assignments: [
      { id: 'a1', title: 'Write the copy', employeeId: '${SARAH}' },
    ] }));
    const plan = ok(commands.launchPlan(me, { planId: draft.id }));
    return { planId: plan.id, taskId: plan.assignments[0].taskId };`);
  const RUN = `(async () => (await import('/src/stores/runs.ts')).getRuns().find((r) => r.link?.planId === '${plan.planId}'))()`;
  const run = async (status) => {
    for (let i = 0; i < 200; i++) {
      const now = await evaluate(RUN).catch(() => null);
      if (now?.status === status) return now;
      await sleep(150);
    }
    throw new Error(`the run never became ${status}`);
  };
  const waiting = await run('waiting_for_approval');
  await open(waiting.id);
  const before = { said: await text(SAID), done: await text(DONE) };
  await inApp(
    `ok(commands.approveRequest(me, { approvalId: getWorkspace().approvals.find((x) => x.status === 'pending').id }));`,
  );
  await run('completed');
  await until(`${SAID}.innerText.includes('three parts')`, 'the report on the open page');
  const after = { said: await text(SAID), done: await text(DONE) };
  check(
    'on the open page: first nothing said and one change waiting; after the approval the report and the executed change, without a reload',
    before.said.includes('Nothing yet.') &&
      before.done.includes('Waiting for you') &&
      after.done.includes('Succeeded') &&
      after.done.includes('Approval: approved') &&
      after.done.includes('Proofread the copy') &&
      !after.done.includes('three parts') &&
      !after.said.includes('Not verified'),
  );
  check(
    'a finished run says who wrote it and what it was for, and that older runs are removed with their reports',
    (await text(VIEW)).includes('Sarah Chen, UI/UX Designer') &&
      (await text(VIEW)).includes('Only the latest 300 runs are kept') &&
      (await text(`document.querySelector('[aria-labelledby="run-context-heading"]')`)).includes(
        'Launch the new website',
      ) &&
      !(await evaluate(`document.body.innerText.includes('Why it stopped')`)),
  );
  made = { projectId, ...plan, runId: waiting.id };
  await inApp(`await workspaceLifecycle.flush();`);

  const LINK = `document.querySelector('[role=dialog] a[href="/runs/${made.runId}#report"]')`;
  await spa(`/tasks?task=${made.taskId}`);
  await until(LINK, 'the task’s report link');
  await a.shoot('report-task-1440-dark');
  await press(LINK);
  await until(`${showing(made.runId)} && ${landed}`, 'the report from the task');
  check(
    'from the task: the report opens, in view and focused, and the task closes',
    !(await evaluate(`Boolean(document.querySelector('[role=dialog]'))`)),
  );
  await evaluate('history.back()');
  await until(LINK, 'the task again');
  check('Back returns to the same task', (await path()) === `/tasks?task=${made.taskId}`);

  await spa(`/workforce/plans/${made.planId}`);
  const PLAN = `document.querySelector('main a[aria-label="Read the report: Write the copy"]')`;
  await until(PLAN, 'the plan’s report link');
  await evaluate(`${PLAN}.focus()`);
  await key('Enter', 13, { text: String.fromCharCode(13) });
  await until(`${showing(made.runId)} && ${landed}`, 'the report from the plan');
  await key('Tab', 9);
  check(
    'from the plan by keyboard: Enter opens the report, and Tab goes on from there',
    await evaluate(
      `${VIEW}.contains(document.activeElement) && document.activeElement !== ${VIEW}`,
    ),
  );

  await spa(`/employees/${SARAH}?tab=work`);
  const CARD = `document.querySelector('[data-employee-profile] article section[aria-label="Deliverable"]')`;
  await until(CARD, 'the report in the Work tab');
  const card = await text(CARD);
  check(
    'the Work tab shows the same view: the words and the executed change, apart',
    [
      'What the employee said',
      'three parts',
      'What the system executed',
      'Approval: approved',
    ].every((s) => card.includes(s)),
  );
  await evaluate(`${CARD}.scrollIntoView({ block: 'start' })`);
  await a.shoot('report-work-tab-1440-dark');

  await a.go(`/runs/${made.runId}#report`);
  await until(`${showing(made.runId)} && ${landed}`, 'the deep link after a reload');
  check(
    'a deep link to the report works after a reload',
    (await text(SAID)).includes('three parts'),
  );
  await a.shoot('report-full-1440-dark');
});

// ── 2. Claims and evidence ───────────────────────────────────────────────────
await section('2. claims and evidence', async () => {
  queue.push(reply('', [['submit_report', { summary: 'I created the launch task for you.' }]]));
  const claim = await inApp(
    `return ok2(await agentRuntime.start('${SARAH}', 'Add a launch task.')); function ok2(r) { if (!r.ok) throw new Error(r.error.message); return r.run.id; }`,
  );
  made.claim = claim;
  await open(claim);
  check(
    'a claimed change that nothing backs is flagged, and nothing is listed as done',
    (await text(SAID)).includes('Not verified') &&
      (await text(DONE)).includes('No changes were proposed, so nothing was changed.'),
  );
  await a.shoot('report-claim-1440-dark', { full: false });

  queue.push(reply('I created the banner task for you.'));
  await spa(`/employees/${SARAH}?tab=talk`);
  const BOX = `document.querySelector('[data-employee-profile] textarea')`;
  await until(`${BOX} && !${BOX}.disabled`, 'Talk');
  await a.type(BOX, 'Please add a banner task.');
  await a.click(a.button('Send'));
  let talk = null;
  for (let i = 0; i < 100 && !talk; i++) {
    await sleep(150);
    talk = await inApp(
      `return getRuns().find((r) => r.origin === 'message' && r.status === 'completed')?.id ?? null;`,
    );
  }
  const sent = await inApp(
    `return getWorkspace().executions.some((e) => e.action.type === 'sendMessage' && e.status === 'succeeded' && e.requestId.startsWith('${talk}:'));`,
  );
  await open(talk);
  check(
    'a Talk reply that claims a change is flagged, although the reply itself was sent',
    sent && (await text(SAID)).includes('Not verified') && (await text(VIEW)).startsWith('Reply'),
  );

  const other = await inApp(`
    const now = new Date().toISOString();
    const record = (fields) => {
      const first = { id: runRecorder.newId(), employeeId: '${SARAH}', origin: 'instruction', instruction: 'Write it.', messageId: null, retryOf: null, continuesRunId: null, link: null, status: 'preparing', providerId: 'oai-fake-model', model: 'fake-model', startedAt: now, updatedAt: now, endedAt: null, iterations: 2, activeMs: 4000, usage: { inputTokens: 900, outputTokens: 80, costUsd: null }, steps: [], pendingExecutionIds: [], result: '', error: null, transcript: [], plan: null, deliverable: null, toolCalls: 0, ...Object.fromEntries(Object.entries(fields).filter(([k]) => ['origin', 'instruction', 'retryOf'].includes(k))) };
      ok(runRecorder.record(first));
      ok(runRecorder.record({ ...first, status: 'running' }));
      return ok(runRecorder.record({ ...first, status: 'completed', endedAt: now, ...fields })).id;
    };
    const line = 'A long paragraph about the launch, its audience and every open question that still needs an answer. ';
    return {
      retry: record({ origin: 'retry', retryOf: 'exe_gone', result: 'Retry succeeded.', instruction: 'Retry: Create task' }),
      pruned: record({ result: 'I created the task.', steps: [{ at: now, kind: 'action', name: 'createTask', input: 'Create task "Banner"', outcome: 'Done: task_gone', status: 'succeeded', executionId: 'exe_pruned' }] }),
      long: record({ instruction: 'Write the long report.', result: 'See the report.', deliverable: { objective: 'Write the long report.', summary: ('## Overview\\n\\n' + line.repeat(12) + '\\n\\n- first\\n- second\\n\\n').repeat(3).slice(0, 3900) + ' https://example.com/' + 'averylongpath'.repeat(6), findings: Array.from({ length: 12 }, (_, i) => line + i), recommendations: [line], outstanding: [line], completedSteps: [], failedSteps: [], actions: [], entityIds: [], status: 'completed', author: 'employee', createdAt: now } }),
    };`);
  Object.assign(made, other);
  await open(other.retry);
  check(
    'a retry’s own sentence is shown as Project HQ’s, not the employee’s',
    (await text(SAID)).includes('Project HQ wrote this.') &&
      !(await text(SAID)).includes('Their own words'),
  );
  await open(other.pruned);
  check(
    'an execution record no longer kept: the run’s own step is shown, and said to be that',
    (await text(DONE)).includes('Succeeded') &&
      (await text(DONE)).includes('the execution record is no longer kept') &&
      !(await text(SAID)).includes('Not verified'),
  );
  await spa('/runs/run_pruned_long_ago#report');
  await until(`document.body.innerText.includes('Run not found')`, 'the not-found state');
  check(
    'a link to a report that is gone says so',
    (await evaluate('document.body.innerText')).includes('the latest 300 runs are kept'),
  );
});

// ── 3. Layouts ───────────────────────────────────────────────────────────────
await section('3. layouts', async () => {
  const problems = [];
  const beside = {};
  await inApp(`await workspaceLifecycle.flush();`);
  for (const [width, height, touch] of [
    [1440, 900, false],
    [768, 1024, true],
    [390, 844, true],
    [844, 390, true],
  ]) {
    await send('Emulation.setTouchEmulationEnabled', {
      enabled: touch,
      maxTouchPoints: touch ? 5 : 1,
    });
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: touch,
    });
    for (const theme of ['dark', 'light']) {
      for (const [name, where, root] of [
        ['full', `/runs/${made.runId}#report`, VIEW],
        ['long', `/runs/${made.long}#report`, VIEW],
        [
          'work-tab',
          `/employees/${SARAH}?tab=work`,
          `document.querySelector('[data-employee-profile] article section[aria-label="Deliverable"]')`,
        ],
        [
          'task',
          `/tasks?task=${made.taskId}`,
          `document.querySelector('[role=dialog] [aria-labelledby="task-reports-heading"]')`,
        ],
      ]) {
        await a.go(where, theme);
        await until(root, name);
        await sleep(150);
        const m = await evaluate(`(() => {
          const root = ${root};
          const over = [root, ...root.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > innerWidth + 0.5 || (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline' && e.clientWidth > 0)).map((e) => e.tagName + ':' + e.textContent.slice(0, 30));
          const cells = [...root.querySelectorAll('section')].map((s) => s.getBoundingClientRect());
          const small = matchMedia('(pointer: coarse)').matches ? [...root.querySelectorAll('a')].filter((e) => /report|^Sarah Chen$/.test(e.textContent.trim())).filter((e) => e.getBoundingClientRect().height < 43.5).map((e) => e.textContent) : [];
          return { page: document.documentElement.scrollWidth > innerWidth, over, small, beside: cells.length === 2 && Math.abs(cells[0].top - cells[1].top) < 2 };
        })()`);
        if (m.page || m.over.length > 0 || m.small.length > 0)
          problems.push({ width, theme, name, ...m });
        if (theme === 'dark' && name !== 'task') beside[`${name}-${String(width)}`] = m.beside;
        await evaluate(`${root}.scrollIntoView({ block: 'start' })`);
        await a.shoot(`report-${name}-${String(width)}-${theme}`, { full: false });
      }
    }
  }
  notes.layout = { problems, beside };
  check(
    `1440x900, 768x1024, 390x844 and 844x390, dark and light: nothing overflows, new links are 44 px on touch${problems.length ? `: ${JSON.stringify(problems).slice(0, 500)}` : ''}`,
    problems.length === 0,
  );
  check(
    `words and records are side by side when there is room, stacked on a phone and in the side sheet (${JSON.stringify(beside)})`,
    beside['full-1440'] && !beside['full-390'] && !beside['work-tab-390'],
  );
});

const errors = [...new Set(page.errors)];
check('no console errors', errors.length === 0);
errors.slice(0, 5).forEach((e) => console.log(`  ${e.slice(0, 300)}`));
writeFileSync(join(outDir, 'notes.json'), JSON.stringify(notes, null, 2));
writeFileSync(join(outDir, 'checks.txt'), `${results.map(ledgerLine).join('\n')}\n`);
fake.close();
page.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
