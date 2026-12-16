# Issue #24 fix: a departing tab gives up its run lock

**Verdict: PASS WITH LIMITATIONS.** The fault is fixed, and every required check passes, including three consecutive full
browser suites. The limitations (section 10) are about what was not tested: other browsers, other Chrome versions and
real phones.

## 1. Root cause

Unchanged from `ISSUE_24_INVESTIGATION.md`. A tab that leaves the app by a full page load may be frozen by Chrome so that
Back is instant. If it held an employee's run lock, the lock stayed with the frozen page. When another tab was already
waiting, the next request made Chrome discard that page without serving the queue, so no tab could act on the founder's
decision. The decision itself, approval or refusal, was never the cause.

## 2. The fix

| Part                 | File                           | Change                                                                                                                                         |
| -------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Release on departure | `src/app/pausableLocks.ts`     | On `pagehide`, the callback of every lock **this page** holds is ended at once. Ending it is what releases a Web Lock; no later task is needed |
| Late grants          | same                           | A lock granted while the page is already leaving is handed back unused; a request withdrawn at the moment it is granted never runs             |
| No stale work        | `src/app/agentCoordination.ts` | After losing a lock, the page's checks of saved state report "do not act"                                                                      |
| No stale records     | `src/app/agentRuntime.ts`      | After losing a lock, the page can record nothing more about any run                                                                            |
| Coming back          | `src/app/agentCoordination.ts` | If such a page is restored by Back, it stays suspended and reloads once. The reloaded page is new and has lost nothing, so it cannot loop      |

No new lock manager, queue, storage, schema, status or recovery action. Lock names, order and the rule "one holder, who
re-reads the run from disk first" are the same.

## 3. Browser lifecycle

| What happens                         | Event         | Lock                                            |
| ------------------------------------ | ------------- | ----------------------------------------------- |
| Full page load, or closing the tab   | `pagehide`    | Released at once                                |
| Reload                               | `pagehide`    | Released at once; the page is gone              |
| Switching to another tab             | none of these | Kept; the run goes on                           |
| Background tab paused by the browser | `freeze` only | Kept. Waiting requests are withdrawn, as before |
| Links inside the app                 | none          | Kept                                            |
| Back to a page that held nothing     | `pageshow`    | Carries on as before                            |
| Back to a page that lost a lock      | `resume`      | Reloads once                                    |

`pagehide` was chosen because it is the event in the reproduced failure and fires only when the page is left. `freeze` was
rejected because a paused background tab still owns its run. `beforeunload` was rejected because the user can cancel it.

**A run under way when its tab leaves** is closed by another tab as `interrupted`, exactly as for a closed tab. It is not
run again, and a late answer from the model changes nothing.

## 4. Files changed

| File                                                                               | Why                                                         |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `src/app/pausableLocks.ts`, `agentCoordination.ts`, `agentRuntime.ts`              | The fix                                                     |
| `src/app/pausableLocks.departure.test.ts` (new)                                    | 18 lock tests                                               |
| `src/app/pageDeparture.test.ts` (new)                                              | 9 tests: real runtime, commands and storage, several tabs   |
| `src/test/webLocks.ts` (new)                                                       | A test model of Chrome's locks, including the stalled queue |
| `src/test/tabs.ts`                                                                 | Optional: tabs that use those locks                         |
| `scripts/browser/page-departure.mjs` (new), `run.mjs`                              | Real-Chrome script; the suite now has 22 scripts            |
| This report, `ISSUE_24_INVESTIGATION.md`, `PHASE_R7_6_REPORT.md`, `OPEN_ISSUES.md` | Documentation                                               |

## 5. Tests added

- **Locks:** normal use, release and reuse; leaving while holding, while waiting, and while being granted; several waiting
  tabs served once, in order; only the leaver's locks released; repeated events; errors; withdrawn requests; 200 uses add
  no listener and leave nothing held or waiting.
- **Decisions after a tab left holding the lock:** approved, rejected, withdrawn, expired, run stopped, late, from two tabs
  at once, and saved by the tab that leaves.
- **Browser:** all of those with three tabs and two employees; a run under way when its tab leaves or reloads; switching
  tabs; pausing; links inside the app; Back; six quick page loads; and the control with nobody else waiting.

With the previous lock module, 17 of the 27 new unit tests fail. The rest cover behaviour that must not change.

## 6. Forced-timing results

