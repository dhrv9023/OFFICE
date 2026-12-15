# Issue #24: run stuck after an approval decision

**Verdict: ROOT CAUSE CONFIRMED.** Investigation only; nothing was fixed and no application file was changed.

## 1. Executive summary

When a browser tab leaves the app by a full page load, Chrome may keep the old page frozen so that Back is
instant. If that page was holding an employee's run lock at that moment, the lock stays with the frozen
page. Our code releases _waiting_ requests when a page is put away, but not a lock it already _holds_.

Chrome is meant to rescue this, and usually does. But if another tab was already waiting for the lock, the
next request for it makes Chrome 158 discard the frozen page **without passing the lock on**. From then on
nobody holds the lock and nobody is given it. The decision is saved, but no tab can act on it, so the run
stays "waiting for approval".

- **Refusal is not the cause.** Approving, rejecting and an approval refused for lost permission all get
  stuck. The lock is lost _before_ the decision.
- **It is not a lock leak in the runtime.** In the stuck state there is no holder. The queue is stalled.
- **It is not "leaderless".** The workforce leader was healthy in a tab the test's diagnostics do not print.
- **R7.6 did not cause it**, and nothing in R7.6 needs to change for it.

Strongest evidence:

| Test                                                                               | Stuck                                 |
| ---------------------------------------------------------------------------------- | ------------------------------------- |
| Plain web pages, no Project HQ code, exact sequence                                | 32 of 32                              |
| Same, but nobody else was waiting                                                  | 0 of 40                               |
| Real app, tab leaves while working under the lock, current code                    | 25 of 28                              |
| Same, with the lock released when the page is put away (trial in an isolated copy) | 0 of 28                               |
| Stuck real-app runs freed by moving the queue (one request queued, then withdrawn) | all 25, and 6 of 6 in the full script |

## 2. Reproduction

**Full script.** Run `node scripts/browser/run.mjs phase-2-6` on unchanged code. It depends on
milliseconds, so the rate varies by day and by how it is started (section 3).

**Reliable, without the app.** Chrome 158, three tabs of one origin, one lock name:

1. Tab A requests the lock while another page holds it, and is then granted it.
2. Tab W requests the same lock _before_ A is granted it, so W is already waiting.
3. While A holds the lock, navigate A to another URL. A's page is frozen with the lock.
4. Any tab requests the lock (`ifAvailable` or queued).
5. W is never granted the lock. `navigator.locks.query()` lists no holder.

**Reliable, in the app.** In an isolated copy, tab B's disk check under the lock was slowed by 400 ms
(`agentCoordination.sync`), and B navigated while in it. Three tabs open: one that ran the assignment, one
idle, and B.

## 3. Frequency and environment

Windows 11, Chrome 158.0.8127.108, headless, development server, 2026-12-14 and 15.

| `phase-2-6`, unchanged script                    | Failed  |
| ------------------------------------------------ | ------- |
| R7.5 code (12-14, started as a hidden process)   | 7 of 10 |
| R7.6 code (12-14, started as a hidden process)   | 6 of 10 |
| R7.6 code (12-15, started from the normal shell) | 0 of 6  |
| R7.6 code (12-15, hidden process)                | 2 of 6  |

Later on 12-15, a version of the script with the same steps and only a recovery probe added failed 5 of 6
when hidden. How the test is started matters because it shifts the timing by milliseconds. Why hidden
processes run differently was not established.

**Two ways of looking at it hide it.** Reading the lock list (`locks.query()`) soon after the page freezes
makes Chrome free the lock. A first recorder did this and every run passed. The script's own diagnostics
read the list only after the timeout, which is too late to help.

## 4. Expected and observed

In step 7 of `phase-2-6`, Alex's run waits for approval. Alex then loses the permission, and the founder
approves in tab B.

|               | Expected                                     | Observed when stuck                                |
| ------------- | -------------------------------------------- | -------------------------------------------------- |
| Approval      | Saved as `stale`; nothing is created         | The same: correct                                  |
| Run           | Resumes, the model is told, ends `completed` | Stays `waiting_for_approval`                       |
| Employee lock | Held briefly by one tab, then released       | No holder; three requests waiting                  |
| Alex          | Free for new work                            | "Already working on a run", so new work is refused |

Failing line: `until(A, "w.runs.at(-1).status === 'completed'")`, `scripts/browser/phase-2-6.mjs:508`. The
test is right: it waits for a state that never comes.

## 5. Lifecycle

