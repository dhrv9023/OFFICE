# Phase R7.5: failure inspection

Short names used for evidence: **FI test** is `src/features/runs/failureInspection.test.tsx`,
**context test** is `src/domain/rules/runContext.test.ts`, **recovery test** is
`src/domain/rules/runRecovery.test.ts`, **browser** is `scripts/browser/failure-inspection.mjs`
(25 checks; names quoted below).

## 1. Verdict

**PASS WITH LIMITATIONS.**

A run that did not finish now says why it stopped, how that is known, whether the work is still
waiting, what it was for, and which existing recovery actions apply. All gates passed, including
three consecutive full browser suites. The limitations are in section 19. The main ones: older
Retry and Continue buttons elsewhere are less strict than this page, and nothing was tried on a
real phone or tablet.

## 2. Git baseline and final state

|                 | Before R7.5         | After R7.5                |
| --------------- | ------------------- | ------------------------- |
| Branch, HEAD    | `master`, `0a8daed` | unchanged                 |
| Changed paths   | 183                 | 183 plus the R7.5 entries |
| Staged, stashes | 0, 0                | 0, 0                      |

Nothing was staged, committed, pushed, tagged, stashed, reset or cleaned. The added status entries
are R7.5 files only (section 14), this report and `docs/screenshots/r7-5/`. SHA-1 hashes of every
file under `src` and `scripts` were identical before and after the final test run.

## 3. Failure data model and relationships

No record type, field or store changed. A failure is read from `run.status`, `run.error`
(`code`, `message`), `run.steps`, `run.deliverable` and the execution records.

```
run ─ employeeId ──────────────> employee                    direct
run ─ link.planId ─────────────> plan                        direct
run ─ link.assignmentId ───────> assignment in that plan     direct
assignment ─ taskId ───────────> task                        derived
task.projectId, plan.projectId > project (must agree)        derived
run ─ link.meetingId ──────────> meeting ─> its project      direct, then derived
run ─ retryOf ─> the run whose action step has that execution ─> its link   derived
```

Source: `src/domain/rules/runContext.ts`. Only stored IDs are followed, never names, titles,
roles, times or what the employee is doing now.

## 4. Direct, derived, unavailable, inconsistent

| Quality      | Meaning                                     | What the page says                                      |
| ------------ | ------------------------------------------- | ------------------------------------------------------- |
| direct       | The run names the record                    | "Named by the run."                                     |
| derived      | Reached through a linked record             | For example "The project of its task."                  |
| unavailable  | `not_linked`: the records say there is none | "No task is linked to this run."                        |
|              | `missing`: named, but the record is gone    | "This record no longer exists." and the ID              |
|              | `unknown`: the record naming it is gone     | "Unknown: the record that would say is no longer kept." |
| inconsistent | Records disagree                            | All candidates listed; none chosen                      |

