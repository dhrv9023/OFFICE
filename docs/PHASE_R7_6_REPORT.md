# Phase R7.6: deliverable review

**Verdict: PASS WITH LIMITATIONS** (2026-12-15). The approved scope is built, and three consecutive full browser
suites now pass (section 14). Limitations are in section 11.

**History.** This report was first delivered on 2026-12-14 as BLOCKED: the scope was complete, but the three-suite gate was
not met because of open issue #24, which fails just as often on the R7.5 code. Section 7 is that record, unchanged. #24 was
then investigated and fixed as its own task.

## 1. Summary

- **One report view.** What the employee said is shown beside what the system executed. It replaces two
  separate versions that disagreed.
- **Ways in.** The task and the plan link straight to the report; the employee's Work tab shows the same
  view.
- **Honest about history.** The run page, task and plan say that only the latest 300 runs are kept and
  older ones are removed with their reports.
- **Not added:** review commands (accept, request changes, reject), storage, schema, artifacts.

Three faults in the old versions were fixed as part of making them one:

| Before                                                                                          | Now                                                 |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Sending a Talk reply counted as a change, so a false claim in it was not marked on the run page | Marked "Not verified"                               |
| An action retry's own text ("Retry succeeded.") was shown as the employee's words               | Shown as written by Project HQ                      |
| Run cards listed the employee's own step summaries under "Evidence"                             | Only recorded actions count; steps stay in the plan |

## 2. Recovered scope

The repository itself only names the phase: "R7.6 deliverable review" (`docs/PHASE_R7_3_REPORT.md:222`).
The detail comes from the R7 planning messages:

| Source                                       | Text                                                                                                                                                                                                                                   |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R7.0 audit, section 11 (2026-12-09)          | "One renderer: a single view showing 'their report' beside 'what was actually done', reachable from the task, the employee's Work tab and the plan. State that old runs are pruned. Out of scope unless approved: no review commands." |
| Your approval in the R7.1 brief (2026-12-09) | "R7.6: Deliverable review. One consistent view for employee reports and execution evidence." and "We should not casually introduce a new artifact-storage system in R7.6."                                                             |

These agree, so the scope gate passed. An earlier draft list called R7.6 "Consistency and polish"; your
approval replaced it, and that work is R7.7.

Documents searched: every file in `docs/` (including the roadmap, blueprint, audit, open issues and all R7
reports), source and scripts, and the planning messages.

| Requirement                                                                | Original source       | State before                                        | R7.6 action                   |
| -------------------------------------------------------------------------- | --------------------- | --------------------------------------------------- | ----------------------------- |
| One renderer, words beside actions                                         | Audit 11.6; approval  | Partial: two versions (`DeliverableView`, run page) | Implemented                   |
| Reachable from the task                                                    | Audit 11.6            | Missing                                             | Implemented                   |
| Reachable from the Work tab                                                | Audit 11.6            | Partial: old version in the card                    | Now the same view             |
| Reachable from the plan                                                    | Audit 11.6            | Partial: link to the run only                       | Link to the report            |
| Say that old runs are removed                                              | Audit 11.6            | Missing, except on "Run not found"                  | Implemented                   |
| Employee, project and task with the report                                 | R7 brief, section 10  | Only for runs that did not finish                   | Also for finished linked runs |
| Review commands                                                            | R7 brief, section 10  | Do not exist                                        | Excluded: not approved        |
| Files, previews, artifact storage                                          | R7 brief; approval    | Do not exist                                        | Excluded                      |
| Panning cost, approval expiry, desks, older recovery buttons, real devices | R7.6 brief, section 8 | Open                                                | Excluded: R7.7                |

## 3. How it works

| Data                            | Behaviour                                                                                    |
| ------------------------------- | -------------------------------------------------------------------------------------------- |
| Normal                          | Report, author, time and status; each action with its outcome, approval and affected records |
| Nothing written                 | "No report was written." (or "Nothing yet." while running)                                   |
| Written by Project HQ           | Said so; never checked or shown as the employee's claim                                      |
| Claimed change, none recorded   | "Not verified", quoting the claim                                                            |
| Execution record no longer kept | The run's own last recorded step is shown, and said to be that                               |
| Planned task without a kept run | "No run is kept for this task: it has not started, or its run was removed."                  |
| Task no plan names              | No report section: a one-off instruction records no task, so none is guessed                 |
| Removed run                     | "Run not found", with the 300-run limit                                                      |

Approving a waiting change updates the open page without a reload.

## 4. Files changed