```
Tab A (runs it)            employee lock              Tab W (idle)             Tab B (founder)
start() ── request ──────> A holds
  record run "preparing" ───────────────────────────> watch(): queue ────┐    watch(): queue ───┐
  model proposes a change                                                │                      │
  approval created (pending)                                             │                      │
  run "waiting_for_approval", saved                                      │                      │
  callback ends ─────────> released ──> next in line is granted <────────┴──────────────────────┘
                                        reconcile(): read disk; still pending; nothing to do; release

                           ✱ B is granted here, and B's tab navigates before it finishes
                             pagehide: B withdraws its WAITING requests, keeps the HELD lock
                             page frozen ── lock held by a frozen page; W already waiting

Founder decides (new page in B)
  approval + execution saved (no lock needed)
  observe() ── request ifAvailable ──> Chrome discards the frozen page, does not serve the queue
            ── "not available" ──> queue ──> W, B, A wait; nobody holds             ◀ STUCK
  (normally) granted ─> reconcile() ─> resume() ─> model ─> finish() ─> saved ─> released
```

## 6. Functions and files

| Stage               | Where                                                                    | Owner and lock                                                | Errors and cleanup                                        |
| ------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------- | --------------------------------------------------------- |
| Start               | `runtime.ts:1803` `start` → `:1312` `prepare` → `:983` `loop`            | Starting tab, holds the employee lock throughout              | `finish`/`recordFailure`; the lock ends with the callback |
| Approval created    | `commands/execution.ts:177` `requestAction`                              | Workspace record; same tab and lock                           | Refusals are recorded, no approval made                   |
| Waiting             | `loop` patches `waiting_for_approval`, `release(live)` (`:358`)          | **No lock while waiting**, by design                          | `coordination.persisted()` runs before release            |
| Decision            | `commands/execution.ts:453` `approveRequest`, `:559` `close` (rejection) | Deciding tab; **no lock**; validated command                  | Second decision refused (no longer pending)               |
| Saved and announced | Workspace autosave; `tabChannel`                                         | Revision-checked save                                         | Other tabs reload the saved copy                          |
| Wake-up             | `runtime.ts:1612` `observe`; also `recheck` every 60 s                   | Every tab: `tryExclusive` now, else `watch` (`:1598`) queues  | `attempting` and `watchers` allow one each per employee   |
| Resume              | `:1536` `reconcile` → `:1681` `resume`                                   | Whichever tab gets the lock; re-reads the run from disk first | `finally` clears `active`, waits for the save             |
| End                 | `:450` `finish`                                                          | Lock holder; terminal once only                               | Already-ended runs are left alone                         |
| Lock itself         | `app/pausableLocks.ts:79` `tryExclusive`, `:106` `whenFree`              | Browser Web Lock, name `project-hq:agent:<employee>`          | Released only when the callback's promise settles         |
| Page put away       | `app/pausableLocks.ts:61` `onHide`                                       | Withdraws waiting requests only                               | **Missing: ends nothing that is already held**            |
| Employee state      | Derived from the run                                                     | No lock                                                       | Correctly shows "waiting": the run really is              |

## 7. Lock ownership and release

- A Web Lock belongs to a page, not a run. It is freed when the callback settles or the page is destroyed.
  No lock was ever released by a different owner in any trace.
- The runtime's own paths are sound: every early return, exception and cancellation settles the callback.
- **The gap:** a frozen page's callback can do neither. `pausableLocks.ts:15` says a held lock "cannot be
  released from here". That is not so: the callback's promise can be settled during `pagehide`, as the
  leader lock already does (`workforceLeadership.ts`, `onHide`). It worked 201 of 201 times (section 9).

What Chrome 158 does with a lock held by a frozen page (plain pages):

| Situation                                               | Result                                                                       |
| ------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Nothing else happens                                    | Stays held; freed after 599 s when the frozen page expired (one observation) |
| Someone requests it; nobody was waiting before          | Page discarded, lock granted                                                 |
| Someone reads the lock list                             | Page discarded, lock granted                                                 |
| **Someone requests it while another tab already waits** | **Page discarded, lock free, waiting tabs never served**                     |

Once stalled: withdrawing any waiting request served the queue within a few milliseconds, 10 of 10. Closing the
holder's tab, going back to it, or asking again did not (0 of 5 each). It did not clear by itself in 30 s here,
or in 75 s in R1.1. How long it can last was not measured.

This looks like a Chrome defect. Only this version was tested; other browsers were not.

## 8. Timeline of a failing run

Full script, recorded without reading the lock list. Run `f-wrap-1`, times in seconds from step 7.

