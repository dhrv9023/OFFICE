# R1.1 report: reliability closure

Date 2026-12-06. Base: `master` at `0a8daed` plus the uncommitted Phase 0 and R1 work. Nothing was
committed, tagged, branched or pushed. R2 was not started.

## 1. Summary

| #   | Problem                                                        | Root cause                                                                                                                                              | Result                                                                                                                       |
| --- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| A   | Each office visit kept a whole game alive                      | Phaser's static `Graphics.TargetCamera` kept every destroyed game's scene and Graphics objects; Phaser's `VisibilityHandler` never removed its listener | **Fixed.** 30 cycles + 15 early exits retain 0 contexts (46 before) and 0 listeners                                          |
| B1  | Workforce stopped after the leader tab navigated away          | The leader page was **frozen in the back/forward cache while holding the Web Lock**; `query()` no longer listed it and it was never released            | **Fixed.** Leadership given up on `pagehide`/`freeze`, pending request withdrawn too, requested again on `pageshow`/`resume` |
| B2  | Workforce stopped while the leader could not save              | After a revision conflict a hidden tab can never save again until the founder chooses; it kept the lock and could start nothing                         | **Fixed.** A tab leads only while it can save                                                                                |
| B3  | The leader's own writes caused those conflicts                 | It wrote 50 ms after adopting another tab's save, racing that tab's next save                                                                           | **Reduced.** Passes wait for 300 ms of quiet (at most 2 s) and catch up from disk first                                      |
| B4  | A run waiting for approval never resumed (phase-2-6)           | **Same frozen-page hold**, on the per-employee run lock: a cached page was granted a queued "when free" request                                         | **Fixed.** Run-lock requests are withdrawn while the page is cached or frozen and queued again on return                     |
| B5  | A start that failed was retried only after an unrelated change | `refused` assignments waited for any workspace change                                                                                                   | **Fixed.** Retried after 30 s                                                                                                |

Browser regression: **12 of 12** scripts pass in `npm run test:browser`, the first fully green suite since
R1 began. Repeated multi-tab runs on the final code: phase-2-7 6/6, phase-2-6 13/13, workforce-leader 5/5
(§4.4).

## 2. Files changed (relative to R1)

