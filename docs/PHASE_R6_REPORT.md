# R6 report: New work, delegation and launch

Date 2026-12-09. Nothing was committed, tagged, branched, stashed or pushed.

## 1. Starting point

| Item         | Found                                                                                                                                    |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Branch, HEAD | `master`, `0a8daed` (as reported)                                                                                                        |
| Working tree | The Phase 0–R5 work, uncommitted, as left by R5. Nothing staged. After R6: 131 changed paths, of which R6 adds the untracked ones in §10 |
| Documents    | R1–R5 reports, R4 parity checklist, R5 real-device checklist, blueprint, design system, roadmap, performance strategy: all present       |
| Processes    | No dev server, Chrome or probe left running from R5                                                                                      |

What existed before R6:

- **Manual path:** Workforce → "New objective" → `/workforce/plans/new` (PlanPage), a single long form over
  `createPlan` / `updatePlan` / `launchPlan`. It saved a draft plan on the first save.
- **Coordinator path:** the same page, "Draft with coordinator", via `draftWithCoordinator` (src/app/workforce.ts).
  It asks the coordinator employee's configured model through `proposeAssignments`, validates the result
  with `validatePlan`, and saves it as a **draft** plan authored `{ kind: 'coordinator', providerId, model }`.

## 2. Architecture and commands reused

R6 adds no command, handler, rule, persistence schema, provider or algorithm. Everything below already existed.

| Need                              | Reused                                                                                                   |
| --------------------------------- | -------------------------------------------------------------------------------------------------------- |
| New project, only at launch       | `commands.createProject` (+ `validateProjectName` for checks before then)                                |
| The plan                          | `commands.createPlan`, `commands.updatePlan` (drafts only), `commands.cancelPlan`                        |
| Launch (tasks, dependencies)      | `commands.launchPlan`: atomic; creates the tasks in dependency order; refuses a plan that is not a draft |
| Validation                        | `validatePlan(plan, state, { forLaunch: true })`: owners, project, dependencies, cycles, depth, limits   |
| Warnings                          | `planWarnings`: capacity, duplicate assignment, existing task, deadline order, not ready, cancelled dep. |
| Limits                            | `PLAN_LIMITS` (8 assignments, 3 dependency levels, text lengths)                                         |
| Coordinator                       | `draftWithCoordinator` unchanged; called only from the "Suggest a team" button                           |
| Readiness                         | R5 `employeeReadiness` (`useOwnerReadiness` wraps it per owner)                                          |
| Permissions and approvals shown   | `hasPermission`, `PERMISSIONS` labels, `AGENT_APPROVAL_FLOOR`, grants with `requiresApproval`: read only |
| Sheet, focus, Escape, leave guard | R2 SideSheet / SheetHost, R5 `useModalFocus` + Dialog, React Router `useBlocker`                         |

New files: `src/features/work/` (`newWorkModel.ts` pure draft model and launch sequence, `newWorkSteps.tsx` the
five steps, `NewWorkPage.tsx`, `useOwnerReadiness.ts`, two test files), `src/app/shell/LaunchNotice.tsx`,
`scripts/browser/new-work.mjs`, `scripts/browser/new-work-perf.mjs`. Changed: `navigation.ts` (`/work/new`),
`routes.tsx` (one side-sheet route), `AppShell.tsx` (the launch notice), `Hud.tsx` (Work menu item),
`OfficeCanvas.tsx` (office button), `WorkforcePage.tsx` ("New objective" now opens New work),
`EmployeeProfilePage.tsx` (Work tab: "Plan new work with …"), `scripts/browser/run.mjs` (registers the script).

The old one-page editor stays at `/workforce/plans/new` and `/workforce/plans/:id`: existing URLs and saved
drafts keep working (they are resumed there, see §11).

## 3. Manual and coordinator-assisted paths

Both are on the same step (3, "Recommend", whose question is "Who does what?") and produce the same thing:
rows of the draft, which the founder edits freely.

- **Manual:** "Add an assignment" (up to 8), then per assignment: who (from the people chosen in Context),
  what, optional instructions, "Starts after" (checkboxes naming the earlier assignments by number, title
  and owner), priority, due date, move up / down, remove. It needs no AI configuration at all, and it is
  the default: the step opens with no model call.
