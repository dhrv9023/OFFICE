# Phase R7.7: final UI closeout

**Verdict: PASS WITH LIMITATIONS.** Every handed-off item is done or closed with a reason, and three consecutive full browser
suites pass on the final code. The limitations (section 13) are known and none blocks release of the UI.

**UI IMPLEMENTATION FROZEN — RETURN TO THE MAIN PRODUCT ROADMAP.**

## 1. Scope

The five items handed off in `PHASE_R7_6_REPORT.md` section 12 match the approved R7.7 brief; there was no conflict. Each was
checked against the current code first.

| Item                      | Source                      | Found in the code                                                                                                                           | Result                          |
| ------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| A. Overlay panning cost   | R7.4 report, 17; R7.6, 12.1 | Still there: 47 React updates in 5 s of panning                                                                                             | Fixed                           |
| B. Approval expiry        | R7.4 report, 19; R7.6, 12.2 | Still there: Approvals, Workforce, Department, profile, plan, run pages and the notice inside dialogs could ask for up to a minute too long | Fixed                           |
| C. People without desks   | R7.4 report, 19; R7.6, 12.3 | Cannot exist in a saved workspace                                                                                                           | Closed, no change               |
| D. Recovery buttons       | R7.5 report, 19; R7.6, 12.4 | Still there, on the plan page and in run cards                                                                                              | Fixed                           |
| F. Devices, accessibility | R7.6, 12.5                  | One fault found: the top bar with large text on a phone                                                                                     | Fixed; no real device available |
| E. Issue #24              | `ISSUE_24_FIX_REPORT.md`    | Fixed; not touched                                                                                                                          | Verified                        |
| #18 and #26               | `OPEN_ISSUES.md`            | Open                                                                                                                                        | Assessed only                   |

## 2. A: panning with people off screen

Six versions were measured as production builds with five people needing the founder, three rounds each.

| Version                                              | Desktop busy % | Phone busy % (4× slower) | React updates in 5 s | Movement                |
| ---------------------------------------------------- | -------------- | ------------------------ | -------------------- | ----------------------- |
| R7.4: 10 updates a second, with a glide              | 11.1           | 45.0                     | 47                   | trails by about 0.1 s   |
| Immediate, no glide                                  | 8.0            | 34.9                     | 46                   | jumps 10 times a second |
| 5 updates a second, with a glide                     | 10.3           | 44.2                     | 26                   | trails more             |
| Written to the buttons on every drawn frame          | 9.3            | 39.9                     | 3                    | follows                 |
| **Written to the buttons, at most 30 a second**      | **8.3**        | **37.3**                 | **3**                | follows                 |
| A graphics layer of their own (with either approach) | no gain        | no gain                  |                      |                         |

Chosen: the last but one. React still decides _which_ buttons exist; their position is written directly, so a moving camera
renders nothing. `OffscreenAttention.tsx`, `src/game/world/markers.ts`.

**Final build against the previous one,** measured again in one session (medians of three):

|                                 | Before      | After       |
| ------------------------------- | ----------- | ----------- |
| Panning, desktop / phone busy % | 9.7 / 45.3  | 7.8 / 40.4  |
| After panning, desktop / phone  | 5.3 / 25.1  | 5.3 / 22.5  |
| Still, desktop / phone          | 5.3 / 23.4  | 5.6 / 23.5  |
| Frames a second while panning   | 71.9 / 70.5 | 71.9 / 71.8 |
| React updates in 5 s of panning | 47 / 41     | 3 / 6       |

Phone figures vary more between sessions than desktop ones. Panning still costs more than with nobody off screen (about 6.5 / 27.4 in
the R7.4 report).

- **Larger workforce:** the office has five people and the layout fixes the desks, so more cannot be shown for real. Working out
  positions alone takes 0.005 ms for 5 people, 0.013 for 25, 0.018 for 100 and 0.061 for 500.
- **Lifecycle:** ten restarts keep 240 listeners and one canvas. Still for 5 s: no updates at all.
- Selection, focus, keyboard, reserved controls and reduced motion: the existing 30 checks pass.

## 3. B: one expiry rule

`approvalStatusAt` and `awaitsDecision` (`src/domain/rules/runs.ts`) now answer "can this still be decided?" for every screen, with
the same boundary the commands use. One timer for the whole app is set to the next expiry; there is no polling, and no record is
written. The minute cleanup is unchanged.

- An expired request is listed as expired, without buttons. Its run, plan, steps and workload stop asking for a decision.
- A decision left open when the request expires, or is decided in another tab, can no longer be made and says why.
- A step that asked for a decision reads "Asked you" once it was answered; before, it kept saying "Waiting for you".

Tested one millisecond before, at and after expiry; on redraw; in eight pages of a real browser (none still asked a quarter of a second
later); in a background tab; after a reload; late; and from two tabs.

## 4. C: people without desks