| Time   | Tab  | Event                                                          |
| ------ | ---- | -------------------------------------------------------------- |
| 0.003  | A    | Granted the lock; runs the assignment                          |
| 0.014  | W, B | Both queue for it                                              |
| 0.032  | A    | Finished: run waits for approval; lock released                |
| 0.035  | W    | Granted; queues again at once for later                        |
| 0.037  | B    | The test starts navigating B to `/approvals`                   |
| 0.044  | W    | Finished                                                       |
| 0.050  | B    | **Old page granted the lock**                                  |
| 0.051  | B    | Page put away. Waiting requests withdrawn, held lock kept      |
| 2.858  | B    | Founder presses Approve; saved as `stale`                      |
| 2.860  | B    | Asks for the lock: "not available" at 2.887; queues            |
| 2.891  | A    | Asks: "not available" at 2.901; queues. Nobody is ever granted |
| 30.766 | B    | Tab closed by the probe, which withdraws its waiting request   |
| 30.766 | W    | **Granted in the same millisecond**; the run resumes           |

Records in a second capture (rejection): run `run_489cec4e`, decision `rejected`, status still
`waiting_for_approval`, no holder, three waiting. Employee `emp_alex_morgan`; the proposed task is never
created, so there is no task ID. No failed save was reported in any stuck capture. Browser console output and
execution and approval IDs were not kept for these two captures.

## 9. Hypotheses

| Hypothesis                                            | For                                                   | Against                                                             | Reproduced | Conclusion (confidence)                                |
| ----------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------- | ---------- | ------------------------------------------------------ |
| A. Refusal does not release the lock                  | Symptom follows a refusal                             | Decisions take no lock; approve, reject and stale each stuck 2 of 6 | No         | Rejected (high)                                        |
| B. An asynchronous operation keeps or retakes it      | `reconcile` is cut off mid-work                       | Nothing retakes it; the page is frozen                              | Partly     | True only in that the interrupted work holds it (high) |
| C. Refusal races with completion                      | Timing-dependent                                      | The lock is lost about 3 s before the decision                      | No         | Rejected (high)                                        |
| **D. A stale lock survives an interrupted execution** | All traces; plain pages 32 of 32; release fix 0 of 28 | The holder later disappears: what survives is a stalled queue       | **Yes**    | **Confirmed, with that correction (high)**             |
| E. Runtime ended, only the UI is stale                | None                                                  | Stored status is still waiting; the model was not asked             | No         | Rejected (high)                                        |
| F. The test is too early                              | It navigates quickly                                  | Waited 12 s more: still stuck. The test only exposes the fault      | No         | Rejected (high)                                        |
| G. State left by an earlier test                      | Full suites failed                                    | Each script has a new Chrome profile; fails alone                   | No         | Rejected (high)                                        |
| H. Decision event duplicated, lost or out of order    | None                                                  | Every tab saw the decision and asked for the lock                   | No         | Rejected (high)                                        |

Ideas of mine that the evidence ruled out: that a frozen page alone is enough (Chrome usually rescues it); that a
request withdrawn just as it is granted is lost (0 of 1,369); and that the gap between grant and freeze matters
(stuck at every gap from 10 to 530 ms).

## 10. Root cause and boundary

**Root cause:** `pausableLocks` lets a page be frozen while holding an employee's lock. In Chrome 158, with another
tab already waiting, the next request then stalls that lock's queue.

All of these are needed: at least three app tabs, one of which leaves by a full page load (not a link inside the
app) while briefly working under the lock.

