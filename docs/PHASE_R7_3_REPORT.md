# R7.3 report: one workforce status across every React surface

Date 2026-12-12. Nothing was committed, tagged, branched, stashed or pushed. R7.4 was not started. The
R7.1 domain rules and the R7.2 office were not changed.

## 1. Initial state

`master` at `0a8daed`; nothing staged; 146 changed paths (R1–R7.2, uncommitted). R7.2 accepted with
limitations: the office used the R7.1 rule, React lists did not.

## 2. Consumer audit (verified in source, before changes)

| Consumer                                                                                                | Source of status                             | Interpretation before                                                                             | Migration                                                              |
| ------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| People panel (`app/shell/PeoplePanel.tsx`)                                                              | `displayStatus(status, useAgentPresence)`    | "Working" for a task in progress with no run; count by that                                       | shared activity; count by real execution                               |
| Office inspector (`features/office/OfficeInspector.tsx`): team list, nearby preview, room people, count | same, via `EmployeeStatus`                   | same                                                                                              | same                                                                   |
| Roster pill `EmployeeStatus` (inspector, Dashboard, Employees, now project/meeting/assignee lists)      | `displayStatus`                              | same                                                                                              | rebuilt on the shared activity                                         |
| Employee card and profile (`employeeState.employeeNow`)                                                 | its own run → meeting → task → blocked order | truthful about runs, but blocked below assigned, no failed or suspended, a waiting run = approval | rebuilt on the shared activity, R7.1 order                             |
| Card "needs you" list (`EmployeeCard`)                                                                  | `deriveAttention`                            | expired requests listed until the sweep                                                           | expiry at render                                                       |
| Dashboard (`DashboardPage`, `stores/selectors.selectDashboardMetrics`)                                  | `deriveEmployeeStatus` (tasks)               | Working = people with a task in progress; Available = no open task; team list via pill            | Working = real runs; Available = shown available; assigned in the hint |
| Employees page (`EmployeesPage`, `workforce.statusBreakdown`)                                           | task status                                  | "n of m working" by task; breakdown working/reviewing/blocked/idle; "Working on"                  | shared activity breakdown; "Current task"                              |
| Project details team (`ProjectDetailsPage`)                                                             | `deriveEmployeeStatus` + `WORK_STATUS`       | task-based                                                                                        | shared pill                                                            |
| Meeting planner attendees (`ScheduleMeetingDialog`)                                                     | `WORK_STATUS[summary.status]`                | task-based                                                                                        | shared pill                                                            |
| Task assignee picker (`AssigneePicker`)                                                                 | `WORK_STATUS[summary.status]`                | task-based                                                                                        | shared pill                                                            |
| New work people list (`newWorkSteps.ContextStep`)                                                       | `displayStatus`                              | as People                                                                                         | shared activity                                                        |
| Needs you (`app/attention.ts`, `useAttention`)                                                          | approvals by status only                     | expired-but-unswept requests listed for up to ~60 s                                               | `isExpired` at render                                                  |
| Office view model                                                                                       | R7.1 rule (R7.2)                             | —                                                                                                 | unchanged; its presentation rule is now shared                         |

