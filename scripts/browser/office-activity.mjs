// R7.2: the office shows the R7.1 activity rule, from real records, in a real
// browser. Runs are real (the runtime and a scripted OpenAI-compatible model on
// 127.0.0.1:8899); tasks, meetings and approvals are made with the commands.
//  1. assigned work without a run: assigned marker, never typing;
//  2. a blocked task: blocked marker;
//  3. a real run: working marker and typing while it runs, and only then;
//  4. a request for approval: hourglass, typing stops, one pulse on entry;
//  5. a meeting does not hide the approval; deciding it ends the run, typing stays off;
//  6. a failed run: failed marker, distinct from blocked; seen in this browser removes it;
//  7. nothing accumulates: the same game, sprites stay in place, no extra tweens
//     after many status changes; the employee card still opens; screenshots at
//     1440, 768 and 390;
//  8. reduced motion: no pulse;
//  9. (R7.3) the words agree with the sprites everywhere: the office inspector at
//     every stage, and People, the profile, the Dashboard and New work at the end.
// Emulated viewports are not real devices.
//
// Usage: node scripts/browser/office-activity.mjs <origin> <cdpPort> <outDir>

import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { app, checks, connect, ledgerLine, sleep } from './cdp.mjs';

const [origin, cdpPort, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const { check, skip, error, results } = checks();
const notes = {};

/* ───────── Scripted model: each chat takes the next behaviour ───────── */
let callId = 0;
const call = (name, args) => ({
  id: `call_${String(++callId)}`,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
const reply = (calls) => ({
  choices: [
    {
      finish_reason: calls.length ? 'tool_calls' : 'stop',
      message: { role: 'assistant', content: calls.length ? '' : 'Done.', tool_calls: calls },
    },
  ],
  usage: { prompt_tokens: 100, completion_tokens: 20 },
});
let projectId = '';
const BEHAVIOURS = {
  report: () =>
    reply([
      call('submit_plan', {
        objective: 'Review.',
        steps: [{ id: 's1', title: 'Look', tools: ['list_projects'] }],
      }),
      call('begin_step', { step_id: 's1' }),
      call('list_projects', {}),
      call('complete_step', { step_id: 's1', outcome: 'Done.' }),
      call('submit_report', { summary: 'Reviewed.' }),
    ]),
  approval: () =>
    reply([
      call('submit_plan', {
        objective: 'Plan the launch.',
        steps: [{ id: 's1', title: 'Propose', tools: ['propose_create_task'] }],
      }),
      call('begin_step', { step_id: 's1' }),
      call('propose_create_task', {
        projectId,
        departmentId: 'dept_management',
        title: 'Prepare launch checklist',
        assigneeId: 'emp_alex_morgan',
        explanation: 'Needed for the launch.',
      }),
    ]),
  // After a decision the run continues; it ends its step and reports.
  finish: () =>
    reply([
      call('complete_step', { step_id: 's1', outcome: 'Proposed.' }),
      call('submit_report', { summary: 'Proposed the checklist.' }),
    ]),
};
const queue = [];
let held = null;
const fake = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'fake-model' }] }));
      return;
    }
    const next = queue.shift() ?? 'report';
    if (next === 'fail') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Scripted failure for the test.' } }));
      return;
    }
    if (next.startsWith('hold:')) {
      // Keeps the run genuinely running until released.
      held = (behaviour) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(BEHAVIOURS[behaviour]()));
      };
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(BEHAVIOURS[next]()));
  });
});
await new Promise((resolve) => fake.listen(8899, '127.0.0.1', resolve));