| Question                        | Answer                                                                                                                                                               |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Only after refusal?             | No. Approve, reject and lost permission, equally                                                                                                                     |
| Cancelled or expired approvals? | Not run. Same wake-up path, so expected to be affected                                                                                                               |
| Stop button while stuck?        | It reports "forwarded". Its request times out and is withdrawn after 2 s, which frees the queue as a side effect (3 of 3), so the run may resume instead of stopping |
| While the AI is working?        | Not reproduced. The lock is held for the whole run then, so a page left at that time is also exposed (open issue #19)                                                |
| After a reload?                 | Reloads seen in the traces destroyed the old page, which frees the lock                                                                                              |
| Two tabs?                       | 0 of 12. In the same session three tabs gave 4 of 12                                                                                                                 |
| Particular employee or task?    | No. Any employee whose lock is held at that moment                                                                                                                   |
| Consecutive test runs?          | No                                                                                                                                                                   |

**For real use:** uncommon, but it blocks that employee until a tab that is waiting is closed or navigated, or Stop
is pressed. No data was lost or duplicated in any stuck run seen.

## 11. Proposed fix (not implemented)

**End the hold when the page is put away.** In `src/app/pausableLocks.ts`, on `pagehide`, settle the callback of every
lock this page holds, as the leader lock already does.

| Aspect                      | Proposal                                                                                                                     |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Files                       | `pausableLocks.ts` and its test; possibly `agentCoordination.ts` for the page-return rule                                    |
| Transition corrected        | "Page put away while holding" → lock released, instead of kept                                                               |
| Guarantee                   | No page is frozen holding an employee's lock                                                                                 |
| If the page comes back      | It must not carry on work it no longer owns: reload it if any hold was cut short                                             |
| Only on `pagehide`          | Not on `freeze`: a background tab may be frozen while its AI run is active, and that must not give its lock away             |
| Idempotency                 | Unchanged. The next holder re-reads the run from disk; a decided run resumes once, because its status changes under the lock |
| Concurrent decision or end  | Unchanged: decisions need no lock, and only one holder can finish a run                                                      |
| Exceptions and cancellation | The work already under way is told its hold ended; callers already handle "not acquired"                                     |
| Persistence                 | No schema or stored-state change                                                                                             |

A trial of this in the isolated copy: 0 stuck in 28, against 25 in 28.

**Alternative:** read `navigator.locks.query()` before every request. Also 0 in 28 and even smaller, but it relies on an
undocumented side effect in Chrome, and leaves waiting tabs stuck until someone asks. Not recommended alone.

No new lock manager, retry system or storage is needed.

## 12. Risks and affected workflows

- **A run in progress when its tab leaves.** Its lock would be freed at once, so another tab marks the run interrupted,
  as when a tab is closed. Today that can wait until the frozen page is discarded. This also bears on #19.
- **The few milliseconds between `pagehide` and the freeze.** Code already running could still write after giving up the
  lock. The revision-checked save refuses stale writes, but this needs its own test.
- **Reload on Back.** Loses unsaved form text on that page, only when a hold was cut short.
- **Not affected:** approval rules, permissions, the gateway, the leader lock, single-tab use.

## 13. Regression tests required

1. Unit, `pausableLocks`: a held lock is released on `pagehide`, for `tryExclusive` (immediate and timed) and `whenFree`.
2. Unit: `freeze` alone does not release a held lock.
3. Unit: after a cut hold, the page's return triggers the reload rule once; without one it does nothing.
4. Unit: work that continues after its hold was cut cannot finish or write a run.
5. Browser: three tabs; one leaves while working under the lock (made slow on purpose); then approve, reject and lost
   permission. Each run must end. This must fail on today's code.
6. Browser: a tab leaves during an AI run; another tab marks it interrupted, and nothing runs twice.
7. Existing: `phase-2-6`, `phase-2-7`, `workforce-leader`, then the full suite three times.
8. Diagnostics: the timeout report in `phase-2-6` should include every tab (it omits W), which is what suggested "no
   leader".

## 14. Issue #26 (`phase-2-4`)

**No shared mechanism was found; keep them separate.** That script opens one app tab, and this fault needs other tabs
waiting; two tabs gave 0 of 12. It also failed _before_ any approval existed. It did not recur in 20 runs on 12-14 and
kept no lock readings from its one failure, so its cause is still unknown.

## 15. Repository status

- Branch `master` at `0a8daed`. Nothing staged, committed, stashed, reset or cleaned.
- Every file under `src`, `scripts` and `server`, and the package and Vite configuration, is identical by hash to the
  start. The only change in the repository is this report.
- All instrumentation and both trial fixes were in a temporary copy outside the repository.
- Earlier documents that this corrects, left unedited: the "leaderless" wording in `OPEN_ISSUES.md` #24, and R1.1's
  statement that a held lock cannot be released when a page is frozen.

## 16. Implementation and verification (added 2026-12-15)

Sections 1 to 15 are the investigation as it was delivered; nothing above was changed. The fix proposed in section 11 was
then approved and built. Details: `ISSUE_24_FIX_REPORT.md`.

- **Built as proposed:** locks are released on `pagehide`, not on `freeze`, and a restored page that lost one reloads once.
  Two guards were added so that such a page can neither act on nor record a run.
- **Section 10, now tested:** withdrawn and expired approvals were affected (4 of 4 each stuck on the old code) and are
  fixed. A run under way when its tab leaves was also left stuck by the old code in one run; it is now closed as interrupted.
- **Forced timing:** 0 stuck in 100 app rounds, 0 of 40 in the loop from section 2, 0 of 20 in plain pages.
- **`phase-2-6`,** started the way that failed 13 of 20: 0 of 13.
- **Three consecutive full suites:** 22 of 22 scripts, 577 checks each, no failures.
- **Section 13:** items 1 to 7 are done. Item 8 (the script's diagnostics) is not.
- **Issue #26** stays separate and open.