| File                                                                               | Why                                                                      |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `src/domain/rules/runReport.ts` (new)                                              | The one rule: author, words, actions, unbacked claims; runs of a task    |
| `src/features/runs/RunReport.tsx` (new)                                            | The one view, for the run page and run cards                             |
| `src/features/runs/reportLink.ts` (new)                                            | The report link and the retention sentence                               |
| `src/features/tasks/TaskReports.tsx` (new)                                         | "Reports" in the task panel (latest five)                                |
| `src/features/runs/RunDetailPage.tsx`                                              | Uses the view; report links land on it; context for finished linked runs |
| `src/features/agents/RunCard.tsx`                                                  | Uses the view                                                            |
| `src/features/tasks/TaskDetailsDrawer.tsx`                                         | Shows `TaskReports`                                                      |
| `src/features/workforce/PlanPage.tsx`                                              | "Read report" link and the retention sentence                            |
| `src/features/agents/DeliverableView.tsx` (deleted)                                | Replaced; its only user was `RunCard`                                    |
| `src/domain/rules/runReport.test.ts`, `src/features/runs/runReport.test.tsx` (new) | Tests                                                                    |
| `scripts/browser/report-view.mjs` (new), `run.mjs`                                 | Browser checks (the suite now has 21 scripts)                            |

`docs/OPEN_ISSUES.md` also records the new evidence on #24 and adds #26.

## 5. Architecture

Unchanged: stores and commands, then pure domain rules, then React. Phaser is not involved. The rule is
pure and reuses `executionsOfRun`, `executionEntityIds`, `claimedChanges` and `runsOfAssignment`. No new
command, permission, status, stored state, schema, dependency or runtime change. R7.5 failure
classification, resolution, recovery rules and the 300-run limit are unchanged, and its browser script
passed in all three full runs below.

## 6. Tests

| Check                   | Result                                                                           |
| ----------------------- | -------------------------------------------------------------------------------- |
| Typecheck, lint, format | Pass                                                                             |
| Production build        | Pass                                                                             |
| Unit and integration    | 119 files passed, 3 skipped; **1,573 passed, 6 skipped, 0 failed** (R7.5: 1,558) |
| New tests in that total | 15                                                                               |
| New browser script      | 15 of 15 checks                                                                  |

No test was removed, skipped or weakened, and no timeout was changed. Source was unchanged (by hash) from
these checks to the end.

## 7. Full browser suites: gate not met

Completed full runs on the final code, in order. The runner never retries.

| Run | Time           | Scripts passed | Checks passed | Checks failed | Skipped | Script failures                        |
| --- | -------------- | -------------- | ------------- | ------------- | ------- | -------------------------------------- |
| A   | 19:17 to 19:43 | 20 of 21       | 543           | 0             | 0       | `phase-2-6`: timed out                 |
| B   | 19:43 to 20:09 | **21 of 21**   | 554           | 0             | 0       | None                                   |
| C   | 20:09 to 20:35 | 19 of 21       | 526           | 0             | 0       | `phase-2-6` and `phase-2-4`: timed out |

A script that times out stops, so its remaining checks did not run. Two earlier attempts were cut off
during the first suite: one when the session restarted, one for a cause not confirmed (possibly its console
window being closed). No script had failed in either, and neither is counted.

**`phase-2-6` is #24.** After an approval is refused because the employee lost the permission, the run
stays "waiting for approval". Both tabs report that nobody leads, and three requests wait for a lock nobody
holds. R3 recorded the same thing at the same step.

To test whether R7.6 caused or worsened it, both scripts were run alone on the saved R7.5 code and on the
R7.6 code, alternating, 10 rounds each, with identical test scripts:

| Script      | R7.5 code      | R7.6 code      |
| ----------- | -------------- | -------------- |
| `phase-2-6` | 7 of 10 failed | 6 of 10 failed |
| `phase-2-4` | 0 of 10 failed | 0 of 10 failed |

So R7.6 is not the cause. It fails far more often today than before (1 of 7 in R3, none in the final runs
of R7.4 and R7.5); why is not known. Chrome has not been updated since 5 December. At this rate three clean
suites in a row are unlikely, and repeating until they appear would prove nothing.

**`phase-2-4` failed once and is unexplained.** Its first run never reached "waiting for approval". It
passed in runs A and B and in all 20 rounds above. It is recorded as open issue #26.

## 8. Responsive

Checked at 1440×900, 768×1024, 390×844 and 844×390, dark and light, for a full report, a very long report
with a long unbroken link, the Work tab and the task panel: nothing overflows. The two parts are side by
side when their container has room, and stacked on a phone and in the Work tab. These are emulated sizes,
not real devices.

## 9. Performance

Development server, three runs each; medians in ms.