Loading, importing and resetting all pass `validateWorkspace`, which refuses an employee whose desk does not exist or is not in their
department's room (`workspaceIntegrity.ts`, tests "rejects an employee at a desk that does not exist" and the one after it). So everyone
has a real position, and no code was added. If desk-less people are ever wanted, the rule, the office layout and where such a person is
drawn would have to be decided first.

## 5. D: recovery actions

Every Continue and Retry now comes from the rule behind the run page (`runRecovery`), through one set of hooks
(`src/features/runs/recoveryActions.ts`). The runtime and gateway still check again when a button is pressed.

| Situation                                       | Run page     | Plan page before                     | Plan page and run cards now |
| ----------------------------------------------- | ------------ | ------------------------------------ | --------------------------- |
| Unresolved failure; its task deleted            | offered      | offered                              | offered                     |
| Given to someone else; plan closed or cancelled | no           | **offered**                          | no                          |
| Employee suspended or busy                      | no, says why | **offered**                          | no, says why                |
| Task done or cancelled                          | no           | no (Retry in run cards: **offered**) | no                          |
| Already continued or retried                    | no           | no                                   | no                          |

On the earlier code 13 of these 25 tests fail. In every case where an action is offered, the test also runs the real command and it is
accepted. Pressing five times starts one run. Reassign is offered only before a start and while the task can still change. Stop ignores a
second press. No new action and no automatic retry.

Also corrected while these lines were being changed: the employee card, profile and New work could show a model connection as missing after
a reload (an R7.5 limitation).

## 6. Files changed

| Area      | Files                                                                                                                                                                       |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overlay   | `OffscreenAttention.tsx`, `game/world/markers.ts`                                                                                                                           |
| Rules     | `domain/rules/runs.ts`, `coordination.ts` (workload takes the time), `runRecovery.ts`, `runReport.ts`                                                                       |
| Expiry    | `features/common/approvalNow.ts` (new), `workforceActivity.ts`, `app/attention.ts`, `AppShell.tsx`, `PendingApprovalsNotice.tsx`, `ApprovalsPage.tsx`, `app/workforce.ts`   |
| Recovery  | `features/runs/recoveryActions.ts` (new), `RunFailure.tsx`, `RunDetailPage.tsx`, `RunCard.tsx`, `PlanPage.tsx`                                                              |
| Wording   | `workforce/assignmentShown.ts` (new), `runPresentation.ts`, `PlanView.tsx`, `RunActivity.tsx`, `RunReport.tsx`, `RunContext.tsx`, `WorkforcePage.tsx`, `DepartmentPage.tsx` |
| Employees | `employeeState.ts`, `EmployeeCard.tsx`, `EmployeeProfilePage.tsx`, `work/useOwnerReadiness.ts`                                                                              |
| Top bar   | `Hud.tsx`, `NeedsYou.tsx`, `PeoplePanel.tsx`                                                                                                                                |
| Tests     | `approvalNow.test.tsx`, `recoveryConsistency.test.tsx`, `ui-closeout.mjs` (new); `OffscreenAttention.test.tsx`, `offscreen.mjs`, `coordination.test.ts`, `run.mjs`          |

**Existing assertions changed, and why.** Both described the old overlay:

1. `OffscreenAttention.test.tsx` expected one React render for each new position. It now expects the button to move with none. Two
   tests were added around it.
2. `offscreen.mjs` allowed ten position updates a second. It now allows 31, and additionally at most 10 React updates over the whole
   movement (there were about 47; the last runs show 3).

`coordination.test.ts` only passes the new time argument.

## 7. Architecture

Unchanged: domain rules, then stores and commands, then React; Phaser only draws. No new dependency, schema, stored state, status, command
or runtime capability.

## 8. Speed of rules and lists

| Rule (median)                                                 | Time      |
| ------------------------------------------------------------- | --------- |
| Expiry: checking 1,000 waiting requests                       | 0.330 ms  |
| Expiry: the shared time when nothing changed                  | 0.0005 ms |
| Recovery: one run among 300, with 1,000 actions and 200 plans | 0.057 ms  |
| Retry: one run card, same history                             | 0.047 ms  |

| Opening (ms, three runs, development server) | Before           | After            |
| -------------------------------------------- | ---------------- | ---------------- |
| Runs list, 300 runs                          | 40.8, 40.3, 40.6 | 43.4, 43.6, 41.8 |
| Work tab, 300 runs                           | 30.5, 30.3, 30.8 | 31.9, 32.7, 31.9 |
| Plan page, 300 runs                          | 66.0, 57.3, 63.3 | 67.8, 64.4, 67.4 |
| Runs list, 1 run                             | 23.5, 21.7, 22.7 | 24.1, 24.0, 22.7 |

These pages are about 1 to 4 ms slower. Main JavaScript: 1,031.20 kB (before: 1,027.33).

**Method.** Windows 11, headless Chrome 158, on an AMD laptop. "Busy" is the share of time Chrome's main thread was working, from its own
counters. The slow phone is a 390×844 window with the processor slowed four times: not a real phone. The overlay was measured before the
top-bar change, which does not touch it.

## 9. Tests

