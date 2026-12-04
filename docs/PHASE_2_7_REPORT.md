# Phase 2.7 — Intelligent workforce coordination and business operations

**Status:** implemented and verified, pending founder review. The Git checkpoint question in §2 needs your decision.

## 1. Executive summary

Project HQ now supports the workflow you described:

- **Define and delegate.** You write an objective, pick the project and the people, and get proposed assignments. You can draft them yourself, or have a bounded coordinator draft them.
- **Review before anything happens.** You review problems, warnings, each owner's readiness and their real permissions, then launch.
- **Assignments are real tasks.** Each assignment becomes an ordinary task with an owner, department, priority, due date and dependencies.
- **Execution in dependency order.** Each assignment runs through the existing runtime, at most once. Every change an employee proposes still needs its own checks and your approval.
- **One view of the whole team.** The Workforce page, department workspaces, the office and notifications all show the same derived state.
- **A consolidated report.** Each objective gets one report that keeps verified facts, employee-reported findings and AI recommendations apart.

There is no agent swarm:

- **The coordinator only drafts.** It is one structured model call, with at most one repair attempt. It has no tools, no workspace access, and no ability to start, approve or change anything.
- **Employees never talk to each other.** A dependent assignment receives the earlier assignment's report as data, labelled "their report, not verified".
- **Meetings are written.** Participants prepare written updates; only you record decisions.
- **Nothing retries itself.** A failed assignment waits for you.

Evidence, all run for this phase:

- **Coordination scenarios:** the 15 deterministic scenarios pass (`docs/evaluation/phase-2.7/coordination-scenarios.json`).
- **Real Chrome:** 30 checks across two tabs.
- **Regressions:** the 2.1–2.6 browser suites pass, and 1074 unit and integration tests pass.
- **Real models:** a limited live check of the coordinator on Qwen 2.5 3B and Gemini 3.5 Flash-Lite.

## 2. Git state and checkpoint verification

**At the start of the phase (13:37):**

- HEAD was `cfd0135` (Phase 2.3/2.4), equal to `origin/master`, with no tags and no stashes.
- The working tree held all of Phase 2.5 and 2.6 uncommitted: 41 modified, 1 deleted (staged) and 13 untracked paths.
- The two phases overlap in the same files (`runtime.ts`, `runtime.test.ts`, the evaluation scoring and the docs), so they cannot be split into accurate per-phase commits without hand-picking hunks.