- **Coordinator:** "Suggest a team". The picker lists employees whose configuration has a provider and a
  model, labelled `name · provider · model`. Pressing the button calls `draftWithCoordinator` once; a polite
  live region says "Asking model-a for a draft… nothing is assigned"; failure is a `role=alert` that says
  nothing changed. The result is applied as editable rows with a "Drafted with model-a … a proposal, not a
  guarantee" notice and the coordinator's reasoning. Asking again replaces the rows and cancels the earlier
  draft plan, so no orphan drafts are left. With no configured employee the section says so, links to
  Employees, and the manual path below it is unaffected.

## 4. The five steps

The step is in the address (`?step=`), pushed on each move, so browser Back and Forward move between steps
with the draft intact. A step can't be entered (by button or address) past an earlier one with a problem;
the founder is put on the first blocked step instead. Focus moves to each step's heading (`h2`); the first
open leaves it on the sheet (R2).

| Step        | Question                                   | Content                                                                                                                                                                                         |
| ----------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Describe  | What should get done?                      | Objective (required, 600 chars) with three short hints; optional instructions for everyone                                                                                                      |
| 2 Context   | Where does it belong, and who could do it? | Existing project, or a new one by name ("created only when you launch"); people as Everyone / department chips plus a checklist in the People style (avatar, role, status dot), "n of m chosen" |
| 3 Recommend | Who does what?                             | §3                                                                                                                                                                                              |
| 4 Review    | Review the plan                            | Per assignment: owner and role, what, instructions, Starts (dependencies in words), Readiness, May, May not, Waits for you, warnings in visible text; Edit returns to that assignment           |
| 5 Launch    | Ready to launch?                           | Objective, project (new or existing), people, count, order, readiness, approvals, warnings; "Nothing starts until you press Launch"; the Launch button names the count                          |

A sticky footer holds Back, "n of 5" and the one way forward, so Launch is always in reach.

```mermaid
stateDiagram-v2
    [*] --> Describe: Work menu · office button · profile "Plan new work with…"
    Describe --> Context: Next (objective valid)
    Context --> Recommend: Next (project + people valid)
    Recommend --> Review: Next (assignments valid)
    Review --> Launch: Next
    Review --> Recommend: Edit assignment n
    Launch --> Review: Back
    Review --> Recommend: Back
    Recommend --> Context: Back
    Context --> Describe: Back
    Recommend --> Recommend: Suggest a team (draft plan saved, rows replaced)
    Launch --> Launching: Launch (explicit press)
    Launching --> Office: launchPlan ok → notice with links
    Launching --> Launch: failure → alert; project / plan ids kept for retry
    Describe --> Closed: close, empty draft
    Describe --> LeaveDialog: close, draft has content
    Context --> LeaveDialog
    Recommend --> LeaveDialog
    Review --> LeaveDialog
    Launch --> LeaveDialog
    LeaveDialog --> Describe: Keep editing / Escape (same step)
    LeaveDialog --> Closed: Discard (cancels a saved suggestion)
    LeaveDialog --> Closed: Save as draft (draft objective only)
    Office --> [*]
    Closed --> [*]
```

Entities exist only on these transitions: **Suggest a team** (a draft plan, existing behaviour), **Save as
draft** (a draft plan), **Launch** (project if new, plan, tasks). Moving between steps, Back, Forward and
reload create nothing.

## 5. Abandoning creates nothing

- `NewWork.test.tsx`: "closing an untouched sheet asks nothing and creates nothing"; "closing a started draft
  asks; Keep editing stays, Discard leaves and creates nothing"; "Save as draft keeps a draft objective only:
  no project, no tasks" (project, task and plan counts compared before and after).
- `newWorkModel.test.ts`: "a complete draft with a new project passes every domain check before anything
  exists" (checking does not change the workspace object).
- Browser `new-work.mjs`: "opening creates nothing"; "Discard closes it and creates nothing; the office kept
  its game and camera"; at every one of the eight sizes the draft is filled to Launch and discarded.

## 6. Explicit launch and duplicate protection