| Check                          | Result                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------ |
| Typecheck, lint, format, build | Pass                                                                           |
| Unit and integration           | 123 files passed, 3 skipped; **1,650 passed, 6 skipped, 0 failed** (was 1,600) |

Three consecutive full browser suites on the final code. The runner never retries.

| Run | 2026-12-15     | Scripts      | Checks passed | Failed | Skipped | Errors | Timeouts |
| --- | -------------- | ------------ | ------------- | ------ | ------- | ------ | -------- |
| 1   | 21:10 to 21:43 | **23 of 23** | 593           | 0      | 0       | 0      | 0        |
| 2   | 21:43 to 22:16 | **23 of 23** | 593           | 0      | 0       | 0      | 0        |
| 3   | 22:16 to 22:49 | **23 of 23** | 593           | 0      | 0       | 0      | 0        |

The 22 existing scripts plus `ui-closeout`. Source was identical by hash throughout.

**Overnight, ten more full suites ran on the same code** (2026-12-15 22:49 to 2026-12-16 04:06): all ten passed 23 of 23 scripts with 593 checks
each, with no failures, skips, errors or timeouts. That makes 13 consecutive clean suites on the final code.

**An earlier set of three also passed** (19:12 to 20:49, same counts) and was set aside. Looking at its screenshots showed the top-bar fault
in section 10, which the new script had missed because a phone's reported width grows to fit a page that is too wide. The check was
corrected, it then failed, the fault was fixed, and all three suites were repeated.

## 10. Responsive and accessibility

Thirteen screens at 1440×900, 768×1024, 390×844, 844×390 and 320×568, emulated:

| Check                                                                             | Result           |
| --------------------------------------------------------------------------------- | ---------------- |
| Window never too wide, no control cut off, every control named                    | Pass             |
| Targets 24 px or with that much room (WCAG 2.5.8); office controls 44 px on touch | Pass             |
| Keyboard: 294 stops on 12 screens, focus always visible and on screen             | Pass             |
| Reduced motion: nothing animates                                                  | Pass             |
| Text at 200 %, at 1440 and 390 wide                                               | Pass after a fix |

**The fix:** at 200 % text on a phone the top bar was wider than the screen: "Needs you" was cut off and the company menu overlapped "People".
Its labels now give way to icons according to the size of the text. Normal sizes look the same.

## 11. Issue #24

`pausableLocks.ts` was not changed. `page-departure` (23 checks: departure while holding, three tabs, two employees, approved, refused,
withdrawn, expired, stopped, tab switching, Back, reload, rapid navigation) passed in all 16 full suites of this phase, and `phase-2-6`
passed each time.

## 12. Issues #26 and #18: assessed, not changed

| Issue                                         | Reproduced today                                                                                         | Effect                                                                                                | Blocks release? | Next step                                                           |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------- | ------------------------------------------------------------------- |
| **#26** `phase-2-4` failed once on 2026-12-14 | No: 20 of 20 alone, and in all 16 suites                                                                 | A test timeout; no user report                                                                        | No              | If it returns, record the tab's state, as `phase-2-6` does          |
| **#18** Two tabs saving at once conflict      | Yes. Saves 0 to 10 ms apart: 24 of 24. 25 ms: 11 of 12. 50 ms: 0 of 12. 100 ms: 6 of 12. 250 ms: 0 of 12 | One tab shows a notice and asks which version to keep. **Nothing was lost without a notice: 0 of 72** | No              | Decide in the main roadmap, before several people share a workspace |

One person rarely saves in two tabs within a tenth of a second. Background work in another tab can coincide with a click.

## 13. Known limitations

- Panning with people off screen still costs more than without.
- At 200 % text on a phone some pages scroll a little sideways inside their sheet (a few labels and buttons do not wrap). Everything stays
  reachable.
- If one of a run's two requests has expired and the other has not, its steps still say "Waiting for you" for both.
- Reports are plain text; only the latest 300 runs are kept; a page that lost a run lock reloads on Back. See the R7.5, R7.6 and #24 reports.
- A background tab paused by the browser keeps its run until it wakes (#19).

## 14. Physical devices

**Not done.** No phone or tablet was available. Every size and touch result here is emulated, and no screen reader was run. The checklist is
`R5_REAL_DEVICE_CHECKLIST.md`.

## 15. Remaining release risks

1. Real phones and tablets: one session before real users.
2. Browsers other than Chrome 158 were not tested.
3. #18, before shared workspaces.

## 16. Recommendation

**UI implementation frozen — return to the main product roadmap.** There is no R7.8. The original redesign roadmap also listed R8 (entrance and
onboarding) and R9 (adaptive quality and real devices); the freeze sets them aside, and reopening either is a new decision.

## 17. Git

Work started on `master` at `0a8daed`, with nothing staged. At the founder's request it was committed on 2026-12-15 to the branch
`ui-redesign-r1-r7` (`4e55819`) and pushed; this report and the top-bar fix follow in a second commit on that branch. `master` is unchanged.

Screenshots: `docs/screenshots/r7-7/`, from the third run.