Left as they are, with reasons: `selectEmployeeSummaries().status` and `deriveEmployeeStatus` still feed
non-display uses (Employees page's "current task" focus, `selectEmployeeStatus`); `statusBreakdown` is
no longer displayed but keeps its own test; `deriveAgentPresence` and `hasBlockedAssignment` remain domain
functions with tests (no React consumer).

## 3. Files changed

| File                                                                                                                                       | Status                        | Change                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/features/common/workforceActivity.ts`                                                                                                 | new                           | `selectWorkforceActivity` (shared memo), `ACTIVITY_STATUS` (one wording table), `shownActivity`, `activityCounts`, `resetWorkforceActivityCache` |
| `src/features/common/useWorkforceActivity.ts`                                                                                              | new                           | the hook every surface uses                                                                                                                      |
| `src/features/common/EmployeeStatus.tsx`                                                                                                   | edited                        | pill on the shared activity; `status` prop removed                                                                                               |
| `src/features/common/presentation.ts`                                                                                                      | edited                        | `WORK_STATUS` and `displayStatus` removed (no consumer left)                                                                                     |
| `src/features/common/useAgentPresence.ts`                                                                                                  | **deleted**                   | no consumer left; it was the second interpretation                                                                                               |
| `src/app/shell/PeoplePanel.tsx`                                                                                                            | edited (untracked since R4)   | shared activity; "n of m working · k assigned"                                                                                                   |
| `src/features/office/OfficeInspector.tsx`                                                                                                  | edited (already modified)     | team count on the shared activity; pills                                                                                                         |
| `src/features/employees/employeeState.ts`                                                                                                  | edited (untracked since R5)   | `employeeNow(activity, state, runs)`: R7.1 order, failed and suspended, `also`                                                                   |
| `src/features/employees/EmployeeHeader.tsx`                                                                                                | edited (untracked)            | "Also: …" line                                                                                                                                   |
| `src/features/employees/EmployeeCard.tsx`, `EmployeeProfilePage.tsx`                                                                       | edited (untracked)            | shared activity; card attention with expiry at render                                                                                            |
| `src/features/employees/EmployeesPage.tsx`                                                                                                 | edited (already modified)     | breakdown by shown state                                                                                                                         |
| `src/features/employees/workforce.ts`                                                                                                      | edited                        | focus label "Working on" → "Current task"                                                                                                        |
| `src/features/dashboard/DashboardPage.tsx`                                                                                                 | edited                        | Working, Available, team, summary sentence; "In progress" hint                                                                                   |
| `src/stores/selectors.ts`                                                                                                                  | edited                        | `peopleWorking` and `peopleAvailable` removed from `selectDashboardMetrics`                                                                      |
| `src/features/projects/ProjectDetailsPage.tsx`, `src/features/meetings/ScheduleMeetingDialog.tsx`, `src/features/tasks/AssigneePicker.tsx` | edited                        | shared pill                                                                                                                                      |
| `src/features/work/newWorkSteps.tsx`                                                                                                       | edited (untracked since R6)   | shared activity in the people list (readiness unchanged)                                                                                         |
| `src/app/attention.ts`, `src/app/useAttention.ts`                                                                                          | edited (untracked)            | `deriveAttention(…, now)`; expiry at render                                                                                                      |
| Tests                                                                                                                                      | see §11                       |                                                                                                                                                  |
| `scripts/browser/office-activity.mjs`                                                                                                      | edited (untracked since R7.2) | R7.3 agreement checks and screenshots                                                                                                            |
| `docs/screenshots/r7-3/`, this report                                                                                                      | new                           |                                                                                                                                                  |

## 4. Status selector architecture

```
records (employees, tasks, approvals, executions, plans, meetings, accessProfiles) + runs + seen
   ↓ selectWorkforceActivity(…, now)  — one R7.1 derivation, memoised for every caller
   ↓ useWorkforceActivity()           — subscribes to exactly those collections
   ↓ shownActivity(activity)          — = the office marker (officeActivity, R7.2) or available
   ↓ ACTIVITY_STATUS[state]           — one wording table
People · inspector · pill · Dashboard · Employees · New work · project/meeting/assignee lists
card and profile: employeeNow(activity, …) — same state, with detail and "Also: …"
```

- **One derivation per change, shared.** The memo keeps the last result while every record collection,
  the runs and the seen list are the same objects (the stores replace a collection when it changes).
  All rows, panels and pages read the same `Map`; nothing scans per row.
- **Expiry without a timer.** The memo also stores the earliest `expiresAt` among requests still waiting;
  a render at or after it derives again, so a request past its expiry stops showing as "Needs your
  approval" on the next render, with no timer or polling.
- **No new state.** No store, persistence, field or schema; `now` comes from `systemClock` at render.
- **The same presentation rule as the office.** `shownActivity` calls R7.2's `officeActivity`, so "a
  paused run is shown as assigned" exists once.

## 5. Words

| Shown state                        | Label                            | Tone      | Pulse                |
| ---------------------------------- | -------------------------------- | --------- | -------------------- |
| failed (unresolved, unseen)        | Run failed                       | danger    | —                    |
| waiting for approval               | Needs your approval              | warning   | —                    |
| blocked                            | Blocked                          | warning   | —                    |
| running                            | **Working** (the only "Working") | accent    | while a run executes |
| suspended                          | Suspended                        | neutral   | —                    |
| in a meeting                       | In a meeting                     | secondary | —                    |
| assigned (no run, or a paused run) | Assigned                         | info      | —                    |
| available                          | Available                        | neutral   | —                    |

Counts: "working" = people with a run executing (`execution.kind === 'executing'`, the same truth that
drives typing); "assigned" = people shown assigned. Both appear only where a count was shown before.

## 6. People and the office inspector

Each row shows the shared label (and its accessible name, e.g. "Ryan Miller, Frontend Developer.
Assigned. Show in the office"). Headers: "1 of 5 working · 1 assigned" (the assigned part only when
non-zero). Selection, camera focus and close behaviour are unchanged (hud, camera and profile browser
scripts pass).

## 7. Employee card and profile

`employeeNow` now takes the shared activity. Labels: Run failed (with the failure category and task),
Waiting for your approval (with the request's summary), Blocked task / Blocked assignment (with reason),
Working now (run phase and step), Suspended, In a meeting, Task in progress / Task in review ("· no AI
run right now"), Run paused (a decided request not yet resumed), Not started yet / Waiting on earlier
work / No open work. `working` is execution truth. A new "Also: …" line lists the other reasons (e.g.
"Also: an AI run in progress", "an unresolved failed run (seen)", "AI access suspended"), so a secondary
reason is never hidden by the headline. Layout, actions and the four tabs are unchanged (tested).

## 8. Dashboard metrics (documented changes)

| Metric                                                                              | Before                                    | After                                                                              |
| ----------------------------------------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------- |
| Working                                                                             | people whose active task is `in_progress` | people with an AI run executing; hint "of 5 · 1 assigned" when someone is assigned |
| Available                                                                           | people with no active and no blocked task | people shown available ("nothing needs them")                                      |
| In progress (tasks)                                                                 | hint "tasks being worked on"              | same count; hint "tasks marked in progress" (a label, not proof of work)           |
| Team list, "n of m working" and the summary sentence                                | task status                               | shared activity / real execution                                                   |
| Blocked, Completed, Awaiting review, Overdue, Unassigned, Meetings, Active projects | —                                         | unchanged                                                                          |

`selectDashboardMetrics` no longer returns `peopleWorking` / `peopleAvailable` (they encoded the old
meaning); the page computes them from the shared activity. Completed, cancelled and failed work can never
count as working: only a run in `preparing`/`running` does (tested).

## 9. New work

The Context step's people list shows the shared label and dot. Readiness, the five steps, manual and
coordinator paths, validation, Launch and limits are unchanged (new-work browser script 31/31; R6 unit
tests pass unchanged).

## 10. Needs you: expiry and failures

- `deriveAttention(state, runs, seen, now)` lists a request only while `status === 'pending'` and
  `!isExpired(expiresAt, now)`: the same predicate the commands use to refuse a late decision
  (`domain/rules/runs.ts`, `now >= expiresAt`). At the expiry instant it is no longer listed.
- `useAttention` and the card read `now` at render; nothing is written (the record stays `pending` until
  the runtime's sweep records `expired`, which remains its job). No timer or polling was added.
- Remaining boundary: with no render at all (nothing changes, no interaction), the badge updates at the
  next render or when the sweep writes `expired` (≤ 60 s). There is no timer by design.
- Failures: unchanged R7.1 rule (resolved by task done/cancelled, reassignment, plan cancelled/closed;
  seen hides without resolving). Navigation to approvals, runs and task drawers is unchanged.

## 11. Tests

| File                                              | Tests       | Covers                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `features/common/workforceActivity.test.ts` (new) | 19          | memo: shared while records are the same, derived again on record, runs or seen changes, and at a waiting request's expiry with the same inputs (no timer); one "Working"; task labels (in progress/in review → Assigned, blocked, todo → Available) never working; counts; **cross-surface**: for every state, office marker = list label = card kind, and "working" = office typing (10 cases) |
| `features/common/activitySurfaces.test.tsx` (new) | 9           | the real screens on real records: People, inspector (+ the office view model), card, profile (tabs unchanged), Dashboard, Employees, New work, a run ending changes every surface, Needs you dropping an expired request at render with the record unchanged                                                                                                                                    |
| `app/attention.test.ts`                           | 17 (10 new) | expiry: before, exactly at, just after, recorded pending long after (record untouched), recorded expired/approved/rejected/cancelled/stale; same boundary as the runtime                                                                                                                                                                                                                        |
| `features/employees/employeeState.test.ts`        | 15 (4 new)  | approval from a record, failed vs seen, suspended (and still running), "Also"                                                                                                                                                                                                                                                                                                                   |

Modified assertions (old behaviour, reasons in the tests): employeeState: a waiting run without a request
is now "Run paused" (assigned), not "Waiting for your approval" (R7.1 decision C); Dashboard: an
in-progress task without a run is "Assigned", Working 0; selectors: the two removed metrics.

Browser (`office-activity.mjs`, now 22 checks): the inspector says what every sprite shows while a run
executes, while waiting for approval, after a failure and at rest; the inspector's and People's counts
match the typing sprites; every profile's line matches its sprite; the Dashboard's Working equals the
typing sprites and its team matches; New work's list matches. The approval-expiry case is covered in unit
and React tests (waiting out a real expiry in the browser was not done).

## 12. Results

| Check                             | Result                                                                                                                                          |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit suite                        | 109 files (106 passed, 3 skipped); **1,407 passed, 6 skipped, 0 failed** (R7.2: 1,365; +42)                                                     |
| Typecheck, lint, production build | exit 0                                                                                                                                          |
| Format check                      | failed once (line wrapping in `workforceActivity.test.ts` and `EmployeeCard.tsx`); fixed with prettier; exit 0; the affected tests re-run green |
| Full browser suite (18 scripts)   | **18/18; 484 passed, 0 failed, 0 skipped, 0 errors**; pages: 96 screens, no overflow, 0 console errors                                          |

## 13. Performance

**Status cost per render** (synthetic records; three surfaces showing everyone, as the office screen does):

| Employees / runs / tasks / plans | Before (each surface, per employee) | After: first derivation / shared (cached) | Needs you |
| -------------------------------- | ----------------------------------- | ----------------------------------------- | --------- |
| 5 / 50 / 30 / 5                  | 52 µs                               | 47 / 12 µs                                | 31 µs     |
| 5 / 300 / 200 / 20               | 245 µs                              | 244 / 9 µs                                | 249 µs    |
| 20 / 300 / 500 / 50              | 697 µs                              | 328 / 19 µs                               | 299 µs    |
| 50 / 300 / 1,000 / 100           | 1,971 µs                            | 944 / 32 µs                               | 694 µs    |

**Production, same session, R7.2 build vs R7.3 build, alternating** (perf.mjs 4 × 2 runs each;
hud-perf.mjs 2 × 2 runs each; medians):

| Metric                                           | R7.2           | R7.3           |
| ------------------------------------------------ | -------------- | -------------- |
| Cold office usable, desktop / phone 4× + slow 4G | 840 / 5,839 ms | 772 / 6,030 ms |
| Deep link shown, desktop / phone                 | 255 / 2,560 ms | 274 / 2,594 ms |
| Idle busy, desktop / phone 4×                    | 6.3 / 28.9 %   | 6.8 / 28.8 %   |
| Walking drawn fps, desktop / phone 4×            | 71.6 / 71.2    | 72.2 / 71.9    |
| People panel open (desktop / phone 4×)           | 7.0 / 31.5 ms  | 7.0 / 30.3 ms  |
| Needs you open (desktop / phone 4×)              | 5.2 / 20.9 ms  | 5.3 / 22.6 ms  |
| Busy with People open, desktop / phone 4×        | 7.5 / 31.5 %   | 7.4 / 29.1 %   |
| Listeners, nodes, WebGL contexts after cycles    | 0 growth       | 0 growth       |
| Texture memory, console errors                   | 30.6 MB, 0     | 30.6 MB, 0     |

Within noise everywhere. One infrastructure event: the first A/B attempt's first perf.mjs run stalled
(no output for 30 min, no CPU work of ours); its processes were stopped and the A/B re-run with a
6-minute limit per probe, where all 12 probes completed normally (155–159 s each).

## 14. Screenshots

`docs/screenshots/r7-3/`: People beside the office and the Dashboard at 1440, 768 and 390
(emulated viewports, not devices). The 390 px Dashboard hints were shortened after the first screenshots
showed them truncated.

## 15. Known limitations

- Needs you and the lists update at the next render after a request expires; with no render at all, the
  runtime's sweep (≤ 60 s) triggers it. No timer by design (brief).
- The approval-expiry path is proven in unit and React tests, not by waiting out a real expiry in the
  browser.
- "Seen" remains per browser (R7.1 decision D).
- Reduced motion is still read at office start (R9).
- No physical-device validation.

## 16. Deferred

R7.4 off-screen attention, R7.5 failure inspection, R7.6 deliverable review. `deriveEmployeeStatus`,
`selectEmployeeSummaries().status` and `statusBreakdown` could be retired once nothing reads them.

## 17. Git status

`master` at `0a8daed`; nothing staged; no stash, branch or tag. 146 paths before, 162 after: newly
modified `EmployeeStatus.tsx`, `presentation.ts`, `DashboardPage.tsx`, `employees/workforce.ts`,
`ScheduleMeetingDialog.tsx`, `ProjectDetailsPage.tsx`, `AssigneePicker.tsx`, `stores/selectors.ts`,
`stores/selectors.test.ts`; deleted `useAgentPresence.ts`; new `workforceActivity.ts`,
`useWorkforceActivity.ts`, `workforceActivity.test.ts`, `activitySurfaces.test.tsx`,
`docs/screenshots/r7-3/`, this report. Every other edited file was already modified or untracked. No
other file changed.

## 18. Acceptance and invariant-to-test mapping

| #   | Criterion                                | Status                              | Proven by                                                                                            |
| --- | ---------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 1   | People uses R7.1                         | PASS                                | activitySurfaces "People…"; browser "People says what every sprite shows"                            |
| 2   | Inspector uses R7.1                      | PASS                                | activitySurfaces "office inspector…"; browser inspector agreement at four stages                     |
| 3   | Cards and profiles use the same status   | PASS                                | employeeState tests; activitySurfaces card and profile; browser "every profile's line…"              |
| 4   | Dashboard working = real execution       | PASS                                | DashboardPage test (Working 0 for a task in progress); activitySurfaces Dashboard; browser Dashboard |
| 5   | New work list truthful                   | PASS                                | activitySurfaces New work; browser New work; new-work script 31/31                                   |
| 6   | Needs you drops expired requests at once | PASS (at the next render; no timer) | attention expiry tests 1–9; activitySurfaces Needs you                                               |
| 7   | Needs you respects R7.1 resolution       | PASS                                | attention "R7.1: a failure leaves the list…" (unchanged)                                             |
| 8   | All surfaces agree on the primary status | PASS                                | cross-surface test (10 cases); browser agreement checks                                              |
| 9   | Secondary reasons accessible             | PASS                                | employeeState "lists what else applies"; "Also" line; card attention list                            |
| 10  | R5/R6 interactions intact                | PASS                                | profile tabs test; profile, new-work, hud, camera, sheets scripts                                    |
| 11  | No domain or persistence change          | PASS                                | §3, §17 (R7.1 files untouched)                                                                       |
| 12  | Performance measured                     | PASS                                | §13                                                                                                  |
| 13  | Unit and integration tests pass          | PASS                                | §12                                                                                                  |
| 14  | Full browser suite passes                | PASS                                | §12 (one run)                                                                                        |
| 15  | Typecheck, lint, format, build pass      | PASS                                | §12                                                                                                  |