- Only `launch()` calls the create commands, and only from the Launch button. `launchDraft` creates the
  project (new only, once; its id is kept in the draft), then creates the plan once or updates the saved one,
  then `launchPlan`.
- A `launching` ref ignores a second press while the first runs, and the domain refuses to launch a plan that
  is no longer a draft.
- Tests: "creates nothing until Launch is pressed; then the project, plan and tasks exist once" (Launch clicked
  twice); "launching the same plan again is refused by the domain"; "after a failed launch, a retry reuses
  the created project and plan" (calls `{ project: 1, plan: 1, update: 1, launch: 1 }`); "a failed launch says
  what exists, and a retry does not duplicate it" (UI, with `launchPlan` failing once). Browser: keyboard
  launch creates exactly 1 project, 1 launched plan and 2 tasks, and the notice links to them.
- After success the founder is returned to the office with a notice read from the persisted plan and tasks
  (no optimistic state): who received work (buttons that show them in the office), "Open the objective", and
  a link per task (opens the task drawer, checked in the browser).

## 7. Permission, readiness and dependency validation

- **One validation system.** `checkDraft` calls `validateProjectName` and `validatePlan(…, { forLaunch: true })`
  and maps each problem to its step and assignment; `planWarnings` provides the warnings. A new project is
  validated through a preview project injected into a copy of the state, so no project is created to check.
- **In place.** Problems show under their field (`aria-invalid`, `aria-describedby`), and Next moves focus to
  the first. Missing owner: "Choose who does this."; unknown owner: `There is no employee "emp_ghost".`;
  unknown project: "That project does not exist."; removed dependency: `There is no assignment "a9" in this
plan.`; cycle: "These assignments depend on each other in a circle: a1 → a2 → a1."
- **Dependencies in words.** "Starts after" lists earlier assignments by number, title and owner; Review says
  `After “Design the page” (Sarah Chen) is completed.` Removing an assignment removes it from others' lists.
- **Readiness** is the R5 rule, never optimistic: "Cannot receive AI work yet" with the reasons and "The task
  is created, but no AI run starts until this is fixed in their profile." It warns, it does not block (manual
  delegation to someone without AI is legitimate).
- **Permissions** are read from the owner's access profile: May (granted), May not (missing, with "Launching
  does not change this; their access is set in their profile."), Waits for you (the fixed approval floor and
  grants that require approval). Nothing is granted.

## 8. Responsive and accessibility

`new-work.mjs` drives all five steps at each size with emulated touch below 900 px (emulation, not real
devices):

| Size                      | Overflow | Footer / Launch in reach | 44 px on touch |
| ------------------------- | -------- | ------------------------ | -------------- |
| 390 × 844, 430 × 932      | none     | yes                      | yes            |
| 844 × 390 (390 landscape) | none     | yes                      | yes            |
| 768 × 1024, 820 × 1180    | none     | yes                      | yes            |
| 1024 × 768, 1280, 1440    | none     | yes                      | n/a (mouse)    |

The 44 px check covers the filled states too (new-project field, assignment editors). It found two real
defects, both fixed: the project picker and the inline "Set up an employee" link were 36–39 px on touch.

Accessibility, by test:

- Keyboard only (browser): Tab, arrow keys, Space and Enter take a draft from the objective to Launch; focus
  lands on each step heading. Unit: heading focus; Edit from Review focuses that assignment's title.
- Escape (browser): with a started draft, Escape asks "Leave New work?" with focus in the dialog; Escape again
  closes only the dialog and stays on the same step; an untouched draft closes at once.
- Focus return (browser): closing returns focus to the button that opened New work.
- The leave dialog is the R5 modal (trapped focus, inert background); the R5 tests still pass.
- Labels: each step button "Step n of 5: Label" with `aria-current="step"`; assignments are labelled groups;
  move/remove buttons name the assignment; errors are associated with fields; loading is a polite live
  region and failures are alerts.
- Reduced motion (browser): no transition or animation over 20 ms inside the sheet.

Screenshots (`docs/screenshots/r6/`): every step at 390, 768 and 1440 (`r6-<step>-<size>.png`), the filled
plan (`r6-plan-filled-*`), the launch notice (`r6-launched-1440.png`) and the coordinator failure
(`r6-coordinator-failed-1440.png`).