Evidence: context test ("a one-off run has no project, plan or task, although its words name a
project…", "a deleted plan leaves the rest unknown, not \"none\"", "a task and a plan in different
projects are inconsistent…", "an assignment ID used twice is inconsistent"); FI test ("missing
records are said to be missing…", "a missing employee or project, and records that disagree…");
browser ("full context, and how each link is known", "a plan that no longer exists…").

## 5. Classification audit

Source: `src/domain/rules/runInsight.ts`. The categories and advice are the existing ones. Five
corrections, no new classification:

| Before                                                                    | Now                                           |
| ------------------------------------------------------------------------- | --------------------------------------------- |
| A failed run with no error and no failed step: "Stopped before finishing" | "Unknown cause": nothing is recorded          |
| A stored code such as `constructor` could break the classifier            | Only the table's own keys are read            |
| Any recorded error was called "Model call"                                | Only provider codes; otherwise "After “step”" |
| Blank recorded text showed as blank                                       | "No description was recorded."                |
| Label "Unknown failure"                                                   | Label "Unknown cause"                         |

Every result now carries its `basis`, shown as "How this is known": the recorded code, the wording
of a provider message, the last unsuccessful step, an unrecognised code, an early normal end, or
nothing recorded. Tests: `runInsight.test.ts` (cases added, none removed or loosened).

## 6. Known and unknown causes

A known cause shows the category, the recorded words and the record it was read from. An unknown
cause is called unknown, shows what is recorded, and says that no cause is suggested. Nothing is
generated by a model: the page asks the model nothing.

Evidence: FI test ("a failure without any error says so"); browser ("a known cause…", "an unknown
cause is called that, with what is recorded and no guess", "a malformed cause with no words does
not break the page", "looking at it changed no record and asked the model nothing").

## 7. What the page shows, in order

1. Run header (existing), with "Continues" and "Continued by".
2. **Why it stopped:** status, category, time; **Resolved since** (with the record that settled it)
   or **Not resolved**; what happened; how this is known; operation; its own steps; what still waits
   for you; what is confirmed already done.
3. **What you can do:** Continue, Retry per failed action, or the reason neither is offered.
4. **What it was for:** employee, project, plan and assignment (owner now, dependencies), task,
   meeting, "Retries an action of".
5. The existing sections: activity, what the employee said, what the system executed, plan, steps,
   diagnostics.

Items 2 to 4 appear only for a run that did not finish. They are derived while rendering, so they
follow the records without a reload. Screenshots: `failure-full-1440-dark.png`.

## 8. Resolution rules

Source: `src/domain/rules/failureResolution.ts` (R7.1, unchanged). A failed or timed-out run stays
unresolved until a record shows one of these:

| Work       | Resolved when                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------------ |
| Any run    | A later run continues it (`continuesRunId`)                                                            |
| Plan       | It was cancelled or closed                                                                             |
| Assignment | It belongs to another employee now                                                                     |
| Task       | Done, cancelled, or assigned to another existing employee                                              |
| Meeting    | Completed or cancelled                                                                                 |
| Employee   | Never by itself. A new owner of the assignment or task counts; suspending or removing someone does not |
| Project    | Never by itself. Only the plan and task records above count                                            |

Missing or contradicting records never resolve a failure. Resolving changes no stored record, and
the failure stays readable. Evidence: browser ("its task is done later: resolved on the open page,
the failure and its words stay, Continue is withdrawn", "a closed plan keeps its context and
resolves the failure").

For stopped or early-ended runs, the recovery rule asks the same questions, only to decide whether
anyone still waits for the work (`runRecovery.ts`).

## 9. Recovery eligibility

Two recovery actions already existed for an ended run. No others were added.

|                     | Continue the assignment                                                                  | Retry one failed action                                                            |
| ------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Required records    | The run                                                                                  | The run's action step and its execution record                                     |
| Run status          | Ended, origin "instruction", not fully completed                                         | Ended                                                                              |
| Execution status    | Not applicable                                                                           | `failed` only, same employee                                                       |
| Approval state      | Not offered after a rejected proposal; the new run asks for approval again               | A retry that needs approval waits for it; nothing old is reused                    |
| Access              | Employee able to run: access, provider, model                                            | Access active; the gateway checks permission again                                 |
| Assignment or plan  | Not offered once the work is settled (section 8)                                         | Same: nothing new once settled                                                     |
| Duplicate-work risk | Exact repeats of confirmed actions are refused; settled or continued work is not offered | A succeeded action is refused; the same request ID cannot run twice                |
| Confirmation        | The button, with "Is continuing safe?" and what to check above it                        | The button, named with the action; approval-gated actions still need your decision |
| Idempotency         | One continuation per run; pressing again returns it                                      | One retry run per execution (`retry:<execution>`)                                  |
| Refused when        | Employee busy, another tab, changes cannot be saved                                      | Employee busy, another tab, changes cannot be saved, permission denied             |

Not offered: **reassign** (the command refuses a started assignment, and one with a failed run has
started), **cancel** (it refuses ended runs), and closing or cancelling a plan (stays on the plan
page, which is linked).

Evidence: recovery test (all cases); FI test ("continues once, however often it is pressed…",
"reports a continuation that stops again as that…", "a retry still needs permission…", "a retry
that needs approval waits for it…", "a retry that fails again is reported as not done"); browser
("Continue pressed 5 times starts one real run…", "Retry pressed 5 times runs the action once…",
"without AI access Continue is not offered…", "a conversation offers no action, and says why").

## 10. Commands reused

| Command                                                         | Where validation happens                                                    |
| --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `agentRuntime.continueRun`                                      | `continuable()`, then the ordinary start: busy, persistence, cross-tab lock |
| `agentRuntime.retryAction` → `retryExecution` → `requestAction` | Failed only, own actions only, permission, validation, approval             |

The page decides only what to show. The runtime and gateway check everything again when a button is
pressed, and the gateway was not changed. The one change in the runtime is that `continuable()`
moved, unchanged, to `src/domain/rules/runs.ts`, so the page and the runtime use the same rule; the
runtime imports and re-exports it.

## 11. History and retention

Unchanged: the latest 300 runs and 1,000 executions are kept. A failed run is never rewritten by
looking at it, continuing it or retrying it. A pruned run shows "Run not found", names the limit and
rebuilds nothing. A pruned action record is reported as no longer kept. Evidence: browser ("the
original failure is unchanged and names the run that continues it", "a run no longer kept: says so,
and rebuilds nothing"); FI test ("a run that is no longer kept is not rebuilt").

## 12. Navigation and deep links

No new route. `/runs/<id>` opens from Needs you, the employee's Work tab and the plan page, and
after a reload. Links go to the employee, project and plan pages (Back returns to the same run), and
the task opens over the run (Escape closes it). Continue takes you to the new run only if you are
still on the failed one. Evidence: the first four browser checks, "… opens its own page, and Back
returns to the same run", "the task opens over the run…", and "leaving is respected".

## 13. Accessibility and responsive

- Named regions and headings; facts and relationships as description lists; status and category are
  words, not colour alone.
- Retry buttons are named with their action.
- Keyboard only: Tab reaches Continue and the links with a visible focus ring, Enter follows.
- At 1440, 768, 390 and 360 px, dark and light: nothing overflows, and touch targets are 44 px.

Evidence: browser ("keyboard only…", "1440, 768, 390 and 360 wide…"). Screen readers were not tried
by a person, and the sizes are emulated.

## 14. Changed files

| File                                                 | Why                                                                        |
| ---------------------------------------------------- | -------------------------------------------------------------------------- |
| `src/domain/rules/runContext.ts` (new)               | Which work a run belongs to, and how each link is known                    |
| `src/domain/rules/runRecovery.ts` (new)              | Which existing recovery actions may be shown                               |
| `src/domain/rules/runContext.test.ts` (new)          | Tests of the first                                                         |
| `src/domain/rules/runRecovery.test.ts` (new)         | Tests of the second                                                        |
| `src/features/runs/RunContext.tsx` (new)             | "What it was for"                                                          |
| `src/features/runs/failureInspection.test.tsx` (new) | Page tests with real stores, commands, gateway and runtime; scripted model |
| `scripts/browser/failure-inspection.mjs` (new)       | Browser checks                                                             |
| `scripts/browser/run.mjs`                            | Runs the new script (now 20)                                               |
| `src/domain/rules/runInsight.ts`                     | `basis`, and the corrections in section 5                                  |
| `src/domain/rules/runInsight.test.ts`                | Cases added                                                                |
| `src/domain/rules/runs.ts`, `src/runtime/runtime.ts` | `continuable()` moved, no behaviour change                                 |
| `src/features/runs/RunFailure.tsx`                   | Rewritten for sections 7 and 9                                             |
| `src/features/runs/RunDetailPage.tsx`                | Puts the sections together; finds a retry run's action; clearer not-found  |

Three product faults found while testing were fixed before the final run: navigation after Continue
was cancelled by the button disappearing; Continue stayed hidden after a reload because model
connections loaded after the page (covered by "is offered once the model connections have loaded",
which fails without the fix); and leaving the page could later pull you to the new run.

## 15. Test results

Final run, on the final source:

| Check                                   | Result                                                                           |
| --------------------------------------- | -------------------------------------------------------------------------------- |
| Typecheck, lint, format (`src scripts`) | Pass                                                                             |
| Production build                        | Pass                                                                             |
| Unit and integration                    | 117 files passed, 3 skipped; **1,558 passed, 6 skipped, 0 failed** (R7.4: 1,501) |
| New browser script                      | 25 of 25                                                                         |

The 6 skipped tests are the same count as in R7.4. No test was deleted, skipped or weakened, and no
timeout or test setting changed.

## 16. Three consecutive full browser suites

| Run | Time           | Scripts  | Checks passed | Failed | Skipped | Errors | Retries | Timeouts |
| --- | -------------- | -------- | ------------- | ------ | ------- | ------ | ------- | -------- |
| 1   | 20:46 to 21:12 | 20 of 20 | 539           | 0      | 0       | 0      | 0       | 0        |
| 2   | 21:12 to 21:38 | 20 of 20 | 539           | 0      | 0       | 0      | 0       | 0        |
| 3   | 21:38 to 22:04 | 20 of 20 | 539           | 0      | 0       | 0      | 0       | 0        |

539 is R7.4's 514 plus the 25 new ones. The `pages` script reports no individual checks; it passes
by its exit code. The runner makes no automatic retries, and each script has a 10-minute limit (the
longest took 296 s).

## 17. Performance

Opening a run page on the development server, median of three runs each:

| Case                       | R7.4                | R7.5                |
| -------------------------- | ------------------- | ------------------- |
| 1 run saved                | 17.9, 18.2, 18.3 ms | 20.4, 23.8, 22.0 ms |
| 300 runs on one assignment | 25.5, 25.3, 27.0 ms | 35.9, 37.8, 40.7 ms |
| Page elements              | 1,255               | 1,292               |

The page is slower, by about 4 ms normally and about 12 ms with full history. Deriving the data
alone takes 0.005 ms for one run and 0.172 ms (p95 0.322) with 300 runs of 200 steps, 1,000
executions and 200 plans; most of the difference is therefore rendering, which was not profiled
separately. No new polling, storage or index.

| Production bundle | R7.4        | R7.5        |
| ----------------- | ----------- | ----------- |
| Main JavaScript   | 1,010.0 kB  | 1,024.78 kB |
| Office (lazy)     | 1,239.13 kB | 1,239.13 kB |
| CSS               | 62.72 kB    | 62.84 kB    |

## 18. Screenshots

19 images in `docs/screenshots/r7-5/`, from the third suite:

| Files                                 | Shows                                           |
| ------------------------------------- | ----------------------------------------------- |
| `failure-full-1440-dark.png`          | An unresolved failure with full context         |
| `failure-resolved-1440-dark.png`      | The same kind of failure after its task is done |
| `failure-retried-1440-dark.png`       | A failed action after its retry                 |
| `failure-unknown-<width>-<theme>.png` | Unknown cause, four widths, both themes         |
| `failure-settled-<width>-<theme>.png` | Continued or settled, four widths, both themes  |

## 19. Limitations and risks

In R7.5:

- **Older buttons are less strict.** Retry in the run lists (`RunCard`) and Continue on the plan
  page are unchanged, so they can offer work that this page would not.
- The employee card and profile can still miss model connections that load after a reload. This
  existed before and was not changed.
- "Provider not set up" from a general `provider_error` is judged from the message's wording and
  could be wrong; the page says it is judged from wording.
- Whether saving works, and whether the provider's key or service is up, is known only when
  Continue is pressed.
- History is limited, so old failures eventually disappear.
- A retry run whose action fails again still ends as completed, so its own page has no "Why it
  stopped"; the outcome shows on the original run.
- "What it was for" appears only on runs that did not finish.
- A missing employee cannot occur in stored data (loading refuses it), so it is proven by tests of
  the component and rule only.
- The page opens a little slower (section 17).
- Emulated screens and touch only; no real device.

Still outstanding from R7.4:

- Panning with indicators costs more CPU: about 6.5% to 11% on desktop and 27% to 43% on a
  throttled phone (planned for R7.7).
- Expired approvals on pages other than the office wait for the once-a-minute cleanup.
- People without desks get no off-screen button.
- Phones and tablets have only been emulated.

Separately, open issue #24 (leaderless workforce) stays its own reliability investigation.

## 20. Scope

No new recovery action, command, retry policy, automatic retry, approval or review step, failure
category, model-suggested cause, schema, stored state, retention change, dependency, backend or
runtime capability. R7.6 and R7.7 were not started. Existing approval and permission rules are
unchanged.

## 21. Unrelated changes

The earlier uncommitted work is as it was. Compared by hash with the state before R7.5, the only
files under `src` and `scripts` that differ are those in section 14, and `server/` is identical.
Browser tests used a scripted model and caused no outside side effects.

---

_Added 2026-12-15: R7.7 dealt with the less strict Retry and Continue buttons and the missing model connections after a reload (section 19). See `PHASE_R7_7_REPORT.md`. The report above is as delivered._