const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const page = await connect(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
const { send, evaluate, waitFor } = page;
const a = app(page, origin, outDir);
await send('Page.enable');

const inApp = (body) =>
  evaluate(`(async () => {
    const { commands } = await import('/src/commands/index.ts');
    const { USER_ACTOR: me } = await import('/src/domain/types/actor.ts');
    const { getWorkspace } = await import('/src/stores/workspace.ts');
    const { getRuns } = await import('/src/stores/runs.ts');
    const ok = (r) => { if (!r.ok) throw new Error(r.error.message); return r.value; };
    ${body}
  })()`);
const scene = () => evaluate('window.__projectHqOffice?.state() ?? null');
const sprite = async (id) => (await scene())?.employees?.[id] ?? null;
const until = async (expression, timeout = 20000) => {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await evaluate(expression).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for: ${expression.slice(0, 160)}`);
};
const runStatus = (id) =>
  inApp(`return getRuns().filter((r) => r.employeeId === '${id}').at(-1)?.status ?? null;`);
const untilRun = async (id, status, timeout = 20000) => {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if ((await runStatus(id)) === status) return;
    await sleep(100);
  }
  throw new Error(`${id}'s run never reached ${status} (last: ${String(await runStatus(id))})`);
};
const untilBubble = (id, bubble, timeout = 8000) =>
  until(
    `window.__projectHqOffice?.state()?.employees?.['${id}']?.bubble === ${JSON.stringify(bubble)}`,
    timeout,
  );
/** R7.3: the words every list uses for each office marker (one table, workforceActivity.ts). */
const WORDS = {
  'bubble.working': 'Working',
  'bubble.assigned': 'Assigned',
  'bubble.failed': 'Run failed',
  'bubble.blocked': 'Blocked',
  'bubble.agent.waiting_for_approval': 'Needs your approval',
  'bubble.agent.unavailable': 'Suspended',
  'bubble.meeting': 'In a meeting',
};
/** Each person's status words in a list (rows hold the name and the label). */
const labelsIn = (scope) =>
  evaluate(`(() => {
    const root = ${scope};
    if (!root) return null;
    const out = {};
    for (const li of root.querySelectorAll('li')) {
      const text = li.innerText;
      for (const name of ['Alex Morgan', 'Sarah Chen', 'Ryan Miller', 'Daniel Kim', 'Emma Wilson']) {
        if (!text.includes(name) || out[name]) continue;
        const words = ["Working","Assigned","Run failed","Blocked","Needs your approval","Suspended","In a meeting","Available"];
        out[name] = words.find((word) => [...li.querySelectorAll('span')].some((span) => span.textContent.trim() === word)) ?? null;
      }
    }
    return out;
  })()`);
const PEOPLE_IDS = {
  'Alex Morgan': 'emp_alex_morgan',
  'Sarah Chen': 'emp_sarah_chen',
  'Ryan Miller': 'emp_ryan_miller',
  'Daniel Kim': 'emp_daniel_kim',
  'Emma Wilson': 'emp_emma_wilson',
};
/** What each person's sprite shows, in the lists' words. */
const expectedWords = async () => {
  const employees = (await scene()).employees;
  return Object.fromEntries(
    Object.entries(PEOPLE_IDS).map(([name, id]) => [
      name,
      WORDS[employees[id].bubble] ?? 'Available',
    ]),
  );
};
const INSPECTOR = `document.querySelector('aside[aria-label="Office inspector"]')`;
/** R7.3: the inspector says, for everyone, what their sprite shows. */
const inspectorAgrees = async (stage) => {
  const expected = await expectedWords();
  const shown = await labelsIn(INSPECTOR);
  notes[`agree-${stage}`] = { expected, shown };
  check(
    `(R7.3) ${stage}: the office inspector says what every sprite shows (${Object.entries(expected)
      .map(([n, w]) => `${n.split(' ')[0]} ${w}`)
      .join(', ')})`,
    JSON.stringify(shown) === JSON.stringify(expected),
  );
};

const section = async (name, body) => {
  try {
    await body();
  } catch (err) {
    error(name, err);
  }
};

const ALEX = 'emp_alex_morgan';
const SARAH = 'emp_sarah_chen';
const RYAN = 'emp_ryan_miller';
const DANIEL = 'emp_daniel_kim';
const EMMA = 'emp_emma_wilson';

await send('Page.navigate', { url: `${origin}/` });
await sleep(1500);
await a.viewport(1440);
await evaluate(`localStorage.setItem('project-hq:office-intro-seen', 'true')`);

// ── Setup: a model connection, two AI employees, a project ──────────────────
await a.go('/settings?tab=ai');
await waitFor(`document.body.innerText.includes('Model connections')`);
await a.type(a.labelled('document', 'Name'), 'Fake model');
await a.type(a.labelled('document', 'Base URL'), 'http://127.0.0.1:8899/v1');
await a.click(a.button('Save connection'));
await waitFor(`document.body.innerText.includes('http://127.0.0.1:8899/v1')`);
projectId = await inApp(`
  const { defaultGrants } = await import('/src/domain/rules/access.ts');
  for (const [employeeId, departmentId] of [['${ALEX}', 'dept_management'], ['${SARAH}', 'dept_design']]) {
    ok(commands.updateAccessProfile(me, { employeeId, status: 'active', grants: defaultGrants({ departmentId }) }));
    ok(commands.updateAgentConfig(me, { employeeId, patch: { provider: 'oai-fake-model', model: 'fake-model' } }));
  }
  const project = ok(commands.createProject(me, { name: 'Launch' }));
  ok(commands.updateProject(me, { projectId: project.id, patch: { status: 'active' } }));
  return project.id;`);
await a.go('/office');
await waitFor(`window.__projectHqOffice?.state()?.employees?.['${RYAN}']`, 30000);
await sleep(800);
const game0 = (await scene()).gameId;
const where0 = await sprite(RYAN);

// ── 1–2. Assigned without a run; blocked ────────────────────────────────────
const tasks = await inApp(`
  const make = (title, assigneeId, departmentId) => ok(commands.createTask(me, { projectId: '${projectId}', departmentId, title, assigneeId })).id;
  const ryan = make('Build header', '${RYAN}', 'dept_frontend');
  ok(commands.changeTaskStatus(me, { taskId: ryan, status: 'in_progress' }));
  const daniel = make('Ship report', '${DANIEL}', 'dept_backend');
  ok(commands.changeTaskStatus(me, { taskId: daniel, status: 'blocked', reason: 'Waiting for data' }));
  return { ryan, daniel };`).catch((err) => {
  notes.taskSetup = String(err);
  return null;
});
await section('1–2. assigned and blocked', async () => {
  await untilBubble(RYAN, 'bubble.assigned');
  const ryan = await sprite(RYAN);
  check(
    `a task in progress with no AI run: assigned marker, no typing (${ryan.bubble}, typing ${String(ryan.typing)})`,
    ryan.bubble === 'bubble.assigned' && !ryan.typing,
  );
  await untilBubble(DANIEL, 'bubble.blocked');
  check('a blocked task: the blocked marker', (await sprite(DANIEL)).bubble === 'bubble.blocked');
});

// ── 3–5. A real run: working, then a request for approval, then a meeting ───
await section('3–5. real run, approval, meeting', async () => {
  queue.length = 0;
  queue.push('hold:');
  await inApp(
    `const { agentRuntime } = await import('/src/app/agentRuntime.ts'); void agentRuntime.start('${ALEX}', 'Plan the launch.'); return true;`,
  );
  await untilRun(ALEX, 'running');
  await until(`window.__projectHqOffice?.state()?.employees?.['${ALEX}']?.typing === true`);
  const working = await sprite(ALEX);
  const others = await scene();
  check(
    `a real run: working marker and typing (${working.bubble}); nobody else types (assigned Ryan: ${String(others.employees[RYAN].typing)})`,
    working.bubble === 'bubble.working' &&
      working.typing &&
      Object.entries(others.employees).every(([id, s]) => id === ALEX || !s.typing),
  );

  await inspectorAgrees('a run executing');

  // The model answers with a proposal that needs the founder.
  for (let i = 0; i < 100 && held === null; i++) await sleep(100);
  if (held === null) throw new Error('the model request never arrived');
  held('approval');
  held = null;
  queue.push('finish');
  await untilRun(ALEX, 'waiting_for_approval');
  await untilBubble(ALEX, 'bubble.agent.waiting_for_approval');
  const entering = await sprite(ALEX);
  await sleep(900);
  const settled = await sprite(ALEX);
  const tweens = (await scene()).tweens;
  notes.pulse = { entering, settled, tweens };
  check(
    `waiting for approval: hourglass, typing stopped, one pulse on entry that ends (pulsing ${String(entering.pulsing)} → ${String(settled.pulsing)})`,
    entering.bubble === 'bubble.agent.waiting_for_approval' &&
      !entering.typing &&
      entering.pulsing &&
      !settled.pulsing &&
      !settled.typing,
  );

  await inspectorAgrees('waiting for approval');

  // A meeting does not hide the approval.
  await inApp(`
    const m = ok(commands.scheduleMeeting(me, { title: 'Sync', participantIds: ['${ALEX}', '${EMMA}'], roomId: 'room_meeting', startsAt: '2026-12-10T10:00', durationMinutes: 30 }));
    ok(commands.startMeeting(me, { meetingId: m.id }));
    return m.id;`);
  await untilBubble(EMMA, 'bubble.meeting');
  check(
    'in a meeting, the pending approval is still what Alex shows; Emma shows the meeting',
    (await sprite(ALEX)).bubble === 'bubble.agent.waiting_for_approval' &&
      (await sprite(EMMA)).bubble === 'bubble.meeting',
  );

  // Rejecting it through the existing command: the request is no longer pending.
  await inApp(`
    const pending = getWorkspace().approvals.find((x) => x.status === 'pending' && x.requesterId === '${ALEX}');
    ok(commands.rejectRequest(me, { approvalId: pending.id, note: 'Not now.' }));
    return true;`);
  await until(
    `window.__projectHqOffice?.state()?.employees?.['${ALEX}']?.bubble !== 'bubble.agent.waiting_for_approval'`,
  );
  await untilRun(ALEX, 'completed', 30000).catch(() => undefined);
  await sleep(500);
  const after = await sprite(ALEX);
  notes.afterReject = { run: await runStatus(ALEX), sprite: after };
  check(
    `after the decision: no hourglass, no typing once the run ended (run ${String(notes.afterReject.run)}; shows ${String(after.bubble)})`,
    after.bubble !== 'bubble.agent.waiting_for_approval' && !after.typing,
  );
});

// ── 6. A failed run; distinct from blocked; seen ────────────────────────────
await section('6. failed run', async () => {
  queue.length = 0;
  // Every call fails (the provider may retry), so the run ends failed.
  queue.push(...Array(12).fill('fail'));
  await inApp(
    `const { agentRuntime } = await import('/src/app/agentRuntime.ts'); void agentRuntime.start('${SARAH}', 'Review the homepage design.'); return true;`,
  );
  await untilRun(SARAH, 'failed', 60000);
  await untilBubble(SARAH, 'bubble.failed');
  const sarah = await sprite(SARAH);
  const daniel = await sprite(DANIEL);
  check(
    `a failed run: failed marker, not typing, and different from blocked (${sarah.bubble} vs ${daniel.bubble})`,
    sarah.bubble === 'bubble.failed' && !sarah.typing && daniel.bubble === 'bubble.blocked',
  );
  await inspectorAgrees('a failed run');
  const failedRun = await inApp(
    `return getRuns().filter((r) => r.employeeId === '${SARAH}').at(-1).id;`,
  );
  await evaluate(`(async () => {
    const { usePreferences } = await import('/src/stores/preferencesStore.ts');
    usePreferences.getState().markFailedRunSeen('${failedRun}');
  })()`);
  await until(
    `window.__projectHqOffice?.state()?.employees?.['${SARAH}']?.bubble !== 'bubble.failed'`,
  );
  const stillThere = await inApp(
    `return getRuns().some((r) => r.id === '${failedRun}' && r.status === 'failed');`,
  );
  check(
    'marked seen in this browser: the failed marker goes; the failed run is still in the records',
    stillThere && (await sprite(SARAH)).bubble !== 'bubble.failed',
  );
});

// ── 7. Nothing accumulates; the card; screenshots ───────────────────────────
await section('7. stability', async () => {
  const before = await scene();
  if (!tasks) {
    skip('repeated status changes add no tweens', 'the task setup failed');
  } else {
    for (let i = 0; i < 10; i++) {
      await inApp(`
        ok(commands.changeTaskStatus(me, { taskId: '${tasks.daniel}', status: 'in_progress' }));
        ok(commands.changeTaskStatus(me, { taskId: '${tasks.daniel}', status: 'blocked', reason: 'Again' }));
        return true;`);
      await sleep(60);
    }
    await sleep(600);
    const after = await scene();
    notes.tweens = { before: before.tweens, after: after.tweens };
    check(
      `20 status changes add no tweens (${String(before.tweens)} → ${String(after.tweens)}) and leave the blocked marker`,
      after.tweens <= before.tweens && after.employees[DANIEL].bubble === 'bubble.blocked',
    );
  }
  const now = await scene();
  const ryan = now.employees[RYAN];
  check(
    `the same game throughout (${String(game0)}), and status changes move nobody (Ryan ${String(Math.round(ryan.x))},${String(Math.round(ryan.y))})`,
    now.gameId === game0 && ryan.x === where0.x && ryan.y === where0.y,
  );
  // The card still opens from the People list, beside the same game.
  await evaluate(
    `[...document.querySelectorAll('nav[aria-label="Main"] button')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith('People')).click()`,
  );
  await waitFor(`document.querySelector('[role=dialog][aria-label="People"]')`);
  await evaluate(
    `[...document.querySelectorAll('[role=dialog][aria-label="People"] li button')].find((b) => b.textContent.includes('Ryan Miller')).click()`,
  );
  await waitFor(`document.querySelector('[data-employee-card]')`, 8000);
  await sleep(600);
  check(
    'the employee card still opens from People, beside the same game',
    (await scene()).gameId === game0 &&
      (await evaluate(`document.querySelector('[data-employee-card] h2')?.textContent`)) ===
        'Ryan Miller',
  );
  await evaluate(
    `document.querySelector('[data-card-sheet] button[aria-label^="Close "]')?.click() ?? [...document.querySelectorAll('aside[aria-label="Office inspector"] button')].find((b) => b.getAttribute('aria-label') === 'Back to overview')?.click()`,
  );
  await sleep(400);
  for (const width of [1440, 768, 390]) {
    await a.viewport(width);
    await sleep(700);
    await a.shoot(`r7-2-office-${String(width)}`);
  }
  await a.viewport(1440);
  notes.final = (await scene()).employees;
});

// ── 9. R7.3: every list says what the office shows ──────────────────────────
await section('9. lists agree with the office', async () => {
  await a.go('/office');
  await waitFor(`window.__projectHqOffice?.state()?.employees?.['${RYAN}']`, 30000);
  await sleep(800);
  const expected = await expectedWords();
  const typing = Object.values((await scene()).employees).filter((e) => e.typing).length;
  const assigned = Object.values(expected).filter((w) => w === 'Assigned').length;
  await inspectorAgrees('steady state');
  const title = await evaluate(
    `[...${INSPECTOR}.querySelectorAll('h2,h3,p')].map((e) => e.textContent).find((t) => t.startsWith('Team ·')) ?? null`,
  );
  const wantTitle = `Team · ${String(typing)} of 5 working${assigned > 0 ? ` · ${String(assigned)} assigned` : ''}`;
  check(
    `(R7.3) the inspector's count: "${String(title)}" (typing sprites: ${String(typing)})`,
    title === wantTitle,
  );

  // People
  await evaluate(
    `[...document.querySelectorAll('nav[aria-label="Main"] button')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith('People')).click()`,
  );
  await waitFor(`document.querySelector('[role=dialog][aria-label="People"]')`);
  const people = await labelsIn(`document.querySelector('[role=dialog][aria-label="People"]')`);
  const peopleCount = await evaluate(
    `[...document.querySelector('[role=dialog][aria-label="People"]').querySelectorAll('p')].map((p) => p.textContent).find((t) => /working/.test(t)) ?? null`,
  );
  check(
    `(R7.3) People says what every sprite shows, and "${String(peopleCount)}"`,
    JSON.stringify(people) === JSON.stringify(expected) &&
      peopleCount === wantTitle.replace('Team · ', ''),
  );
  await evaluate(`document.activeElement?.blur()`);
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
  });
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
  });
  await sleep(300);

  // Profile: the card/profile line uses the same state.
  const kinds = {
    Working: 'running',
    Assigned: 'assigned',
    'Run failed': 'failed',
    Blocked: 'blocked',
    'Needs your approval': 'waiting_for_approval',
    Suspended: 'suspended',
    'In a meeting': 'in_meeting',
    Available: 'idle',
  };
  const profiles = {};
  for (const [name, id] of Object.entries(PEOPLE_IDS)) {
    await a.go(`/employees/${id}`);
    await waitFor(`document.querySelector('[data-employee-now]')`, 15000);
    profiles[name] = await evaluate(
      `document.querySelector('[data-employee-now]').dataset.employeeNow`,
    );
  }
  notes.profiles = profiles;
  check(
    `(R7.3) every profile's line has the same state as the sprite (${Object.entries(profiles)
      .map(([n, k]) => `${n.split(' ')[0]} ${k}`)
      .join(', ')})`,
    Object.entries(expected).every(([name, word]) => profiles[name] === kinds[word]),
  );

  // Dashboard
  await a.go('/dashboard');
  await waitFor(`document.querySelector('dl')`, 15000);
  const dash = await evaluate(`(() => {
    const dt = [...document.querySelectorAll('dt span')].find((s) => s.textContent.trim() === 'Working');
    return dt?.closest('div')?.querySelector('dd')?.textContent ?? null;
  })()`);
  const team = await labelsIn(`document.getElementById('dash-team')?.closest('section')`);
  check(
    `(R7.3) the Dashboard counts working from real runs (${String(dash)}) and its team says what the office shows`,
    dash === String(typing) && JSON.stringify(team) === JSON.stringify(expected),
  );

  // New work's list of people
  await a.go('/work/new');
  await waitFor(`document.querySelector('[data-new-work]')`, 15000);
  await a.type(a.labelled('document', 'What do you want done?'), 'Prepare the launch');
  await evaluate(
    `[...document.querySelectorAll('[data-new-work] button')].find((b) => b.textContent.trim().startsWith('Next:')).click()`,
  );
  await waitFor(`document.querySelector('[data-new-work]')?.dataset.newWork === 'context'`, 8000);
  const chooser = await labelsIn(
    `document.querySelector('[data-new-work] ul[aria-label="People"]')`,
  );
  check(
    '(R7.3) New work lists the same states (readiness is shown separately)',
    JSON.stringify(chooser) === JSON.stringify(expected),
  );
  // Screenshots: People beside the office, and the Dashboard, at three widths.
  for (const width of [1440, 768, 390]) {
    await a.viewport(width);
    await a.go('/office');
    await waitFor(`window.__projectHqOffice?.state()?.employees?.['${RYAN}']`, 30000);
    await sleep(600);
    await evaluate(
      `[...document.querySelectorAll('nav[aria-label="Main"] button')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith('People')).click()`,
    );
    await waitFor(`document.querySelector('[role=dialog][aria-label="People"]')`);
    await sleep(400);
    await a.shoot(`r7-3-people-${String(width)}`);
    await a.go('/dashboard');
    await waitFor(`document.querySelector('dl')`, 15000);
    await sleep(400);
    await a.shoot(`r7-3-dashboard-${String(width)}`);
  }
  await a.viewport(1440);
  await a.go('/office');
});