| Opening             | R7.5, 1 run saved | R7.6             | R7.5, 300 runs   | R7.6             |
| ------------------- | ----------------- | ---------------- | ---------------- | ---------------- |
| Run page            | 26.4, 29.8, 29.9  | 22.8, 28.4, 36.6 | 20.3, 20.5, 13.5 | 24.2, 24.3, 20.9 |
| Runs list           | 21.9, 21.7, 21.2  | 22.5, 21.7, 22.0 | 20.9, 25.3, 22.3 | 38.5, 34.4, 37.6 |
| Employee's Work tab | 21.0, 39.2, 21.7  | 24.5, 23.1, 22.1 | 28.4, 25.3, 25.5 | 30.4, 30.1, 29.1 |
| Task panel          | 29.1, 27.1, 29.0  | 27.6, 24.8, 31.3 | 18.6, 18.7, 22.5 | 23.8, 21.5, 22.5 |
| Plan page           | 15.7, 15.8, 15.0  | 15.5, 15.2, 15.3 | 58.9, 60.3, 44.9 | 58.8, 44.3, 51.3 |

- With a full history the **runs list opens about 9 to 18 ms slower**; its cards now show actions and
  approvals (1,420 page elements, was 1,060). Other screens are within about 7 ms.
- React updates when opening the runs list: 2 in both. For 20 unrelated project edits with it open: 23, 23, 23
  in R7.5 and 24, 23, 23 in R7.6.
- First measurements led to two reductions: the task panel lists five runs instead of all, and cards do not
  repeat the action counts.
- Each view adds three store subscriptions and one memoised calculation. No polling, timer or stored index.
  The calculation was not timed on its own.
- Main JavaScript 1,026.72 kB (R7.5: 1,024.78); CSS 63.03 kB (62.84); office bundle unchanged.

## 10. Accessibility

- The report is a named region with headings; statuses are words, not colour alone.
- A report link moves focus to the report, and Tab continues from there. Checked by keyboard from the plan.
- Back returns to the same task.
- New links are 44 px high on touch.
- No screen reader was used.

## 11. Limitations and open issues

R7.6:

- The three-suite gate was not met at first (section 7); it is now (section 14).
- Reports are shown as plain text, so Markdown signs such as `##` are visible. The app has no Markdown
  renderer and none was added.
- "Not verified" recognises claims by their wording, and only when the run changed nothing. A run that made
  one change and claims another is not marked. This rule existed before.
- A one-off instruction is not linked to a task, so its report is reached from the Work tab or the runs list.
- The plan's consolidated report and meeting summaries remain separate summaries.

Still open from R7.5 (not fixed here): older Retry and Continue buttons are less strict than the run page;
the employee card and profile can miss model connections that load after a reload; "Provider not set up" can
be judged from wording; saving and provider problems show only when Continue is pressed; history is limited
to 300 runs; a retry run that fails again ends as completed. "What it was for" now also appears on finished
runs linked to a plan or meeting, and on action retries.

## 12. Handoff to R7.7 (not started)

1. Panning cost of the off-screen attention buttons: compare the 100 ms glide with immediate and coalesced
   updates, with five employees and a larger workforce.
2. Approval expiry on surfaces that wait for the once-a-minute cleanup.
3. People without desks: whether a reliable position exists.
4. Older Retry and Continue buttons: align them with the command validation.
5. Real phones and tablets.

**Before R7.7:** #24 needed its own investigation. Done (section 14).

## 13. Git

Branch `master` at `0a8daed`, unchanged. Nothing was staged, committed, pushed, stashed, reset or cleaned.
Compared with the start by hash, only the files in section 4 differ under `src` and `scripts`, and `server/`
is unchanged. One file was deleted, `DeliverableView.tsx`, as explained there.

Screenshots: `docs/screenshots/r7-6/`, taken in run B.

## 14. Closure (2026-12-15)

#24 was a browser lifecycle fault in the run lock, not part of R7.6. Cause: `ISSUE_24_INVESTIGATION.md`. Fix and evidence:
`ISSUE_24_FIX_REPORT.md`. No R7.6 product file was changed for it.

| Run | Time (2026-12-15) | Scripts      | Checks passed | Failed | Skipped | Errors | Timeouts |
| --- | ----------------- | ------------ | ------------- | ------ | ------- | ------ | -------- |
| 1   | 15:27 to 15:55    | **22 of 22** | 577           | 0      | 0       | 0      | 0        |
| 2   | 15:55 to 16:23    | **22 of 22** | 577           | 0      | 0       | 0      | 0        |
| 3   | 16:23 to 16:52    | **22 of 22** | 577           | 0      | 0       | 0      | 0        |

The 21 scripts of section 7, unchanged, plus `page-departure` for #24. Typecheck, lint, format and build pass; unit tests:
1,600 passed, 6 skipped, 0 failed. `phase-2-6` then passed 10 more times alone.

`phase-2-4` (#26) passed every time. Its single failure in run C is still unexplained, so #26 stays open.

R7.7 was not started, and nothing was staged or committed.

---

_Added 2026-12-15: R7.7 dealt with the handoff list in section 12. See `PHASE_R7_7_REPORT.md`. The report above is as delivered._