## 9. Performance against R5

Production builds, same machine, same session. R5 has no build kept between sessions, so the baseline is
the current tree with R6's route, launch notice, HUD item and office button removed, built the same way.

**Bundle.** Main chunk 957.5 → 992.1 kB (gzip 276.8 → 286.2 kB, **+9.4 kB, +3.4 %**); game chunk identical
(1,235.5 kB); CSS +34 bytes. First-load transfer 654 → 663 kB.

**Office (perf.mjs, 4 alternating pairs, 2 runs each, medians of the 4 results).**

| Metric                                                  | R5 baseline | R6        |
| ------------------------------------------------------- | ----------- | --------- |
| Cold office usable, desktop                             | 1,533 ms    | 1,917 ms  |
| Cold office usable, phone (4× CPU, slow 4G)             | 7,865 ms    | 8,670 ms  |
| Deep link `/tasks` shown, phone (4× CPU, 4G)            | 3,206 ms    | 3,723 ms  |
| Walking, drawn fps, desktop / phone 4×                  | 72 / 70.7   | 72 / 69.5 |
| 10 office open/close cycles: listeners, nodes, contexts | 0 growth    | 0 growth  |
| Console errors                                          | 0           | 0         |

These sequential runs pointed to a slowdown, and spread widely (cold phone 7.1–8.6 s for the baseline,
8.2–9.4 s for R6). During the session another application (a game) held the CPU at about 80 %. So each
gap was checked with a probe that alternates the two builds on **every load**:

| Interleaved probe (same Chrome, builds alternating per load) | R5 baseline | R6              |
| ------------------------------------------------------------ | ----------- | --------------- |
| Deep link `/tasks`, phone 4× CPU, 12 loads each: first paint | 1,272 ms    | 1,276 ms        |
| same: page shown                                             | 1,771 ms    | 1,808 ms (+2 %) |
| Deep link, phone 4× CPU + slow 4G, 10 loads each: page shown | 3,630 ms    | 3,515 ms        |
| Office idle, phone 4× CPU, 8 loads each: main-thread busy    | 49 %        | 46 %            |

Conclusion: no measurable load or idle cost beyond the 9.4 kB; the sequential differences were drift from
the machine's load. A rerun on an idle machine is still worth doing (§11).

**New work itself (new-work-perf.mjs, production, 3 runs; no R5 equivalent exists).**

| Click → painted                                                                          | Desktop   | Phone, 4× CPU                              |
| ---------------------------------------------------------------------------------------- | --------- | ------------------------------------------ |
| Open the sheet                                                                           | 14–34 ms  | 100–132 ms                                 |
| Close (empty draft)                                                                      | 8–14 ms   | 54–63 ms                                   |
| Describe → Context                                                                       | 12–29 ms  | 87–91 ms                                   |
| Context → Recommend                                                                      | 10–21 ms  | 75–90 ms                                   |
| Recommend → Review, 8 assignments                                                        | 24–50 ms  | 72–185 ms                                  |
| Main-thread busy with Review open                                                        | 9–17 %    | < 1 % (office paused under the full sheet) |
| 20 full cycles (open, 5 steps, 8 assignments, discard): listeners, nodes, WebGL contexts | no growth | no growth                                  |

For scale, R5's profile sheet opened in a similar range (R5 report §8).

## 10. Checks

| Check                                            | Result                                                                                                                                                                          |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R6 unit tests                                    | `newWorkModel.test.ts` 18 and `NewWork.test.tsx` 18: **36/36 pass**                                                                                                             |
| Full unit suite                                  | Under load (earlier): 1,264 passed, 3 timeouts. **Final, idle: 1,267 passed, 6 skipped, 0 failed** (below)                                                                      |
| Typecheck (`tsc -b`)                             | clean                                                                                                                                                                           |
| Lint (`eslint .`), format (`prettier --check .`) | clean                                                                                                                                                                           |
| Production build                                 | ok                                                                                                                                                                              |
| Browser `new-work.mjs`                           | **31/31**, run on its own. Two earlier runs: one leak-check reading of +10 listeners between cycles 12 and 24 (nodes flat), not repeated in three later runs                    |
| Full browser suite (17 scripts) ×3               | First verification: 15/17 ×3 (stale Work-menu tests). **After the R6.1 test correction: 17/17 in each of three runs; 462 checks passed, 0 failed, 0 skipped, 0 errors** (below) |