// ── 8. Reduced motion: no pulse ─────────────────────────────────────────────
await section('8. reduced motion', async () => {
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await a.go('/office');
  await waitFor(`window.__projectHqOffice?.state()?.employees?.['${ALEX}']`, 30000);
  await sleep(600);
  queue.length = 0;
  queue.push('approval', 'finish');
  await inApp(
    `const { agentRuntime } = await import('/src/app/agentRuntime.ts'); void agentRuntime.start('${ALEX}', 'Plan again.'); return true;`,
  );
  await untilRun(ALEX, 'waiting_for_approval');
  await untilBubble(ALEX, 'bubble.agent.waiting_for_approval');
  const samples = [];
  for (let i = 0; i < 6; i++) {
    samples.push((await sprite(ALEX)).pulsing);
    await sleep(60);
  }
  check(
    `reduced motion: the hourglass appears without a pulse (${samples.join(',')})`,
    samples.every((pulsing) => !pulsing),
  );
  await send('Emulation.setEmulatedMedia', { features: [] });
});

const errors = [...new Set(page.errors)].filter(
  (e) =>
    !e.includes('Scripted failure') &&
    !e.includes('status of 400') &&
    !e.includes('400 (Bad Request)'),
);
check('no unexpected console errors', errors.length === 0);
errors.slice(0, 5).forEach((e) => console.log(`  ${e.slice(0, 300)}`));
writeFileSync(join(outDir, 'notes.json'), JSON.stringify(notes, null, 2));
writeFileSync(join(outDir, 'checks.txt'), `${results.map(ledgerLine).join('\n')}\n`);
page.close();
fake.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