Headless Chrome 158, Windows 11. "Stuck" means the run did not end.

| Test                                                                 | Before: stuck    | After: stuck |
| -------------------------------------------------------------------- | ---------------- | ------------ |
| Plain pages, the app's real lock module, another tab waiting         | 19 of 20         | **0 of 20**  |
| Plain pages, nobody waiting (control)                                | 0 of 20          | 0 of 20      |
| App: approved, rejected, withdrawn or expired (20 rounds each after) | 16 of 16         | **0 of 80**  |
| App: run stopped instead                                             | not reached      | **0 of 20**  |
| App: the investigation's own loop, approve and reject                | 25 of 28         | **0 of 40**  |
| App: two tabs only (control)                                         | 0 of 12          | 0 of 4       |
| `phase-2-6`, unchanged, started as a hidden process                  | 13 of 20 (12-14) | **0 of 13**  |

In each of the 100 forced app rounds there was one run, one execution, the expected tasks and the expected number of model
calls. The slowest run ended 0.6 s after the decision.

**One failure seen on the way, and its cause.** After the 100 rounds, "two employees at once" timed out once. Repeated with
the state recorded, it was open issue #18: the script wrote from two tabs within a few milliseconds, and the second tab
refused to overwrite the first. No run lock was held or waited for. The script now lets the second tab see the first
decision before it writes. #18 itself is unchanged.

Other corrections to the new script while it was written: tab B must leave to a _different_ address (loading the same one
is a reload and freezes nothing), and Chrome may discard the old page instead of restoring it, so a restore is required at
least once, not every time.

## 7. Full browser suites

Final code, three runs in a row, started the way that had made `phase-2-6` fail. The runner never retries.

| Run | Time           | Scripts      | Checks passed | Failed | Skipped | Errors | Timeouts |
| --- | -------------- | ------------ | ------------- | ------ | ------- | ------ | -------- |
| 1   | 15:27 to 15:55 | **22 of 22** | 577           | 0      | 0       | 0      | 0        |
| 2   | 15:55 to 16:23 | **22 of 22** | 577           | 0      | 0       | 0      | 0        |
| 3   | 16:23 to 16:52 | **22 of 22** | 577           | 0      | 0       | 0      | 0        |

The 22 are the 21 from R7.6, unchanged, plus `page-departure`. Source was identical by hash before and after.

## 8. Other checks

| Check                   | Result                                                                           |
| ----------------------- | -------------------------------------------------------------------------------- |
| Typecheck, lint, format | Pass                                                                             |
| Production build        | Pass; main JavaScript 1,027.33 kB (R7.6: 1,026.72)                               |
| Unit and integration    | 121 files passed, 3 skipped; **1,600 passed, 6 skipped, 0 failed** (R7.6: 1,573) |

No existing test, assertion or timeout was changed.

**Cost:** one use of a lock takes 0.111 to 0.116 ms (before: 0.108 to 0.112), or 0.110 to 0.117 ms with a time limit (before: 0.104 to
0.113). One extra listener per lifecycle source for the life of the page, none per use. No polling.

## 9. Issue #26

Not touched, and still open. `phase-2-4` passed 3 of 3 in the suites and 10 of 10 alone after the fix. That does not show it
is resolved: it had already passed 20 of 20 before the fix, and its one failure is unexplained.

## 10. Limitations

- Only Chrome 158 on Windows, headless, with the development server. Other browsers, versions and real phones were not
  tested. The release itself relies on standard Web Locks behaviour; the stalled queue looks like a Chrome fault.
- Code already running in the few milliseconds between `pagehide` and the freeze can finish a save that had begun. Saves
  based on outdated data are refused, as for a tab that closes.
- A reload on Back loses unsaved form text on that page. It happens only if the page was working under a lock when left.
- A run whose tab leaves is now marked interrupted at once. Before, that could wait until Chrome discarded the page.
- A _paused background_ tab still keeps its run until it wakes (the remaining part of open issue #19).
- If the app is open in one tab only, a run cut off by leaving is marked interrupted when the app is next opened.
- `phase-2-6`'s timeout report still leaves out tab W. That script was not changed.

## 11. Git

Branch `master` at `0a8daed`. Nothing staged, committed, pushed, stashed, reset or cleaned. Under `src`, `scripts` and
`server`, only the files in section 4 differ from the start of this work. R7.7 was not started.