The earlier timeouts: during that part of the session a game process held the CPU at about 80 %. Under that load, tests that
normally take 2–4 s cross Vitest's 5 s limit. `shell.test` "opens every route" also does a little more
work in R6 (one more route), so it is the one closest to the limit. No test was changed, skipped or given
a longer timeout.

### Final verification, 2026-12-09, idle machine

Verification only. No source, test, timeout or configuration was changed for it.

**Machine.** AMD Ryzen 5 8645HS (12 logical cores), 15 GB, Windows 11, Chrome 158, Node 24.21.
The game that loaded the earlier runs (FC26) was closed. CPU sampled every 30 s during the three browser
runs (107 samples): median 37 %, min 1 %, max 87 %. This is mostly the suite itself (Vite, headless
Chrome, WebGL) plus background applications (Radeon software, AppHelperCap). No stray test processes
were running before the start.

**Git before and after.** `master` at `0a8daed`; nothing staged; no stash; no new branch. 132 changed
paths (50 modified, 10 deleted, 72 untracked), identical before and after. No repository file was modified
during verification (checked by modification time).

**Browser suite** (`node scripts/browser/run.mjs`, 17 scripts, three consecutive runs, each in fresh
Chrome profiles; no infrastructure errors, no stalls, no timeouts):

| Run | Time          | Scripts passed | Checks passed / failed | Failed checks                                    |
| --- | ------------- | -------------- | ---------------------- | ------------------------------------------------ |
| 1   | 19:57 – 20:15 | 15 of 17       | 445 / 2                | `hud` (1), `sheets` (1, then the script stopped) |
| 2   | 20:15 – 20:33 | 15 of 17       | 445 / 2                | same two                                         |
| 3   | 20:33 – 20:52 | 15 of 17       | 445 / 2                | same two                                         |

`new-work` passed 31/31 in all three runs. `pages` captured 96 screens with no overflow and no console
errors in all three runs.

The two failures, identical in every run:

- `hud.mjs`, "keyboard: Work menu opens a page (/dashboard) and closing it returns focus to Work".
- `sheets.mjs`, "opening a page from the HUD moves focus into its sheet". The script then threw at line 231
  (it looks for a "New project" button on what it expects to be Projects), so **the rest of `sheets.mjs` did
  not run in any of the three runs**.

**Cause: a test assumption broken by R6, not the environment.**

- Both scripts reach "Projects" by pressing ArrowDown a fixed number of times. `sheets.mjs` lines 220–222
  even comment "opens the menu on its first item (Dashboard)", then "Projects".
- R6 inserted "New work" as the first Work menu item (`src/app/shell/Hud.tsx`), so the same key presses now
  land on Dashboard.
- The menu itself works; the keyboard path opened a page. But "closing returns focus to Work" and the
  sheets checks after line 231 are unverified until the scripts are updated or the item moves.
- During development the menu change was checked only against the unit tour (`App.test.tsx`), not
  against these two browser scripts.
- Not fixed, as the verification brief required.

**Unit suite, fresh invocation:** 104 files (101 passed, 3 skipped); **1,267 tests passed, 6 skipped, 0
failed**; 17.9 s (84 s under the earlier load). The three timeouts recorded above did not recur,
confirming they were load.

**Typecheck, lint, format, production build:** all exit 0.

### R6.1 test correction and re-verification, 2026-12-09

Test maintenance only. No product code, menu order, timeout or assertion threshold was changed.

**Why the tests were stale.** `hud.mjs` and `sheets.mjs` reached "Projects" by pressing ArrowDown a fixed
number of times. That assumed Dashboard was the first Work menu item. R6 deliberately made "New work" the
first item (`src/app/shell/Hud.tsx`; the menu still follows the WAI-ARIA pattern in
`src/components/DropdownMenu.tsx`), so the same presses opened Dashboard. In `sheets.mjs` the next step
then threw at line 231 (no "New project" button on Dashboard), and everything after it was never run.