| File                                               | Change                                                                                                                                                                                                    |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/game/phaserGlobals.ts`                        | **New.** `releaseTextureCamera`, `captureBootListeners` (plain objects, no Phaser import)                                                                                                                 |
| `src/game/phaserGlobals.test.ts`                   | **New.** 9 unit tests                                                                                                                                                                                     |
| `src/game/createGame.ts`                           | Releases Phaser's globals on `destroy()` and on Phaser's `DESTROY`; captures boot listeners in `postBoot`; handle methods are no-ops after destroy; the debug handle is removed only if it is this game's |
| `src/app/workforceLeadership.ts`                   | **New.** Leader election: injected dependencies, observable status                                                                                                                                        |
| `src/app/workforceLeadership.test.ts`              | **New.** 12 unit tests                                                                                                                                                                                    |
| `src/app/pausableLocks.ts`                         | **New.** Web Lock requests withdrawn while the page is cached or frozen                                                                                                                                   |
| `src/app/pausableLocks.test.ts`                    | **New.** 8 unit tests                                                                                                                                                                                     |
| `src/app/agentCoordination.ts`                     | Per-employee run locks go through `pausableLocks`                                                                                                                                                         |
| `src/app/workforce.ts`                             | Uses the election; eligibility from the save status; passes after quiet and a disk sync; periodic pass 60 → 30 s; exports `workforceLeadership`                                                           |
| `src/runtime/workforceDriver.ts`                   | Refused starts retried after `REFUSED_RETRY_MS` (30 s); injectable clock                                                                                                                                  |
| `src/stores/appStatus.ts`                          | Read-only `subscribeAppStatus`                                                                                                                                                                            |
| `src/evaluation/coordination.test.ts`              | Tests 15 (retry after a transient failure) and 16 (hand-over to a new leader)                                                                                                                             |
| `scripts/browser/office-lifecycle.mjs`             | **New.** 30 cycles + 15 early exits, then a working remount                                                                                                                                               |
| `scripts/browser/workforce-leader.mjs`             | **New.** Seven multi-tab scenarios                                                                                                                                                                        |
| `scripts/browser/phase-2-7.mjs`, `phase-2-6.mjs`   | Diagnostics only: lock timelines, per-tab role, save status and lock state on failure. No assertion changed                                                                                               |
| `scripts/browser/perf.mjs`                         | Lifecycle count no longer includes the probe's own retention (§5)                                                                                                                                         |
| `scripts/browser/run.mjs`                          | Runs the two new scripts                                                                                                                                                                                  |
| `docs/OPEN_ISSUES.md`, `docs/PHASE_R1_1_REPORT.md` | Documentation                                                                                                                                                                                             |

Not touched: database, server, authorization, approval semantics, agent permissions, the runtime itself,
duplicate-run protections, conflict rules, UI.

## 3. Part A: Phaser graphics-context lifecycle

### Root cause

Phaser 3.90 keeps two kinds of state outside the game:

1. **`Graphics.TargetCamera`**, one camera shared by all games. `generateTexture` (used for most of the
   office's procedural textures) points it at the calling scene and appends the Graphics object to its
   render list, which is never cleared. It kept the last scene (→ game → renderer → context) and every
   Graphics object ever drawn (each → pipeline → context).
2. **`VisibilityHandler`**, in `Game.start()`: a `document` `visibilitychange` listener that is never
   removed, and assignments to `window.onblur`/`onfocus`.

### Lifecycle after the fix

| Moment                                            | What happens                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Boot (`Game.start`)                               | `postBoot` runs synchronously just before `VisibilityHandler`; `captureBootListeners` intercepts `document.addEventListener` until the next microtask and records exactly this game's listener and handlers                                                                                                      |
| `destroy()`                                       | Marks the handle destroyed (later calls ignored); removes the debug handle only if it is this game's; asks Phaser to destroy; releases the globals                                                                                                                                                               |
| Phaser's own teardown (`DESTROY`, next loop step) | Releases again (idempotent). Covers a destroy before boot finished: boot still runs `start()` and scene `create()`, and this second release catches them                                                                                                                                                         |
| Release: texture camera                           | Scene fields cleared **only if they point at this game**; destroyed objects and this game's objects leave the render list; other games' live objects stay. `scene`, `sceneManager`, `scaleManager`, `cameraManager` cleared together (`setScene` decrements the previous scene manager only when `scene` is set) |
| Release: boot listeners                           | The captured listener removed; window handlers cleared only if still this game's                                                                                                                                                                                                                                 |

### Tests and results

Unit (9): camera ownership; a newer game's references survive; release before and after the capture;
handlers replaced by a newer game survive; idempotent.

Browser, `office-lifecycle.mjs` (dev build, React StrictMode), 19 checks, after 3 forced garbage
collections:

|                                                     | Without the fix (control)                 | With the fix    |
| --------------------------------------------------- | ----------------------------------------- | --------------- |
| WebGL contexts: start → 30 cycles → +15 early exits | 1 → 31 → 46 (16 still live: Chrome's cap) | 0 → 0 → 0       |
| `visibilitychange` listeners                        | 2 → 32 → 47                               | 1 → 1 → 1       |
| `window` listeners                                  | 11 → 11 → 11                              | 9 → 9 → 9       |
| `body` listeners                                    | 0 (fixed in R1)                           | 0               |
| Window handlers left by a destroyed game            | yes                                       | no              |
| Texture camera: scene / render list                 | set / 31 → 961 → 1,426                    | none / 0        |
| All JS listeners                                    | 213 → 483 → 604                           | 202 → 202 → 202 |
| Checks failed                                       | 8 of 19                                   | 0 of 19         |

Then a new mount walks, stops at a wall, opens an employee with E and zooms; each of the 30 mounts
created its own game; no console errors. The control (R1's `createGame.ts`) fails exactly the leak checks.

Production build (`perf:office`, 10 client-side visits): contexts +0, `window`/`document`/`body`
listeners +0, all JS listeners +0, DOM nodes +55 (R1: +2,485). Canvases +55, and still +55 after 30
visits: all are free entries in Phaser's canvas reuse pool (`CanvasPool.free()` = 55), bounded.

Initialization failure: if loading the game module fails, no game exists and nothing is retained
(unchanged). Teardown during boot is the 15 early exits.

## 4. Part B: workforce reliability

### 4.1 Method

phase-2-7 and phase-2-6 were instrumented: each tab records its Web Lock requests, grants and releases;
on any failure the scripts print every tab's role, lock state (held and pending), save status, URL,
objectives and last run. A direct back/forward-cache experiment confirmed the mechanism.

### 4.2 Root causes

| Symptom                                  | Evidence                                                                                                                                             | Cause                                                                                                                                                                                                                                                                             |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Report ready" never raised (phase-2-7)  | Leader lock: `held` empty, **both** tabs' requests pending forever                                                                                   | B1. A reload via `a.go()` navigates to a new URL; Chrome kept the old page in the back/forward cache, still holding the lock. Reproduced: the leader navigates away, `held` 0, `pending` 2 then 3; going back did not recover; with the cache disabled leadership passed normally |
| A new objective never starts (phase-2-7) | Leader held; the leader's save `error: conflict`; tab hidden                                                                                         | B2. `syncFromDisk` refuses while a tab has unsaved changes, so a conflicted tab stays stale until a person chooses; `canPersist()` false, so every start is refused; the lock was never given up                                                                                  |
| Conflicts in the leader                  | They coincided with the other tab's create-then-launch bursts                                                                                        | B3. The leader wrote 50 ms after adopting one save while the next was landing                                                                                                                                                                                                     |
| Approved run never resumes (phase-2-6)   | Run `waiting_for_approval`, approval decided; employee lock `held` empty, 3 requests pending; still stuck after 75 s (past the runtime's 60 s sweep) | B4. A cached page had a queued "when free" request on that employee's run lock; it was granted while frozen                                                                                                                                                                       |

Ruled out: tab visibility (a hidden leader kept working), React StrictMode double starts (`ready` is
false at first mount, so each tab requests once), duplicate runs (never observed).

### 4.3 The required properties

| Property                                                       | How                                                                                                                                               |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| A clearly defined leader                                       | One Web Lock holder; `workforceLeadership.status()`: `leader`, `waiting`, `standby` (with reason), `paused` or `stopped`, and the number of terms |
| Leadership loss or tab closure never stops processing for good | The lock is released on close (browser), on `pagehide`/`freeze`, and when the tab cannot save; a waiting tab takes over                           |
| A new leader resumes safely                                    | The driver derives its work from records on every pass; nothing lives only in the old leader's memory                                             |
| No double execution on hand-over                               | Unchanged protection: the runtime refuses a second run for the same assignment across tabs. Checked in every scenario                             |
| Notifications idempotent; conflict rules respected             | Unchanged: keyed notifications; conflicts are never resolved automatically. Only **when** the leader writes and **whether** it leads changed      |
| A transient failure does not strand an assignment              | Refused starts retried after 30 s; a leader that cannot save steps down; frozen pages cannot hold run locks they had only queued for              |
| Observable and testable                                        | Status API; unit tests with fake lock managers; the browser scenarios; failure diagnostics in the scripts                                         |

### 4.4 Tests and results

Unit: `workforceLeadership.test.ts` (12): one leader; hand-over on close; `pagehide`/`pageshow`;
**a pending request withdrawn on `freeze`, never granted to a frozen page**; stepping down while unable
to save and rejoining; a lone tab that cannot save; stop while waiting; StrictMode start/stop/start; a
second start ignored; services that throw (no retry loop); no Web Locks; status events.
`pausableLocks.test.ts` (8): queued callbacks run when free; withdrawn on hide and never granted
meanwhile, another tab can take the lock; re-queued on return; withdrawn watchers stay withdrawn; no
requests while suspended; timed attempts report "not acquired" on hide and on timeout.
`coordination.test.ts` 15 and 16 (above).

Browser, `workforce-leader.mjs` (real tabs, real provider service, scripted model). Each scenario
launches a/b in parallel and c after both, and checks one leader, at most one run per assignment (from
IndexedDB) and no assignment left ready without a run:

| Scenario | Covers                                                                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1       | Two tabs open: one leader, one waiting                                                                                                                                          |
| S2       | Multiple ready assignments and a dependency, launched in the non-leader tab                                                                                                     |
| S3       | Leader backgrounded: keeps leading and completes the work                                                                                                                       |
| S4       | Leader reloads                                                                                                                                                                  |
| S5       | Leader navigates away (back/forward cache) and returns; hand-over measured at 5 ms                                                                                              |
| S6       | Leader cannot save after a real one-sided revision conflict: steps down, the other tab completes the objective; after "use the other tab's version" the tab rejoins as a waiter |
| S7       | Leader closes while an objective is being launched                                                                                                                              |

The notification-write-conflict case is S6. Recovery after a transient failure: S6 (storage) and unit
test 15 (a start refused, then retried).

Repeated runs (each a fresh profile):

| Test                   | Code                            | Runs        | Failures                                                |
| ---------------------- | ------------------------------- | ----------- | ------------------------------------------------------- |
| phase-2-7              | before R1                       | 3 completed | 2                                                       |
| phase-2-7              | R1                              | 5           | 3                                                       |
| phase-2-7              | R1 workforce code, instrumented | 11          | 5                                                       |
| phase-2-7              | election fix only               | 4           | 2 (tab B stale during its own conflict; work continued) |
| phase-2-7              | + quiet passes                  | 10          | 0                                                       |
| phase-2-7              | **final**                       | **6**       | **0**                                                   |
| phase-2-6              | before the run-lock fix         | 27          | 11 (all B4)                                             |
| phase-2-6              | **final**                       | **13**      | **0**                                                   |
| workforce-leader       | election fix and later          | 10          | 0                                                       |
| workforce-leader       | **final**                       | **5**       | **0**                                                   |
| office-lifecycle       | **final**                       | **2**       | **0**                                                   |
| `npm run test:browser` | **final**                       | **1**       | **0 of 12 scripts**                                     |

S7 never caught the closing leader mid-run in 17 runs, so "a run cut off by its tab closing" (recorded
as interrupted, Phase 2.6) was not exercised here.

## 5. Performance against R1

Production build, `perf:office`, medians of 3, same machine as R1 (AMD Ryzen 5 8645HS, Radeon 760M,
Chrome 158 headless, display ~144 Hz).

| Metric                                          | R1                       | R1.1                     | Budget         |
| ----------------------------------------------- | ------------------------ | ------------------------ | -------------- |
| Live textures, desktop / phone (estimate)       | 25.2 / 12.0 MB           | 25.2 / 12.0 MB           | ≤ 40 / ≤ 20 MB |
| Transfer to office                              | 642 KB                   | 644 KB                   | ≤ 700 KB       |
| Office usable, desktop                          | 670 ms                   | 640 ms (runs 632–832)    | ≤ 1.5 s        |
| Office usable, 4× CPU + slow network            | 5.37 s                   | 5.25 s                   | ≤ 6 s          |
| Longest load task, desktop / throttled          | 259 / 702 ms             | 171 / 623 ms             | ≤ 200 / 500 ms |
| Idle busy, desktop                              | 6.3%                     | 5.6%                     | ≤ 8%           |
| Walking busy, desktop                           | 7.1%                     | 6.9%                     |                |
| Idle busy, phone viewport 4× CPU                | 23.8% (21.9–25.0)        | 19.6% (18.5–20.2)        | ≤ 25%          |
| Walking busy, phone 4× CPU                      | 30.6%                    | 26.8%                    |                |
| Frames drawn, idle / walking (gap p50/p95)      | 71.8 / 71.5 (13.9/14 ms) | 72.0 / 71.9 (13.9/14 ms) |                |
| After 10 visits: contexts, listeners, DOM nodes | +10, +12, +2,485         | +0, +0, +55              | 0              |
| Console errors                                  | 0                        | 0                        |                |

No regression in textures, idle CPU, loading or walking. The improvements in load and idle CPU are
plausibly from not accumulating old games, but single-machine medians of 3 move by a few percent between
batches; treat small differences as noise.

**Probe correction.** R1's lifecycle row (+10 contexts) was real (the uninstrumented control in §3 shows
the same leak), but the probe would have reported it even after a fix: its texture tracker kept texture
objects, and each texture keeps its context alive. The probe now clears that tracker before counting.

## 6. Frame cap (provisional, unchanged)

`fps: { limit: 100 }` is kept. A manual walking-smoothness check on a 60 Hz and a high-refresh display
was **not done**: it needs a person at a screen, and these runs are headless. Measured pacing only: on
the 144 Hz path about 72 frames/s with even 13.9 ms gaps; on the 60 Hz software path every frame is
kept. No claim is made that the cap reduces power use at 60 Hz: R1 measured no difference there
(62.5% vs 62.3% idle busy).

The phone idle figure (now 18.5–20.2%) applies to the high-refresh path only; on a 60 Hz phone the cap
does nothing.

## 7. Acceptance criteria

| Criterion                                                     | Status                                   | Evidence                                                  |
| ------------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------- |
| A: inspect ownership of the static camera                     | PASS                                     | §3                                                        |
| A: cleared when its owning game is destroyed                  | PASS                                     | `destroy()` and `DESTROY`                                 |
| A: never clears a newer game's reference                      | PASS                                     | Unit tests; 30 StrictMode cycles                          |
| A: navigation, initialization failure, repeated mount/unmount | PASS                                     | 30 cycles, 15 early exits; import failure creates no game |
| A: 30 cycles, zero additional retained contexts               | PASS                                     | 0 (control: 30)                                           |
| A: no accumulating `visibilitychange` or `body` listeners     | PASS                                     | 1 → 1, 0 → 0                                              |
| A: later mount works                                          | PASS                                     | Walk, collision, interaction, zoom                        |
| A: no stale camera or game reference after destruction        | PASS                                     | Handle no-ops; camera empty; debug handle ownership       |
| B: actual failure point identified                            | PASS                                     | Four causes with evidence (§4.2)                          |
| B: clearly defined active leader                              | PASS                                     | S1, status API                                            |
| B: leadership loss or tab closure does not stop processing    | PASS                                     | S4, S5, S6, S7                                            |
| B: new leader resumes safely; no double execution             | PASS                                     | Every scenario; unit test 16                              |
| B: notifications idempotent, conflict rules respected         | PASS                                     | Keys unchanged; S6 resolves only by the founder's reload  |
| B: transient failure does not strand an assignment            | PASS                                     | Unit test 15, S6, B4 fix                                  |
| B: recovery observable and testable                           | PASS                                     | Status API, diagnostics, tests                            |
| B: all listed browser cases tested                            | PASS                                     | §4.4; "leader closes mid-run" not caught (§4.4)           |
| Phase 2.7 test passes consistently                            | PASS                                     | 16 of 16 since the quiet-pass change (10 + 6)             |
| Unit, typecheck, lint, format, build                          | PASS                                     | 1,162 unit tests passed, 6 skipped                        |
| Full `npm run test:browser`                                   | PASS                                     | 12 of 12                                                  |
| `perf:office`: no regression vs R1                            | PASS                                     | §5                                                        |
| Frame cap: manual 60 Hz / high-refresh check                  | **NOT DONE**                             | Needs a person (§6)                                       |
| Phone idle ≤ 25%                                              | PASS on this run, **borderline overall** | 18.5–20.2% now; high-refresh path only                    |

## 8. Remaining risks and limitations

1. **Simultaneous writes still conflict** (OPEN_ISSUES #18). The leader's writes no longer race founder
   bursts in practice, and a conflicted tab no longer stalls the workforce, but two founder edits at the
   same instant in two tabs still need the founder to choose.
2. **A tab frozen while executing a run** (#19) keeps that employee's lock until it returns. Only
   requests still queued are withdrawn; a held lock cannot be released from a frozen page.
3. **A single tab that cannot save** means no leader until the founder resolves it; the status says why.
4. **Chrome only.** The back/forward-cache and freeze behaviour was observed in Chrome 158 headless.
   Safari and Firefox differ; the events used are standard but untested there.
5. **Office teardown in a hidden tab**: Phaser's own teardown waits until the tab is visible again; the
   globals are released at `destroy()` regardless.
6. Retry latency for a refused start is up to 30 s plus the next pass.
7. Dev-build heap grew 1.6 MB over 45 office cycles with contexts and listeners flat; production
   showed +5 MB heap over 10 visits with 0 retained contexts. Not investigated further.

## 9. Recommendation

**R2 can begin.** Both blockers it depended on are closed with evidence: the office can be mounted and
destroyed repeatedly without leaking, and the workforce and run locks survive tabs closing, reloading,
navigating, freezing and failing to save, with the full browser suite green and the flaky scripts
passing on every repeat. Before or during R2, the founder should do the manual frame-cap check (#20) and
decide on #18 and #19.
