// R7.5: inspecting a failed run, in a real browser, with persisted records, the real
// commands and runtime, and a scripted OpenAI-compatible model on 127.0.0.1:8899.
//  1. ways in: Needs you, the employee's Work tab, the plan page, a deep link;
//  2. full context: every link, and back to the same run; the task over the run;
//  3. partial context, unknown and malformed causes, missing records, pruned runs;
//  4. history: resolved by its task; by its plan closing;
//  5. recovery: continue and retry through the real commands, once however often they
//     are pressed; not offered when they would be refused or the work is settled;
//  6. keyboard only, and layouts at 1440, 768, 390 and 360 (no overflow, 44 px targets).
// Nothing leaves this computer. Emulated viewports are not real devices.
//
// Usage: node scripts/browser/failure-inspection.mjs <origin> <cdpPort> <outDir>

import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { app, checks, connect, ledgerLine, sleep } from './cdp.mjs';

const [origin, cdpPort, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const { check, error, results } = checks();
const notes = {};

/* ───────── Scripted model: says it is done; counts what it was asked ───────── */
let chats = 0;
let hold = null;
const fake = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    const send = (body) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/v1/models') {
      send({ data: [{ id: 'fake-model' }] });
      return;
    }
    chats += 1;
    const answer = () => {
      send({
        choices: [
          { finish_reason: 'stop', message: { role: 'assistant', content: 'Finished the work.' } },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      });
    };
    if (hold === 'next') hold = answer;
    else answer();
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
    const { gatewayFor, runRecorder } = await import('/src/commands/index.ts');
    const { getWorkspace } = await import('/src/stores/workspace.ts');
    const { getRuns } = await import('/src/stores/runs.ts');
    const { defaultGrants } = await import('/src/domain/rules/access.ts');
    const ok = (r) => { if (!r.ok) throw new Error(r.error.message); return r.value; };
    /** A validated run record, written by the recorder the runtime uses. */
    const recordRun = (fields, during) => {
      const now = new Date().toISOString();
      const first = { id: runRecorder.newId(), employeeId: 'emp_sarah_chen', origin: 'instruction', instruction: 'Write the launch copy.', messageId: null, retryOf: null, continuesRunId: null, link: null, status: 'preparing', providerId: 'oai-fake-model', model: 'fake-model', startedAt: now, updatedAt: now, endedAt: null, iterations: 2, activeMs: 4000, usage: { inputTokens: 900, outputTokens: 80, costUsd: null }, steps: [], pendingExecutionIds: [], result: '', error: null, transcript: [], plan: null, deliverable: null, toolCalls: 0,
        ...Object.fromEntries(Object.entries(fields).filter(([k]) => ['employeeId', 'origin', 'instruction', 'link'].includes(k))) };
      ok(runRecorder.record(first));
      return ok(runRecorder.record({ ...first, status: 'failed', endedAt: now, error: { code: 'rate_limited', message: 'Too many requests: the provider asked to wait.' }, ...fields, ...(during?.(first) ?? {}) }));
    };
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
const WHY = `document.querySelector('section[aria-label="Why it stopped"]')`;
const WHAT = `document.querySelector('[aria-labelledby="run-context-heading"]')`;
const CAN = `document.querySelector('section[aria-label="What you can do"]')`;
const entry = (label) => `${WHAT}.querySelector('[data-relation="${label}"]')`;
const text = (expression) => evaluate(`(${expression})?.innerText ?? ''`);
const quality = (label) => evaluate(`${entry(label)}?.dataset.quality ?? null`);
const spa = (to) =>
  evaluate(
    `(history.pushState({}, '', ${JSON.stringify(to)}), dispatchEvent(new PopStateEvent('popstate')))`,
  );
/** The page of exactly this run is drawn (not the previous one still on screen). */
const showing = (runId) =>
  `location.pathname === '/runs/${runId}' && ${WHY} && [...document.querySelectorAll('main code')].some((c) => c.textContent === '${runId}')`;
const open = async (runId) => {
  await spa(`/runs/${runId}`);
  await until(showing(runId), 'the run page');
};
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
const back = async (runId) => {
  await evaluate('history.back()');
  await until(showing(runId), 'the same run after Back');
};
const buttonsOffered = () =>
  evaluate(`[...(${CAN}?.querySelectorAll('button') ?? [])].map((b) => b.textContent.trim())`);

const SARAH = 'emp_sarah_chen';
const RYAN = 'emp_ryan_miller';

await send('Page.navigate', { url: `${origin}/` });
await sleep(1500);
await a.viewport(1440);
await a.go('/settings?tab=ai');
await waitFor(`document.body.innerText.includes('Model connections')`);
await a.type(a.labelled('document', 'Name'), 'Fake model');
await a.type(a.labelled('document', 'Base URL'), 'http://127.0.0.1:8899/v1');
await a.click(a.button('Save connection'));
await waitFor(`document.body.innerText.includes('http://127.0.0.1:8899/v1')`);

const made = await inApp(`
  for (const [employeeId, departmentId] of [['${SARAH}', 'dept_design'], ['${RYAN}', 'dept_frontend']]) {
    ok(commands.updateAccessProfile(me, { employeeId, status: 'active', grants: defaultGrants({ departmentId }) }));
    ok(commands.updateAgentConfig(me, { employeeId, patch: { provider: 'oai-fake-model', model: 'fake-model' } }));
  }
  const project = ok(commands.createProject(me, { name: 'Website relaunch' }));
  ok(commands.updateProject(me, { projectId: project.id, patch: { status: 'active' } }));
  const launch = (objective, id) => {
    const draft = ok(commands.createPlan(me, { objective, projectId: project.id, assignments: [
      { id: 'a1', title: 'Write the copy for ' + id, employeeId: '${SARAH}' },
    ] }));
    const plan = ok(commands.launchPlan(me, { planId: draft.id }));
    // In the same turn, so the app's driver finds the assignment already run.
    const run = recordRun({
      link: { kind: 'assignment', planId: plan.id, assignmentId: 'a1' },
      steps: [
        { at: new Date().toISOString(), kind: 'read', name: 'list_projects', input: '', outcome: '1 project', status: 'ok', executionId: null },
      ],
      plan: { objective: 'Write the copy.', createdAt: plan.createdAt, updatedAt: plan.createdAt, steps: ['completed', 'cancelled'].map((status, i) => ({ id: 's' + (i + 1), title: i ? 'Write it' : 'Read the brief', description: '', expectedOutput: '', tools: ['list_projects'], dependsOn: [], risk: 'read_only', needsApproval: false, status, toolCalls: 1, failures: 0, executionIds: [], outcome: i ? 'The run ended before it.' : 'Read.', startedAt: null, endedAt: null })) },
    });
    return { planId: plan.id, taskId: plan.assignments[0].taskId, runId: run.id };
  };
  const main = launch('Launch the new website with a clear story for existing customers', 'the website');
  const done = launch('Announce the autumn event', 'the event');
  const closed = launch('Refresh the price list', 'prices');
  const oneOff = recordRun({ error: { code: 'provider_error', message: 'Scripted failure for the test.' }, instruction: 'Summarise the website project.' });
  const malformed = recordRun({ error: { code: 'constructor', message: '' } });
  const orphan = recordRun({ link: { kind: 'assignment', planId: 'cpl_gone', assignmentId: 'a1' } });
  const talk = recordRun({ origin: 'message', instruction: 'Hello?' });
  // A request the workflow really refuses (to do → in review), recorded by the gateway.
  const task = ok(commands.createTask(me, { projectId: project.id, departmentId: 'dept_frontend', title: 'Build the header', assigneeId: '${RYAN}' }));
  let executionId = null;
  const action = recordRun({ employeeId: '${RYAN}', instruction: 'Submit the header.' }, (first) => {
    const { execution } = ok(gatewayFor('${RYAN}').request({ type: 'changeTaskStatus', input: { taskId: task.id, status: 'in_review' } }, { requestId: first.id + ':review' }));
    executionId = execution.id;
    return { steps: [{ at: first.startedAt, kind: 'action', name: 'changeTaskStatus', input: execution.summary, outcome: execution.error?.message ?? '', status: execution.status, executionId: execution.id }] };
  });
  return { projectId: project.id, main, done, closed, oneOff: oneOff.id, malformed: malformed.id, orphan: orphan.id, talk: talk.id, headerTask: task.id, action: action.id, executionId };`);
notes.made = made;
const MAIN = made.main.runId;
/** The whole stored record, keys in order (a reload may read them back in another order). */
const recordOf = (runId) =>
  inApp(
    `const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
     return JSON.stringify(sorted(getRuns().find((r) => r.id === '${runId}')));`,
  );
const mainBefore = await recordOf(MAIN);
const everything = () =>
  inApp(
    `return JSON.stringify([getRuns(), getWorkspace().executions, getWorkspace().tasks, getWorkspace().plans]);`,
  );
await inApp(
  `const { workspaceLifecycle } = await import('/src/commands/index.ts'); await workspaceLifecycle.flush();`,
);

// ── 1. Ways in ───────────────────────────────────────────────────────────────
await section('1. ways in', async () => {
  await a.go('/office');
  await until(
    `document.querySelector('nav[aria-label="Main"] button[aria-label^="Needs you"]')`,
    'the office',
  );
  await press(`document.querySelector('nav[aria-label="Main"] button[aria-label^="Needs you"]')`);
  const ITEMS = `[...document.querySelectorAll('section[aria-label="Failed work"] li')]`;
  await until(`${ITEMS}.length > 0`, 'Needs you');
  const listed = await evaluate(`${ITEMS}.map((li) => li.innerText)`);
  await press(
    `${ITEMS}.find((li) => li.innerText.includes('Scripted failure')).querySelector('button')`,
  );
  await until(WHY, 'the run from Needs you');
  check(
    `from Needs you: ${String(listed.length)} failed runs listed, and the chosen one opens`,
    listed.length >= 7 && (await path()) === `/runs/${made.oneOff}`,
  );
  await spa(`/employees/${SARAH}?tab=work`);
  const LINK = `document.querySelector('[data-employee-profile] a[href="/runs/${made.oneOff}"]')`;
  await until(LINK, 'the Work tab’s run history');
  await press(LINK);
  await until(
    `location.pathname === '/runs/${made.oneOff}' && ${WHY}`,
    'the run from the Work tab',
  );
  check('from the employee’s Work tab, the run opens', true);
  await spa(`/workforce/plans/${made.main.planId}`);
  const RUN = `document.querySelector('main a[href="/runs/${MAIN}"]')`;
  await until(RUN, 'the plan’s runs');
  await press(RUN);
  await until(`location.pathname === '/runs/${MAIN}' && ${WHY}`, 'the run from the plan');
  check('from its plan, the run opens', true);
  await a.go(`/runs/${MAIN}`);
  await until(WHY, 'the run after a reload');
  await until(`${CAN}.innerText.includes('Continue assignment')`, 'Continue after the reload');
  check(
    'a deep link after a reload shows the same persisted failure, and offers Continue once the model connections load',
    (await text(WHY)).includes('Too many requests') && (await recordOf(MAIN)) === mainBefore,
  );
});

// ── 2. Full context ──────────────────────────────────────────────────────────
await section('2. full context', async () => {
  const before = await everything();
  await open(MAIN);
  const why = await text(WHY);
  check(
    'a known cause: category, recorded words, the code it was read from, its own steps, not resolved',
    [
      'Failed',
      'Rate limited',
      'Too many requests',
      'rate_limited',
      '1 of 2 completed, 1 not done',
      'Not resolved.',
    ].every((s) => why.includes(s)),
  );
  const qualities = {};
  for (const label of ['Employee', 'Project', 'Plan', 'Task'])
    qualities[label] = await quality(label);
  const what = await text(WHAT);
  check(
    `full context, and how each link is known (${JSON.stringify(qualities)})`,
    JSON.stringify(qualities) ===
      JSON.stringify({ Employee: 'direct', Project: 'derived', Plan: 'direct', Task: 'derived' }) &&
      [
        'Sarah Chen',
        'UI/UX Designer',
        'Website relaunch',
        'Launched',
        'Needs you',
        'To do',
        'Owner now',
      ].every((s) => what.includes(s)),
  );
  for (const [label, target] of [
    ['Employee', `/employees/${SARAH}`],
    ['Project', `/projects/${made.projectId}`],
    ['Plan', `/workforce/plans/${made.main.planId}`],
  ]) {
    await press(`${entry(label)}.querySelector('a')`);
    await until(`location.pathname === '${target}'`, `${label}`);
    await sleep(300);
    const broken = await evaluate(
      `document.body.innerText.includes('This page hit a problem') || document.body.innerText.includes('not found')`,
    );
    await back(MAIN);
    check(`${label} opens its own page, and Back returns to the same run`, !broken);
  }
  await press(`${entry('Task')}.querySelector('button')`);
  await until(
    `location.search.includes('${made.main.taskId}') && [...document.querySelectorAll('[role=dialog]')].some((d) => d.innerText.includes('Write the copy for the website'))`,
    'the task',
  );
  await key('Escape', 27);
  await until(`location.search === '' && location.pathname === '/runs/${MAIN}'`, 'the run again');
  check(
    'the task opens over the run, and Escape is back on the same run',
    (await text(WHY)).includes('Too many requests'),
  );
  check(
    'looking at it changed no record and asked the model nothing',
    (await everything()) === before && chats === 0,
  );
  await a.shoot('failure-full-1440-dark', { full: false });
});

// ── 3. Partial context, unknown causes, missing records ──────────────────────
await section('3. partial and unknown', async () => {
  await open(made.oneOff);
  const why = await text(WHY);
  check(
    'an unknown cause is called that, with what is recorded and no guess (the instruction names a project; none is linked)',
    why.includes('Unknown cause') &&
      why.includes('Scripted failure for the test.') &&
      why.includes('does not identify a specific cause') &&
      (await text(entry('Project'))).includes('No project is linked') &&
      (await text(entry('Plan'))).includes('No plan is linked') &&
      (await text(entry('Task'))).includes('No task is linked'),
  );
  await a.shoot('failure-unknown-1440-dark');
  await open(made.malformed);
  check(
    'a malformed cause with no words does not break the page',
    (await text(WHY)).includes('Unknown cause') &&
      (await text(WHY)).includes('No description was recorded.'),
  );
  await open(made.orphan);
  check(
    'a plan that no longer exists: said so, the rest unknown, the failure still readable',
    (await text(entry('Plan'))).includes('no longer exists') &&
      (await text(entry('Task'))).includes('Unknown') &&
      (await text(entry('Project'))).includes('Unknown') &&
      (await text(WHY)).includes('Too many requests'),
  );
  await spa('/runs/run_pruned_long_ago');
  await until(`document.body.innerText.includes('Run not found')`, 'the not-found state');
  check(
    'a run no longer kept: says so, and rebuilds nothing',
    (await evaluate('document.body.innerText')).includes('the latest 300 runs are kept') &&
      !(await evaluate(`Boolean(${WHAT})`)),
  );
});

// ── 4. History ───────────────────────────────────────────────────────────────
await section('4. history', async () => {
  const runId = made.done.runId;
  const before = await recordOf(runId);
  await open(runId);
  const offered = await buttonsOffered();
  await inApp(
    `for (const status of ['in_progress', 'in_review', 'done']) ok(commands.changeTaskStatus(me, { taskId: '${made.done.taskId}', status }));`,
  );
  await until(
    `${WHY}.querySelector('[data-resolution]').dataset.resolution === 'task_completed'`,
    'the resolution',
  );
  check(
    'its task is done later: resolved on the open page, the failure and its words stay, Continue is withdrawn',
    offered.includes('Continue assignment') &&
      (await text(WHY)).includes('Its task is done.') &&
      (await text(WHY)).includes('Too many requests') &&
      (await text(entry('Task'))).includes('Done') &&
      (await buttonsOffered()).length === 0 &&
      (await recordOf(runId)) === before,
  );
  await a.shoot('failure-resolved-1440-dark');
  await inApp(`ok(commands.closePlan(me, { planId: '${made.closed.planId}' }));`);
  await open(made.closed.runId);
  check(
    'a closed plan keeps its context and resolves the failure',
    (await text(entry('Plan'))).includes('Closed') &&
      (await text(WHY)).includes('Its plan was closed.') &&
      (await buttonsOffered()).length === 0,
  );
});

// ── 5. Recovery through the real commands ────────────────────────────────────
await section('5. recovery', async () => {
  await open(made.talk);
  check(
    'a conversation offers no action, and says why',
    (await buttonsOffered()).length === 0 &&
      (await text(CAN)).includes('Only assignments can be continued.'),
  );
  await inApp(
    `ok(commands.updateAccessProfile(me, { employeeId: '${SARAH}', status: 'suspended', grants: getWorkspace().accessProfiles['${SARAH}'].grants }));`,
  );
  await open(MAIN);
  const without = await buttonsOffered();
  const reason = await text(CAN);
  await inApp(
    `ok(commands.updateAccessProfile(me, { employeeId: '${SARAH}', status: 'active', grants: getWorkspace().accessProfiles['${SARAH}'].grants }));`,
  );
  await until(`[...${CAN}.querySelectorAll('button')].length === 1`, 'Continue again');
  check(
    'without AI access Continue is not offered, with the reason; with access it is',
    without.length === 0 &&
      reason.includes('AI access is suspended.') &&
      (await buttonsOffered()).join() === 'Continue assignment',
  );

  hold = 'next';
  await press(`${CAN}.querySelector('button')`, 5);
  await until(
    `document.querySelector('main') && ${CAN}?.innerText.includes('Continued in')`,
    'the continuation',
  );
  const during = await inApp(
    `return getRuns().filter((r) => r.continuesRunId === '${MAIN}').map((r) => r.status);`,
  );
  // Leave before it ends: the app must not pull the founder back.
  await spa('/projects');
  for (let i = 0; i < 100 && typeof hold !== 'function'; i++) await sleep(100);
  if (typeof hold !== 'function') throw new Error('the model was never asked');
  hold();
  hold = null;
  await sleep(1500);
  const after = await inApp(
    `return getRuns().filter((r) => r.continuesRunId === '${MAIN}').map((r) => ({ id: r.id, status: r.status, link: r.link }));`,
  );
  check(
    `Continue pressed 5 times starts one real run for the same assignment (${JSON.stringify(during)}), and leaving is respected (${await path()})`,
    during.length === 1 &&
      after.length === 1 &&
      after[0].link.planId === made.main.planId &&
      (await path()) === '/projects' &&
      chats >= 1,
  );
  await open(MAIN);
  check(
    'the original failure is unchanged and names the run that continues it',
    (await recordOf(MAIN)) === mainBefore &&
      (await text(WHY)).includes('Too many requests') &&
      (await evaluate(`${WHY}.querySelector('[data-resolution] a')?.getAttribute('href')`)) ===
        `/runs/${after[0].id}` &&
      (await buttonsOffered()).length === 0,
  );

  const asked = chats;
  const actionBefore = await recordOf(made.action);
  await inApp(
    `ok(commands.changeTaskStatus(me, { taskId: '${made.headerTask}', status: 'in_progress' }));`,
  );
  await open(made.action);
  const ITEM = `${CAN}.querySelector('[data-failed-action="${made.executionId}"]')`;
  await press(`${ITEM}.querySelector('button')`, 5);
  await until(`${ITEM}.innerText.includes('Retried: succeeded')`, 'the retry');
  const retried = await inApp(
    `return { runs: getRuns().filter((r) => r.retryOf === '${made.executionId}').length, executions: getWorkspace().executions.filter((e) => e.retryOf === '${made.executionId}').length, original: getWorkspace().executions.find((e) => e.id === '${made.executionId}').status, task: getWorkspace().tasks['${made.headerTask}'].status };`,
  );
  check(
    `Retry pressed 5 times runs the action once, for real (${JSON.stringify(retried)}); the failed run and its record stay`,
    retried.runs === 1 &&
      retried.executions === 1 &&
      retried.original === 'failed' &&
      retried.task === 'in_review' &&
      (await recordOf(made.action)) === actionBefore &&
      chats === asked,
  );
  await a.shoot('failure-retried-1440-dark');
});

// ── 6. Keyboard and layouts ──────────────────────────────────────────────────
await section('6. keyboard and layouts', async () => {
  await open(made.oneOff);
  await evaluate(`${WHY}.closest('main')?.focus?.(); document.activeElement.blur();`);
  const reached = [];
  for (let i = 0; i < 40 && reached.length < 12; i++) {
    await key('Tab', 9);
    const now = await evaluate(
      `(() => { const e = document.activeElement; const inside = ${WHY}.contains(e) || ${WHAT}.contains(e); const s = getComputedStyle(e); return { inside, name: e.textContent.trim(), ring: s.outlineStyle !== 'none' || s.boxShadow !== 'none' }; })()`,
    );
    if (now.inside) reached.push(now);
    if (now.name === 'Sarah Chen') break;
  }
  notes.keyboard = reached;
  await key('Enter', 13, { text: String.fromCharCode(13) });
  await until(`location.pathname === '/employees/${SARAH}'`, 'the profile by keyboard');
  await back(made.oneOff);
  check(
    `keyboard only: Tab reaches ${reached.map((r) => r.name).join(', ')} with a visible focus ring, Enter follows the link`,
    reached.length >= 2 && reached.every((r) => r.ring),
  );

  const problems = [];
  for (const [width, height, touch] of [
    [1440, 900, false],
    [768, 1024, true],
    [390, 844, true],
    [360, 640, true],
  ]) {
    await send('Emulation.setTouchEmulationEnabled', {
      enabled: touch,
      maxTouchPoints: touch ? 5 : 1,
    });
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: touch && width < 700,
    });
    for (const theme of ['dark', 'light']) {
      for (const [name, runId] of [
        ['settled', MAIN],
        ['unknown', made.oneOff],
      ]) {
        await a.go(`/runs/${runId}`, theme);
        await until(WHY, 'the run');
        if (name === 'unknown') {
          await until(`${CAN}.innerText.includes('Continue assignment')`, 'the connections');
        }
        const m = await evaluate(`(() => {
          const over = [...document.querySelectorAll('main *')].filter((e) => (${WHY}.contains(e) || ${WHAT}.contains(e)) && (e.getBoundingClientRect().right > innerWidth + 0.5 || e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline' && e.clientWidth > 0)).length;
          const small = matchMedia('(pointer: coarse)').matches ? [${CAN}, ${WHAT}].flatMap((s) => [...s.querySelectorAll('button, dl a')]).filter((e) => e.getBoundingClientRect().height < 43.5).map((e) => e.textContent.trim()) : [];
          return { page: document.documentElement.scrollWidth > innerWidth, over, small, h: [...document.querySelectorAll('main h1, main h2, main h3')].map((h) => h.tagName).join('') };
        })()`);
        if (m.page || m.over > 0 || m.small.length > 0 || !m.h.startsWith('H1'))
          problems.push({ width, theme, name, ...m });
        await evaluate(`${WHY}.scrollIntoView({ block: 'start' })`);
        await a.shoot(`failure-${name}-${String(width)}-${theme}`);
      }
    }
  }
  notes.layout = problems;
  check(
    `1440, 768, 390 and 360 wide, dark and light: nothing overflows, 44 px targets on touch${problems.length ? `: ${JSON.stringify(problems).slice(0, 400)}` : ''}`,
    problems.length === 0,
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