**Files changed** (all test tooling):

| File                         | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/browser/cdp.mjs`    | `menuItemByKeyboard(page, button, name)`: focuses the menu button, opens it with ArrowDown, then presses ArrowDown until the focused `menuitem`'s label is exactly `name`, at most once per item; returns the labels it passed. It does not activate the item. The ledger gains `skip` (SKIP: not run because a precondition failed) and `error` (ERROR: an exception inside a section); both count as failures. `ledgerLine` writes all four kinds to `checks.txt` |
| `scripts/browser/hud.mjs`    | The Work-menu check uses `menuItemByKeyboard`, then Enter, then Escape. It is split into three checks: "Projects" reached by ArrowDown, Enter opens `/projects`, closing returns focus to Work. A step whose precondition failed is reported as SKIP                                                                                                                                                                                                                |
| `scripts/browser/sheets.mjs` | Same keyboard navigation; the four dependent checks (focus into the sheet, dialog above the sheet, scroll lock, focus back to Work) are SKIP if Projects did not open. Sections 3–6 run in isolation: an exception is reported as ERROR, the page is reset (network unblocked, desktop size, `/office`) and the next section runs                                                                                                                                   |
| `scripts/browser/run.mjs`    | Counts and prints SKIP and ERROR lines per script beside PASS and FAIL                                                                                                                                                                                                                                                                                                                                                                                              |

**How keyboard navigation is now tested.** Only keys are used: focus on Work, ArrowDown to open, ArrowDown
until the focused item is named "Projects", Enter to activate, Escape to close. The assertions are as
before or stricter: the path must be `/projects`, focus must be inside the sheet, the dialog, scroll-lock
and focus-return checks are unchanged, and "reached by keyboard" is now its own check. The recorded path
is `New work → Dashboard → Projects`, so a future reordering changes the path, not the result.

**Targeted runs** (hud, sheets, new-work):

- **First targeted run:** the new helper had a defect. It read the label from the first span with text,
  which is the wrapper holding label and description ("ProjectsEverything…"), so it never matched.
  Result: hud FAIL 1 + SKIP 2; sheets FAIL 1 + SKIP 4, then 16 later checks still ran (the isolation
  working as intended); new-work 31/31.
- **After the fix** (it reads the first text-only span): hud 37/37, sheets 21/21 (every check executed),
  new-work 31/31; 0 skipped, 0 errors.

**Full browser suite, three consecutive runs** (fresh Chrome profiles per script; no infrastructure errors,
no stalls, no timeouts; CPU sampled every 30 s, 110 samples: median 37 %, min 7 %, max 85 %, i.e. the
suite itself):

| Run | Time          | Scripts  | Passed | Failed | Skipped | Errors |
| --- | ------------- | -------- | ------ | ------ | ------- | ------ |
| 1   | 21:08 – 21:27 | 17 of 17 | 462    | 0      | 0       | 0      |
| 2   | 21:27 – 21:46 | 17 of 17 | 462    | 0      | 0       | 0      |
| 3   | 21:46 – 22:05 | 17 of 17 | 462    | 0      | 0       | 0      |

`pages` (a screenshot sweep that reports no PASS lines) captured 96 screens, no overflow, 0 console errors,
in every run.

**Unit suite (fresh):** 101 files passed, 3 skipped; 1,267 tests passed, 6 skipped, 0 failed (19.6 s).
**Typecheck, lint, format check, production build:** all exit 0.

**Git.** `master` at `0a8daed`; nothing staged; no stash, branch or tag added. The status list is identical
to the one recorded before verification (132 paths: 50 modified, 10 deleted, 72 untracked). Since then only
the four scripts above and this report were modified. `hud.mjs`, `sheets.mjs` and `run.mjs` were already
untracked (earlier phases), and `cdp.mjs` was already modified; copies taken before editing are kept in
the session scratchpad.

**One handling error during this work.** A first launch of the three runs used a copy of the runner
script that still pointed at the first verification's folder. It was stopped within seconds, leaving no
processes. It had overwritten that folder's `run1.log` and added one line to its `runs.txt` and
`cpu.txt`. The first verification's results are unaffected and recorded above; the three runs in the
table were made afterwards with the corrected runner.

## 11. Remaining limitations and open issues

- **Resume.** "Save as draft" keeps a draft objective (existing persistence); it is resumed in the old
  one-page editor from Workforce, not in New work. Resuming in New work would need a route parameter and
  is a small follow-up; it was left out to avoid a second resume path in this phase.
- **Rationale per person.** The coordinator returns one overall rationale (existing behaviour); it is shown,
  but there is no per-assignment "why this person". Adding it means changing the coordinator's output, which
  is out of scope.
- **Coordinator in the browser suite.** The browser test covers the coordinator's labelled picker, the
  explicit call and its honest failure with no provider service. A successful suggestion is covered by unit
  tests with a model test double, not end to end in the browser.
- **Bundle.** The main chunk grows by 9.4 kB gzipped (+3.4 %); the page is not lazy-loaded, like every other
  sheet. The game chunk is unchanged.
- **Browser tests and menu order** (resolved, §10 R6.1): the two stale Work-menu tests now navigate by
  name; the full suite passes three times.
- **Real devices:** not tested; R5's checklist (`docs/R5_REAL_DEVICE_CHECKLIST.md`) is still NOT RUN, and the
  New work steps should be added to that session.
- The R5 sprite mismatch (a task in progress without a run animates as "working") is still recorded for R7;
  the launch notice states only persisted facts and does not depend on it.
- #18, #19, #20 and #24 are untouched (#24 remains its own reliability investigation).

## 12. Acceptance

| Criterion                                                                                                                   | Status                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Starting state verified; documents read                                                                                     | PASS                                                                                                                                              |
| Five steps; manual and coordinator paths both first-class; manual works with no AI configured                               | PASS                                                                                                                                              |
| Entry from the office/HUD and from the profile; sheet beside the office; no second navigation                               | PASS (HUD Work menu, office button, profile Work tab, Workforce "New objective")                                                                  |
| Office camera, zoom and selection preserved                                                                                 | PASS (game and zoom unchanged while open; exact camera restored on close; browser test)                                                           |
| Closing creates nothing; unfinished draft resumable or discardable without unsafe persistence                               | PASS (Discard / Save as draft through existing commands); resuming happens in the old editor (§11)                                                |
| Describe: objective, optional instructions, guidance, validation, visible next step, no AI call                             | PASS                                                                                                                                              |
| Context: existing or new project (created at launch); people individually or by department                                  | PASS                                                                                                                                              |
| Coordinator: explicit call, model shown, honest loading and failure, draft only, max 8, unavailable explained               | PASS                                                                                                                                              |
| Manual: owner, work, instructions, dependencies, remove, reorder                                                            | PASS                                                                                                                                              |
| Review: owner, work, rationale, dependencies in words, readiness, permissions, approvals, warnings; editable                | PARTIAL: one overall coordinator rationale, not per person (§11); everything else PASS                                                            |
| Existing validation only; errors in place; invalid ids, dependencies and cycles explained                                   | PASS                                                                                                                                              |
| Launch: explicit, summary first, existing `launchPlan`, office notice from persisted records with links                     | PASS                                                                                                                                              |
| Launch failure recoverable; no duplicates on retry                                                                          | PASS                                                                                                                                              |
| 14 invariants                                                                                                               | PASS (appendix)                                                                                                                                   |
| Responsive at 390, 430, 390 landscape, 768, 820, 1024, 1280, 1440                                                           | PASS (emulated); real devices NOT RUN                                                                                                             |
| Accessibility: keyboard, focus in and back, Escape topmost only, labels, 44 px, errors, reduced motion; R5 modal fixes kept | PASS                                                                                                                                              |
| Architecture preserved; no new persistence, polling, backend, provider change; Phaser unaware                               | PASS                                                                                                                                              |
| Performance against R5                                                                                                      | PASS (no measurable cost beyond +9.4 kB gzip; interleaved probes); an idle-machine rerun is advised                                               |
| Tests added (unit and browser)                                                                                              | PASS                                                                                                                                              |
| Full unit suite, typecheck, lint, format, build                                                                             | PASS (1,267 passed, 0 failed; all checks exit 0; idle machine)                                                                                    |
| Full browser suite at least three times                                                                                     | PASS after the R6.1 test correction: 17/17 and 462/462 in each of three runs, 0 skipped, 0 errors (the first verification's 15/17 is kept in §10) |
| Out of scope respected (#18, #19, #24, R7 sprite status, R8, providers, gateway, tap-to-walk)                               | PASS                                                                                                                                              |
| Nothing committed, tagged, branched or pushed                                                                               | PASS                                                                                                                                              |

## 13. Recommendation for R7

R6 verification is complete (§10). Then R7 (monitoring and status language) has a clear starting point. New work makes launched work visible
only through a one-time notice. The office should then show, from records, who is working on a launched
objective, who is waiting on a dependency or on you, and who cannot start (the readiness blockers Review
already names). The recorded R5 sprite mismatch (a task in progress without a run animates as "working")
belongs there. Suggested for your approval in R7's scope: resuming a saved draft in New work instead of the
old editor, and the per-assignment coordinator rationale (needs a coordinator output change, so it is your
decision whether it is in scope). Add the New work steps to the real-device session.

## Appendix: invariant-to-test mapping

| #   | Invariant                                                | Tests                                                                                                                                                                                                                       |
| --- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Abandoning creates no project, task or assignment        | NewWork: "closing an untouched sheet…", "closing a started draft asks; … Discard … creates nothing", "Save as draft keeps a draft objective only"; browser: "opening creates nothing", "Discard … creates nothing", 8 sizes |
| 2   | Entering or leaving steps creates no duplicates          | NewWork: "Back and Forward move between steps with the draft intact"; browser: "browser Back and Forward … keep the draft", "nothing exists until Launch is pressed"                                                        |
| 3   | Coordinator output is only a draft                       | NewWork: "asks the coordinator only when pressed … its draft is editable" (plan status draft, 0 tasks); coordination eval 8                                                                                                 |
| 4   | The coordinator cannot launch or approve                 | coordination eval 8 "lets no AI employee create, launch or approve plans, or gain the permission"; launch is only in `launch()` (§6)                                                                                        |
| 5   | Launch requires an explicit founder action               | NewWork: "creates nothing until Launch is pressed…"; browser keyboard run (counts before and after Launch)                                                                                                                  |
| 6   | All assignments have valid owners                        | model: "rejects an unknown project, an unknown or missing owner and an empty title, in place"; coordination eval 6                                                                                                          |
| 7   | Dependencies are validated                               | model: "rejects a dependency on a removed assignment and a cycle"; "removing an assignment also removes it from starts after"; `dependencies.test.ts`                                                                       |
| 8   | Cycles are rejected                                      | model (cycle message); NewWork: "shows a circular order in place and does not let it through"; coordination eval 4                                                                                                          |
| 9   | Permission limitations visible before launch             | model: "says what an owner may do, may not do and what waits for the founder"; NewWork: "reviews owner, order in words, readiness and approvals before anything exists"                                                     |
| 10  | Approval and gateway controls remain authoritative       | No gateway, access or approval code changed; existing suites pass (`commands/access.test.ts`, `commands/execution.test.ts`, `commands/coordination.test.ts`, `ApprovalsPage.test.tsx`, coordination eval 14)                |
| 11  | No model-generated plan can grant itself permissions     | coordination eval 8; plan inputs carry no permissions (type); model `ownerAccess` reads only                                                                                                                                |
| 12  | Repeated clicks or retries cannot duplicate launches     | model: "launching the same plan again is refused", "after a failed launch, a retry reuses…", "a saved draft … is updated, not duplicated"; NewWork: Launch clicked twice, "a failed launch … retry does not duplicate"      |
| 13  | Coordination limits remain enforced                      | model: "holds at most eight assignments"; NewWork: "holds at most eight assignments and says why"; coordination eval 4 (depth)                                                                                              |
| 14  | Manual delegation works without a configured coordinator | NewWork: "without an AI-configured employee, explains the coordinator is unavailable; manual still works"; browser keyboard run (seed: nobody configured)                                                                   |