**What I did, without touching Git history:** I took a snapshot outside the repository, at `E:\office\checkpoints\pre-phase-2.7-20261204-1337\`. It holds:

- the base commit;
- a binary patch of the tracked changes;
- an archive of the 137 untracked files;
- the `git status` at the time.

To verify it, I applied it to a fresh clone of `cfd0135` and compared every file: 0 mismatches. This snapshot is the exact end-of-Phase-2.6 state.

**During this phase you committed and pushed:**

| Commit                                                       | Time     | Content                                                                                                                                                                                                                                    |
| ------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `6fe20b1` "upto phase 2.6 complete"                          | 14:00:02 | Only the staged deletion of `RunsLog.tsx` (1 file).                                                                                                                                                                                        |
| `97b1a09` "pusheing the commits" (pushed to `origin/master`) | 14:00:42 | 212 files: all of Phase 2.5 and 2.6, plus Phase 2.7 as it stood at 14:00. That included the data model, rules, commands, runtime link, coordinator and driver; the screens, reports, notifier, leader election and their tests came later. |

I checked the pushed commit:

- **No secrets:** no `.env` or credential file, and the API key's prefix appears nowhere (0 hits).
- **It typechecks:** 0 errors in an isolated clone, so it is a consistent intermediate state.
- **But the history is mixed:** no commit equals "end of Phase 2.6", and `97b1a09` mixes 2.5, 2.6 and part of 2.7.

The remaining Phase 2.7 work is uncommitted on top of `97b1a09`: 32 modified and 7 untracked paths.

**Proposed checkpoint strategy (not done; it needs your go-ahead):**

1. Do not rewrite or force-push `97b1a09`; it is published.
2. Optionally record the exact Phase 2.6 state as a commit on a separate branch (`checkpoint/phase-2.6`), built from the verified snapshot on top of `cfd0135`. Tag it `phase-2.6` only if you want; it is the only state that tag could honestly mark.
3. Commit the remaining Phase 2.7 work on `master` as one commit, saying that it completes the 2.7 work-in-progress included in `97b1a09`.
4. Do not tag `97b1a09` as any phase.

## 3. Initial architecture audit

| Need             | Already there                                                                                  | Decision                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Assignments      | Tasks: owner, department, priority, deadline, dependencies (with cycle checks), blocked reason | **Reuse.** Assignments become tasks (TD-111).                                               |
| Execution        | Runtime, gateway, approvals, idempotency, continuation (2.6)                                   | **Reuse.** Add a run `link` so each assignment has exactly one run (TD-112).                |
| Objective → work | Nothing tied an objective to several people's work                                             | **New:** `CoordinationPlan`, the only new entity.                                           |
| Departments      | Entity with name, description, colour, room                                                    | **Extend:** objective and lead; `updateDepartment` command.                                 |
| Meetings         | Title, agenda, participants, project, schedule, status, notes                                  | **Extend:** objective, founder decisions, follow-up tasks; preparation through linked runs. |
| Notifications    | In-app centre, read state, created inside commands                                             | **Extend:** dedupe key, dismissal, an event notifier, opt-in desktop alerts.                |
| Workload         | Task-derived status; run presence (2.6)                                                        | **Derive:** workload with reasons; a capacity setting used as a warning.                    |
| Office           | View model from tasks, runs and access                                                         | **Extend:** blocked assignments; department rooms link to their workspace.                  |

## 4. Department workspaces

At `/workforce/departments/:id`, also reachable from department rooms in the office:

- description, objective and lead, edited through the command (the lead must be a member);
- people with their workload state and reason;
- coordinated assignments grouped as active, pending, needs you and completed;
- open, blocked and overdue tasks;
- pending approvals from members;
- recent activity.

**Configurable, not hard-coded:** names, descriptions, objectives and leads are edited through the command. No duplicate entities and no department-specific task system.

**Limits:**

- Departments cannot be created or deleted. Each is tied to a room in the fixed office layout, so the six example departments from the brief could only be had by renaming the existing five.
- The existing departments were kept as they are.

## 5. Workforce overview

At `/workforce`, the primary management page:

- **People:** counts of employees, AI access active, available, working, waiting for you, blocked and unavailable.
- **Work:** active, pending and completed assignments, overdue tasks, and decisions waiting.
- **Filters:** department, employee, workload status, project, and assignment search.
- **Employee rows:** each row shows the state with the sentences that justify it, the last run's failure classification, open assignments against capacity, open and overdue tasks, and pending approvals (linked).
- **Lists:** objectives with progress, and departments.

There are no productivity scores, and tool calls are never counted as work.

## 6. Workload model and rationale

`deriveWorkload` (TD-116) assigns one state, each from records and each with reasons:

| State       | When                                                                                                                                   |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Unavailable | AI access is not active                                                                                                                |
| Waiting     | A run waits for your decision                                                                                                          |
| Busy        | A run is in progress, or a task is in progress                                                                                         |
| At capacity | Open coordinated assignments ≥ the employee's setting (default 3: the runtime runs one at a time, so a third already waits behind two) |
| Blocked     | An assignment is blocked by a failed or cancelled prerequisite, or only blocked tasks remain                                           |
| Available   | None of the above                                                                                                                      |

There are no percentages. Capacity is a warning shown before launch; it never assigns or refuses work by itself.

**Ownership:** one owner per assignment. Before launch you change owners in the draft. After launch, an assignment that has not started can be reassigned: `reassignAssignment` moves the task through the existing `assignTask` handler and updates the plan in the same change. A started assignment cannot be reassigned.

**Due dates and priority** are set per assignment and carried onto the task.

**Duplicates:** a warning flags the same title twice in one plan, or an open task in the project with the same title. Repeated runs for the same assignment are refused by the runtime.

## 7. Delegation workflow

1. **Write the objective.** "New objective" opens a form for the objective, project, people to consider and shared instructions.
2. **Draft the assignments**, either way:
   - add them by hand: title, owner, priority, due date, instructions, "starts after";
   - or use **Draft with coordinator**, which uses the AI configuration of an employee you choose.
3. **Review before launch.** The panel shows:
   - blocking problems: unknown employee, wrong department, closed or missing project, cycles, more than 3 dependency levels, more than 8 assignments;
   - warnings: capacity, duplicates, an existing task, deadline order, an owner not ready;
   - each owner's AI access, model and the relevant permissions they actually hold, with "launching grants nothing".
4. **Launch.** A confirmation dialog lists every owner and dependency. Launching creates the tasks atomically.
5. **Track.** The objective page shows each assignment's derived status, task, runs, dependencies and their status, a **Continue** button for failed assignments, **Reassign** for unstarted ones, **Cancel objective…** and **Close objective**.

Direct delegation is a plan with one assignment.

## 8. Coordination architecture

- **Domain** (`domain/rules/coordination.ts`): validation, warnings, derived assignment status, startable assignments, workload, and the instruction an owner receives (including earlier reports, labelled as not verified).
- **Commands** (`commands/handlers/coordination.ts`):
  - founder-only, through the existing `bind` and `authorizeAction` path, using the new `workforce.coordinate` and existing `notification.manage` permissions (both founder-only, never grantable);
  - deliberately not business actions, so no AI employee can request them through the gateway (tested).
- **Runtime:** `Run.link` plus `sameLink`. A start for a link that already has a run returns that run; this is checked before the busy check and again inside the employee's exclusive lock.
- **Coordinator** (`runtime/coordinator.ts`):
  - one tool, `propose_assignments`;
  - at most 2 calls (`COORDINATOR_MAX_ATTEMPTS`);
  - schema validation, roster check, then domain validation;
  - saved only as a draft.
- **Driver and notifier** (`runtime/workforceDriver.ts`, `app/workforce.ts`):
  - starts launched plans' ready assignments and raises keyed notifications;
  - **one tab leads**, elected with a Web Lock. Found in testing: with every tab notifying, two tabs wrote the same notification at once, and the existing cross-tab revision check (correctly) refused one tab's save. That left the tab unable to start work. With a single leader, the Chrome run passes and ends with no failed save.

**Bounds:** 8 assignments, 3 dependency levels, at most 2 coordinator calls, one run per assignment. A launch needs your explicit confirmation. Plans can be cancelled at any time.

## 9. Dependency and conflict handling

**Enforced (blocking problems):**

- explicit dependencies;
- cycles rejected, with the path shown, e.g. `a1 → a2 → a1`;
- at most 3 levels;
- unknown assignments, employees and projects rejected; closed projects rejected;
- task dependencies validated again by the existing `createTask` rules at launch.

**Dependency status at run time:** an assignment waits while a prerequisite is incomplete, and is blocked if a prerequisite failed or was cancelled. When a prerequisite completes, the dependent becomes ready and a "dependency complete" notification is raised.

**Conflict warnings, explainable and never semantic:**

- capacity exceeded;
- the same title twice in a plan;
- an open task with the same title in the project;
- a dependent due before its prerequisite;
- a dependency whose task was cancelled;
- an owner whose AI access or model is not ready.

There is no AI-based overlap detection.

## 10. Meeting improvements

The meeting details now include:

- an objective;
- participants and their preparation state;
- the agenda as items;
- founder-recorded decisions;
- participants' updates and the unresolved items they reported;
- suggested follow-ups.

**Preparation:** "Ask participants to prepare" starts one read-only preparation run per participant with active AI access, linked to the meeting and that person. Its deliverable is their submission.

**Summary:** derived from records, it keeps apart:

- **decisions** (recorded by you; no AI employee can record one, tested);
- **updates** and **unresolved items** (their words);
- **suggested follow-ups**, labelled AI-generated: "None is a decision or a task until you create one".

"Create task" turns a suggestion into a task in the meeting's project, linked from the meeting. There is no simulated conversation and no voice.

## 11. Notification implementation

**Events** (`deriveWorkforceEvents`):

- approval requested (now keyed in the command itself);
- plan draft ready for review;
- assignment completed, failed or blocked;
- dependency complete;
- consolidated report ready;
- provider failure needing you;
- overdue task held by an AI employee or part of a plan;
- meeting preparation ready, or needed today;
- meeting summary ready.

**Rules:**

- one notification per key, checked on the current state by the `notify` command;
- read/unread as before;
- links to the objective, run, task, project, department or meetings;
- **dismissal** keeps the record (hidden, read) so the event is never raised again;
- persisted with the workspace, so they work across tabs (tested).

Individual tool calls never notify.

**Desktop alerts:** opt-in from the notification menu. They ask the browser's permission once and show only while the tab is in the background. The in-app centre works without them.

## 12. Consolidated reporting

`buildPlanReport` produces, for each objective:

- the objective, departments, employees and assignments with their status;
- counts of completed, in progress or waiting, blocked, and needing you;
- the dependencies still outstanding.

It then keeps three things apart:

- **Verified execution facts**: tasks that exist; changes proposed, approved and executed, each executed change with the IDs of what it created; and each run's ending. All from records, linked.
- **Employee-reported findings**: summaries and findings, attributed to the employee and their source run.
- **AI-generated recommendations**: "None of these has been done."

Original deliverables are referenced, never rewritten. A recommendation never appears among the verified facts (tested).

## 13. Office integration

- **States from runs, access and plans:** running (typing), waiting for approval (hourglass), blocked assignment (red "!"), unavailable (pause), meeting (existing). A completed assignment returns the employee to idle.
- **Verified in Chrome from the scene itself:** Ryan waiting showed the hourglass; Sarah, blocked by a failed prerequisite, showed the blocked bubble; finished employees were not shown busy.
- **The employee panel** shows workload with reasons, department link, current assignments, the live run, pending proposals and recent runs.
- **Department rooms** link to the department workspace.
- **Phaser** still receives only the view model and never reads stores, IndexedDB or business logic.

## 14. Data model and migration changes

**Schema v9, with migration `migrateV8ToV9`:**

- new `plans` list;
- departments gain `objective` and `leadId`;
- meetings gain `objective`, `decisions` and `followUpTaskIds`;
- notifications gain `key` and `dismissed`;
- agent configurations gain `maxOpenAssignments` (default 3).

Runs gain `link`, which is defaulted on decode (`added()`), since runs live in their own store.

**Compatibility and integrity:**

- **Export, backup, restore and import** carry the new fields: round-trip tested, and Chrome reload tested.
- **Integrity:** plans must be bounded and acyclic with real owners; leads must be members; notification targets include plans, meetings and runs. Trimming old plans detaches notifications that pointed at them.
- **Older data:** the Phase 2.3 and 2.4 browser suites upgrade older databases to the current schema in place. Their scripts now read the current version from the app instead of hard-coding 8.

## 15. Security and safety validation

| Rule                                      | Evidence                                                                                                                                                               |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Founder approval authoritative            | Every employee change goes through the gateway and approval floor; a launch grants nothing (Chrome: the approved task was created exactly once).                       |
| Coordinator cannot exceed or self-approve | One tool, 2 calls max, draft only (Chrome and unit). The coordination commands are founder-only, cannot be granted, and are unreachable from the gateway (scenario 8). |
| No permission changes by agents           | No tool changes configuration or access (2.6 test); `workforce.coordinate` cannot be granted (scenario 8).                                                             |
| No unbounded loops                        | No automatic retries; one run per assignment (scenario 13, Chrome); bounded plans.                                                                                     |
| No duplicate mutations                    | Link deduplication, the 2.6 continuation guard, idempotent approvals (scenarios 10, 13; Chrome).                                                                       |
| No silent reassignment                    | Reassignment only by the founder, only before start (unit).                                                                                                            |
| No stale approval reuse                   | Unchanged from 2.6; continuation requests new approvals.                                                                                                               |
| No fabricated decisions or results        | Decisions founder-only (scenario 15); reports separate verified, reported and suggested (scenario 12; Chrome).                                                         |
| No secrets                                | No credential-like text in pages or storage (Chrome); evaluation files scanned (0 hits); pushed commit scanned (0 hits).                                               |

Project HQ remains local-first and single-user; there is no multi-user or server-side security claim.

## 16. Evaluation results

- **Coordination scenarios: 15 of 15 pass** (`src/evaluation/coordination.test.ts`; machine-readable in `docs/evaluation/phase-2.7/coordination-scenarios.json`):
  1. delegation to one employee;
  2. several employees;
  3. a valid dependency chain, with earlier reports passed on;
  4. cycles and depth rejected;
  5. capacity conflict visible;
  6. unknown employee IDs rejected, including from the coordinator, with at most 2 calls;
  7. unknown, archived and missing projects rejected;
  8. no AI employee can create, launch or approve, or gain the permission;
  9. cancellation;
  10. resuming a partial plan safely;
  11. one failure while others succeed, notified once;
  12. a report with correct verified status;
  13. no duplicate runs across repeats and tabs;
  14. approval notification exactly once, and dismissal sticks;
  15. meeting summaries keep decisions apart from suggestions.
- **Phase 2.5 scripted suite:** still passes. The prompt-identity guard confirms the employee prompts are unchanged.
- **Live coordinator check** (opt-in `coordinator.live.test.ts`; raw exchanges in `docs/evaluation/phase-2.7/`):

| Model                 | First prompt                                               | After the evidence-based fix                                      |
| --------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------- |
| Qwen 2.5 3B (local)   | Valid after the repair; the first call omitted `rationale` | **Valid in 1 call**, but 8 assignments for 5 people (over-splits) |
| Gemini 3.5 Flash-Lite | Valid after the repair; the first call had a 4-level chain | **Valid in 1 call**, 2 focused assignments                        |

The two fixes were: `rationale` made optional (it only explains), and "3 levels" spelled out with an example. **Gemini requests this phase: 3.**

## 17. Unit and integration tests

`npm test`: **1074 passed, 6 skipped** (82 files passed, 3 skipped). The skipped ones are the opt-in live suites: `benchmark.live`, `providers.live` and `coordinator.live`.

New this phase:

| File                                    | Tests | Covers                                                                                               |
| --------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------- |
| `evaluation/coordination.test.ts`       | 15    | the 15 coordination scenarios                                                                        |
| `commands/coordination.test.ts`         | 7     | departments, reassignment, meetings, notify/dismiss, export/restore, integrity, office blocked state |
| `features/workforce/workforce.test.tsx` | 2     | the founder flow through the real screens; drafting with the coordinator                             |

Also: the actor-guard test covering all 12 new commands; the v8 → v9 migration test; and notification target links.

`typecheck`, `lint`, `format:check` and `build` all pass.

## 18. Real-browser tests (Chrome, fresh profiles)

| Suite                           | Result                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phase 2.1                       | 25/25 PASS                                                                                                                                                                                                                                                                                                                                                             |
| Phase 2.2 (multi-tab)           | 23/23 PASS                                                                                                                                                                                                                                                                                                                                                             |
| Phase 2.3 (IndexedDB migration) | 21/21 PASS                                                                                                                                                                                                                                                                                                                                                             |
| Phase 2.4                       | 17/17 PASS. Two checks first failed on a hard-coded "schema 8"; the script now reads the current version.                                                                                                                                                                                                                                                              |
| Phase 2.6                       | 31/31 PASS                                                                                                                                                                                                                                                                                                                                                             |
| **Phase 2.7 (new)**             | **30/30 PASS**: coordinator draft, launch, dependency order, approval across tabs, report, office states, failure/blocked/continue, cancel, meeting preparation/decision/follow-up, department edit across tabs, dismissal across tabs, no duplicate runs, reload persistence, no failed saves, no console errors, no overflow (`docs/evaluation/phase-2.7/browser/`). |

During development the 2.7 suite caught one real bug (the multi-tab notifier conflict, §8) and two weaknesses in my own test (a timing read of the second tab, and the runner's timeout).

## 19. Responsive and theme results

- **Main-route sweep** (12 routes, now including `/workforce`): 1440 / 1280 / 768 / 390 in dark and light, 96 screens, no horizontal overflow, 0 console errors.
- **Phase 2.7 suite:** the Workforce page, an objective with its report, and a department, at the same four widths in both themes, plus the draft review, the office and the meeting (27 screenshots in `docs/screenshots/phase-2.7/`).

## 20. Files changed (Phase 2.7, against the verified pre-2.7 snapshot)

|             | Files                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **New**     | `src/domain/types/coordination.ts`, `src/domain/rules/{coordination,workforceEvents,reports}.ts`, `src/commands/handlers/coordination.ts`, `src/runtime/{coordinator,workforceDriver}.ts`, `src/app/workforce.ts`, `src/features/workforce/{WorkforcePage,PlanPage,DepartmentPage,presentation}.tsx/ts`, `src/features/meetings/MeetingCoordination.tsx`, tests (`evaluation/coordination.test.ts`, `evaluation/coordinator.live.test.ts`, `commands/coordination.test.ts`, `features/workforce/workforce.test.tsx`), `scripts/browser/phase-2-7.mjs`, `docs/evaluation/phase-2.7/`, `docs/screenshots/phase-2.7/`, this report                                                                                                                                                                                                           |
| **Changed** | `domain/{ids,errors}.ts`, `domain/types/{access,activity,agentConfig,department,meeting,notification,run,workspace,index}.ts`, `domain/rules/{access,agentConfig,runInsight,workspaceIntegrity}.ts`, `domain/seed/{departments,index}.ts`, `domain/snapshot/{decode,format,migrations}.ts`, `commands/{createCommands,execution,index,support}.ts`, `commands/handlers/meetings.ts`, `runtime/runtime.ts`, `app/{AppBoot.tsx,navigation.ts,routes.tsx}`, `app/shell/{NotificationsMenu,TopBar,notificationTarget}`, `bridge/officeViewModel.ts`, `game/entities/EmployeeSprite.ts`, `features/common/{presentation,useAgentPresence}`, `features/meetings/MeetingsPage.tsx`, `features/office/{EmployeeProfile,OfficeInspector}.tsx`, `scripts/browser/{pages,phase-2-4}.mjs`, test fixtures, docs (ARCHITECTURE, ROADMAP, TD-111–TD-116) |

Some of these are already in the pushed `97b1a09` in an earlier form (§2).

## 21. Remaining limitations

- **Departments** can be edited but not created or deleted, because they are tied to fixed office rooms.
- **Coordinator quality depends on the model.** Qwen 3B over-splits (8 assignments). You review every draft, but a small model's draft needs more editing.
- **Semantic duplicates** are not detected. Only identical titles are warned about, deliberately.
- **Assignment completion** is the owner's run delivering a completed report, or the task being marked done. A run that "completes" with a thin report counts as completed; the report section shows exactly what it said.
- **Concurrent writes from two tabs** at the same instant still raise Phase 2.2's conflict for you to resolve. The leader election removes the notifier as a systematic source; two founder edits colliding are still possible.
- **Desktop alerts** only fire while the app has a tab open (no service worker, no push), as scoped.
- **Live evaluation** was limited to the coordinator (3 Gemini requests). The full coordinated flow ran live only with a scripted model.
- **Git history (§2):** the mixed pushed commit cannot be fixed without rewriting published history.

## 22. Honest readiness assessment

- **Ready to manage a small AI team from Project HQ with a capable hosted model:**
  - define an objective;
  - get or write a plan;
  - see exactly who will do what, with which permissions;
  - launch, watch work proceed in order, decide approvals;
  - see what is blocked and why, continue or cancel;
  - read one report that separates what happened from what was said and what is suggested.
- **The coordination layer is deterministic and bounded.** Its safety does not depend on the model behaving.
- **Not ready for:** unattended operation with small local models (their drafts and reports need review), multi-user use, or anything outside one browser profile.

## Acceptance criteria

| #   | Criterion                                             | Status      | Evidence                                                                                                                             |
| --- | ----------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Phase 2.5 and 2.6 changes preserved                   | **PASS**    | Verified snapshot (0 mismatches); nothing discarded or reset; all their tests and browser suites pass.                               |
| 2   | Git history and phase boundaries documented           | **PASS**    | §2, including your two commits and the mixed pushed commit; no tags created. A clean phase checkpoint still needs your decision.     |
| 3   | Department workspaces function                        | **PARTIAL** | Workspace, edit, lead and objective work (Chrome, unit); creating and deleting departments is not supported (rooms are fixed).       |
| 4   | Workforce overview reflects real state                | **PASS**    | Derived counts and reasons (Chrome check 1; UI test).                                                                                |
| 5   | Workload derived from assignments and runs            | **PASS**    | `deriveWorkload`; scenario 5; Chrome employee panel.                                                                                 |
| 6   | Founder-controlled delegation works                   | **PASS**    | UI test; Chrome launch flow.                                                                                                         |
| 7   | Every assignment has a traceable owner                | **PASS**    | One owner per assignment and task; reassignment only by the founder (unit).                                                          |
| 8   | Multi-employee coordination works                     | **PASS**    | Scenarios 2–3; Chrome (three people in order).                                                                                       |
| 9   | Dependencies validated                                | **PASS**    | Scenarios 3–4; task dependencies mirror the plan (Chrome).                                                                           |
| 10  | Circular dependencies rejected                        | **PASS**    | Scenario 4 (cycle path shown).                                                                                                       |
| 11  | Capacity conflicts visible                            | **PASS**    | Scenario 5; review panel warnings.                                                                                                   |
| 12  | Meeting preparation works                             | **PASS**    | Chrome: two participants prepared; scenario 15.                                                                                      |
| 13  | Meeting summaries separate decisions from suggestions | **PASS**    | Scenario 15; Chrome.                                                                                                                 |
| 14  | Notifications originate from real events              | **PASS**    | `deriveWorkforceEvents` from records; Chrome (draft, approval, report, summary).                                                     |
| 15  | Duplicate notifications prevented                     | **PASS**    | Keys; scenarios 11, 14; Chrome (no duplicate key across two tabs; dismissal sticks).                                                 |
| 16  | Reports separate verified facts from AI findings      | **PASS**    | Scenario 12; Chrome.                                                                                                                 |
| 17  | Office states reflect actual activity                 | **PASS**    | Chrome scene state (waiting, blocked, idle); unit.                                                                                   |
| 18  | Coordination plans bounded and cancellable            | **PASS**    | Limits enforced; scenario 9; Chrome cancel across tabs.                                                                              |
| 19  | Partial failures cause no duplicate actions           | **PASS**    | Scenarios 10, 13; Chrome (failure → continue → one run each).                                                                        |
| 20  | Mutations use existing domain and gateway rules       | **PASS**    | Commands through `bind`/`authorizeAction`; tasks via `createTask`/`assignTask`/`changeTaskStatus`; employee actions via the gateway. |
| 21  | Existing employee execution intact                    | **PASS**    | Runtime and benchmark tests; 2.6 suite 31/31; prompt-identity guard.                                                                 |
| 22  | Phase 2.1–2.6 regression suites pass                  | **PASS**    | §18 (2.4 after its schema-version check was made current).                                                                           |
| 23  | Responsive and theme checks pass                      | **PASS**    | §19 (96 + 27 screens, no overflow).                                                                                                  |
| 24  | Documentation and final report complete               | **PASS**    | This report; ARCHITECTURE, ROADMAP, TD-111–TD-116; machine-readable evaluation results.                                              |
