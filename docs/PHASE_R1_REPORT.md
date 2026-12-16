# R1 report: performance foundations and regression safety net

Date 2026-12-05. Base: `master` at `0a8daed`, with only the five Phase 0 documents untracked.
Nothing was committed or pushed.

## 1. Summary

| Area                                       | Result                                                                                                                                  |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Texture memory                             | 108.5 → 25.2 MB desktop, 22.7 → 12.0 MB phone (estimate, see §3)                                                                        |
| Idle main thread, 144 Hz desktop           | 9.4% → 6.3%                                                                                                                             |
| Idle main thread, phone viewport at 4× CPU | 46% → 23.8% (borderline; see §6)                                                                                                        |
| Office usable, desktop                     | 1,067 → 670 ms                                                                                                                          |
| Listener growth per office visit           | `body` 5 → 0; `document` 1 and `window` 0.2 remain                                                                                      |
| Retained WebGL contexts                    | **Unchanged** (1 per visit). Real cause found; it is not what Phase 0 suspected (§5)                                                    |
| Appearance                                 | 0 differing pixels in 6 views                                                                                                           |
| Browser regression                         | 6 of 10 scripts passed before; 9 of 10 now, plus phase-2-7 in 2 of 5 runs. Its failures are an intermittent **application** defect (§7) |
| Unit tests, typecheck, lint, format, build | Pass (1,131 passed, 6 skipped)                                                                                                          |

## 2. Files changed

Application (3 files):

| File                                                                        | Change                                                                                                            |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| [src/game/createGame.ts](../src/game/createGame.ts)                         | `disablePreFX`, `disablePostFX`, `audio: { noAudio: true }`, `fps: { limit: 100 }`                                |
| [src/features/office/OfficePage.tsx](../src/features/office/OfficePage.tsx) | Subscribes to the six collections the office reads instead of the whole workspace                                 |
| [src/bridge/officeViewModel.ts](../src/bridge/officeViewModel.ts)           | `buildOfficeViewModel` takes `OfficeSource` (those six collections), so the compiler proves it reads nothing else |

Tooling and tests:

| File                                                                                | Change                                                                                                                              |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/browser/harness.mjs`                                                       | **New.** Starts Vite, a throwaway headless Chrome, and the provider service with throwaway credential files and no `GEMINI_API_KEY` |
| `scripts/browser/run.mjs`                                                           | **New.** Regression runner (`npm run test:browser`)                                                                                 |
| `scripts/browser/perf.mjs`                                                          | **New.** Performance probe (`npm run perf:office`)                                                                                  |
| `scripts/browser/visual.mjs`                                                        | **New.** Screenshot capture and pixel comparison                                                                                    |
| `scripts/browser/cdp.mjs`                                                           | `shoot` brings the tab to the front first (background tabs stalled captures for minutes)                                            |
| `scripts/browser/phase-1-7.mjs`                                                     | Conflict scenario updated for Phase 2.2 tab sync; one check added                                                                   |
| `scripts/browser/phase-2-0.mjs`                                                     | Ported to current APIs; sections 5–6 retired with reasons (§7)                                                                      |
| `scripts/browser/phase-2-7.mjs`                                                     | Timeout diagnostics: leader lock, visibility, derived events per tab                                                                |
| `package.json`                                                                      | Scripts `test:browser`, `perf:office` (no dependency changes)                                                                       |
| `docs/PHASE_R1_REPORT.md`, `docs/UI_PERFORMANCE_STRATEGY.md`, `docs/OPEN_ISSUES.md` | Documentation                                                                                                                       |

Not touched: database, server, authorization, approvals, agent runtime, persistence, styles, scenes.

## 3. Method

| Item           | Value                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------ |
| Machine        | AMD Ryzen 5 8645HS, Radeon 760M integrated graphics, 12 logical cores, 15 GB, Windows 11   |
| Browser        | Chrome 158.0.8127.108, headless, fresh profile per run                                     |
| Renderers      | GPU (ANGLE Direct3D 11, display refresh ~144 Hz) and software (SwiftShader, ~60 Hz)        |
| Office build   | Production (`vite build`, served by `vite preview`)                                        |
| React workload | **Development** build (it seeds tasks through `/src` modules). Comparable only with itself |
| Runs           | 3 per configuration; medians reported. Per-run values are in the probe's JSON              |
| Desktop        | 1440×900, DPR 1                                                                            |
| Phone          | 390×844, DPR 3, touch emulation. **Viewport emulation, not a phone**                       |
| Throttled load | Phone viewport, 4× CPU throttling, 150 ms latency, 1.6 Mbps                                |
| Samples        | 5 s idle, then 5 s walking (D and A alternating every 0.9 s)                               |
| Lifecycle      | 10 client-side office open/close cycles, 3 forced garbage collections before counting      |

**Measured:** frame timings, main-thread busy share (`TaskDuration`), load timings, long tasks, live
WebGL context objects (`Runtime.queryObjects`) and whether they are lost, event listeners
(`DOMDebugger.getEventListeners`), heap, DOM nodes, React commit durations (development profiler
timers).

**Estimated:** texture memory = width × height × 4 bytes for every live texture, tracked by wrapping
`texImage2D`/`deleteTexture`. It excludes framebuffers, renderbuffers and driver overhead, so real GPU
memory is higher.

**Limits.** One machine; headless Chrome; no physical phones, tablets, Safari or Firefox. CPU
throttling slows only the main thread: it does not reproduce a weak GPU, little memory or thermal
limits, so it is **not** a low-end device benchmark. The probe sees frames the browser offers, not
what reaches a physical display.

## 4. Before and after

GPU renderer, medians of 3.

| Metric                                 | Before         | After        | Budget         |
| -------------------------------------- | -------------- | ------------ | -------------- |
| Live textures, desktop (estimate)      | 108.5 MB (162) | 25.2 MB (80) | ≤ 40 MB        |
| Live textures, phone (estimate)        | 22.7 MB (120)  | 12.0 MB (80) | ≤ 20 MB        |
| Frames drawn per second                | 144            | 71.8         |                |
| Idle busy, desktop                     | 9.4%           | 6.3%         | ≤ 8%           |
| Walking busy, desktop                  | 10.6%          | 7.1%         |                |
| Idle busy, phone 4× CPU                | 46.0%          | 23.8%        | ≤ 25%          |
| Walking busy, phone 4× CPU             | 44.3%          | 30.6%        |                |
| Office usable, desktop                 | 1,067 ms       | 670 ms       | ≤ 1.5 s        |
| Office usable, 4× CPU + slow network   | 5,498 ms       | 5,370 ms     | ≤ 6 s          |
| Longest load task, desktop / throttled | 407 / 880 ms   | 259 / 702 ms | ≤ 200 / 500 ms |
| Transfer to office                     | 642 KB         | 642 KB       | ≤ 700 KB       |
| Console errors                         | 0              | 0            |                |

Ten office visits (difference from start):

|                                 | Before    | After     |
| ------------------------------- | --------- | --------- |
| WebGL contexts alive / not lost | +10 / +10 | +10 / +10 |
| `document.body` listeners       | +50       | **0**     |
| `document` listeners            | +10       | +10       |
| `window` listeners              | +2        | +2        |
| All JS listeners                | +142      | +92       |
| Canvases alive                  | +65       | +65       |

Software renderer (60 Hz), medians of 3:

|                                | Before        | After         |
| ------------------------------ | ------------- | ------------- |
| Desktop idle: frames, busy     | 52.9/s, 99.8% | 52.0/s, 99.8% |
| Phone 4× idle: frames, busy    | 60.2/s, 62.5% | 60.2/s, 62.3% |
| Phone 4× walking: frames, busy | 60.1/s, 72.7% | 60.3/s, 70.2% |

Without a GPU nothing changed, as expected: the frame limit only acts above about 100 Hz. The
software desktop case still saturates the main thread; that needs the later "Light" quality tier.

React (development build; time from a command to the next frame, and React render time per command):

| Office page                                | Before        | After         |
| ------------------------------------------ | ------------- | ------------- |
| Unrelated command (message), wall / render | 14.8 / 8.9 ms | 12.1 / 7.6 ms |
| Task edit, wall / render                   | 7.5 / 2.6 ms  | 7.4 / 2.7 ms  |

The task board (500 tasks) is unchanged: about 160 ms of React render per command, 14,893 DOM elements.

### Why office load got faster

Not investigated in depth. The FX pipelines create their render targets and shaders at start-up;
with them disabled there is less to create. The longest load task fell accordingly.

## 5. Findings

### 5.1 FX pipelines (P1)

The scene uses no pre- or post-FX, masks, render textures or lights (code search). Tints run on the
standard pipeline. Disabling the FX pipelines removed 82 textures (83 MB estimated, desktop).
Screenshots are pixel-identical (§8).

### 5.2 Audio (P2a)

The office plays no sound. `audio: { noAudio: true }` removes Phaser's sound manager, whose unlock
handler left five `document.body` listeners per game. After: 0. There is no audio feature to break.

### 5.3 WebGL context retention: real cause (P2b)

**Phase 0 suspected Phaser's never-removed `visibilitychange` listener. That is wrong.** Removing
those listeners in the page after 6 visits released nothing (6 contexts still alive).

A heap snapshot shows every retained context reachable through one path:

```
window.Phaser.GameObjects.Graphics.TargetCamera
  → scene → game → context
  → renderList[n] (destroyed Graphics objects) → pipeline → gl
```

`Graphics.TargetCamera` is a single static camera Phaser 3.90 uses for `Graphics.generateTexture`,
which the office calls for most of its procedural textures. It remembers the last scene and keeps
every Graphics object it ever drew in its render list (index 94 after 5 visits), across games.

Confirmed: clearing that camera's `renderList`, `scene`, `sceneManager`, `scaleManager` and
`cameraManager` in the page released all 6 contexts (6 → 0).

All retained contexts are still **live**, not lost, so each holds GPU memory. Chrome allows only
about 16 live contexts and force-drops the oldest beyond that.

**Not fixed in R1** (not on the authorised list). A fix does **not** need R2: a few lines in
`GameHandle.destroy()` (clear that camera's references after `game.destroy`) are enough, optionally
with `WEBGL_lose_context` to free the GPU immediately. Recommended as the next approved change.
R2's single persistent game would also bound it, but the camera would still retain that game's
Graphics objects.

The remaining `document` listener per visit is Phaser's `VisibilityHandler`; it is small and no
longer suspected of holding the context. `window` +2 and canvases +65 follow the retained games.

### 5.4 Frame limit (P3)

Phaser 3.90 renders when the accumulated time reaches `1000 / limit` ms, then **discards the
remainder** (`TimeStep.stepLimitFPS`). So the effective rate is the refresh rate divided by a whole
number, and a limit equal to the refresh rate drops frames whenever a frame arrives slightly early.

| Limit            | 144 Hz GPU: frames, desktop idle busy, phone 4× idle busy | 60 Hz software, phone 4×: frames idle / walking, median gap walking |
| ---------------- | --------------------------------------------------------- | ------------------------------------------------------------------- |
| None             | 144, 10.6%, 46.8%                                         | 60.2 / 60.1, 16.7 ms                                                |
| 60               | 47.6, 5.3%, 24.7%                                         | **41.8 / 36.3, 33.3 ms**                                            |
| 30               | 28.4, 4.3%, 20.6%                                         | **22.6 / 21.5, 50.0 ms**                                            |
| **100 (chosen)** | 71.6, 6.7%, 27.1%                                         | 60.2 / 60.3, 16.7 ms                                                |

(Variants built with FX and audio off; 3 runs each.)

**Chosen: 100.** Displays up to about 95 Hz keep every frame (the common 60 Hz, and 75 or 90 Hz);
120, 144, 165 and 240 Hz displays draw about 60, 72, 82 and 80 times a second. Limits of 60 and 30
were rejected because they visibly degrade 60 Hz devices, which are most devices. Frame pacing
at 100 is even (13.9 ms gaps, p95 14 ms).

Movement, animations and tweens are time-based, so speeds are unchanged. The camera's follow
smoothing is applied per drawn frame, so on a 144 Hz display it now trails a little more (time
constant about 0.08 s instead of 0.04 s; calculated, not measured), still less than every 60 Hz user
already sees (about 0.10 s). Smoothness was not judged by a person; please check by eye on a
high-refresh display.

### 5.5 React selectors

`OfficePage` subscribed to the whole workspace, so any change (a message, a notification, an
activity entry) re-rendered it and rebuilt the office view model. It now subscribes to the six
collections it reads; each selector returns a stored reference.

A matching change to the sidebar's `TeamPresence` was tried and **reverted**. Each change alone
improved both measured commands, but together they made task edits slower (2.6 → 3.6 ms render,
consistent across runs), with fewer but heavier commits. The cause was not established, so the
combination was not "clearly safe".

`OfficeInspector` still subscribes to the whole workspace: through `EmployeeProfile` it reads most
of it, and narrowing it means re-plumbing many components. Left for R5, when the profile is rebuilt.

The task board needs memoised cards and windowing; that is a separate piece of work.

## 6. Acceptance criteria

| Criterion                                                     | Result                                  | Evidence                                                                                                                                                |
| ------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop live textures ≤ 40 MB                                 | **PASS**                                | 25.2 MB (estimate)                                                                                                                                      |
| Phone live textures ≤ 20 MB                                   | **PASS**                                | 12.0 MB (estimate)                                                                                                                                      |
| Desktop idle busy ≤ 8%                                        | **PASS** (144 Hz GPU)                   | 6.3%; runs 5.3–8.1%. Software renderer: 99.8%, unchanged                                                                                                |
| Throttled phone idle busy ≤ 25%                               | **PARTIAL**                             | 23.8% in the final batch (21.9–25.0%), 26.0% in the previous one (25.0–27.4%). Applies only on high-refresh displays; at 60 Hz there is no saving (62%) |
| Office usable, desktop ≤ 1.5 s                                | **PASS**                                | 670 ms                                                                                                                                                  |
| Office usable, 4× CPU + slow 4G ≤ 6 s                         | **PASS**                                | 5.37 s; small margin, essentially unchanged                                                                                                             |
| FX disabled only if unused; no visual change                  | **PASS**                                | Code search; 0 differing pixels                                                                                                                         |
| Audio body listeners no longer accumulate                     | **PASS**                                | +50 → 0 per 10 visits                                                                                                                                   |
| WebGL retention: baseline and cause                           | **PASS** (investigated) / **not fixed** | Cause proven (§5.3)                                                                                                                                     |
| No new listener leaks                                         | **PASS**                                | All growth reduced or unchanged                                                                                                                         |
| Frame cap chosen on evidence                                  | **PASS**                                | §5.4                                                                                                                                                    |
| Office React subscriptions narrowed safely                    | **PASS**                                | §5.5                                                                                                                                                    |
| Browser regression repaired                                   | **PARTIAL**                             | 9 of 10; one intermittent application defect (§7)                                                                                                       |
| Unit, typecheck, lint, format, build                          | **PASS**                                |                                                                                                                                                         |
| No change to authorization, approvals, execution, persistence | **PASS**                                | Diff limited to the files in §2                                                                                                                         |

## 7. Browser regression

Run with `npm run test:browser` (all) or `npm run test:browser -- phase-2-6` (one). Needs a local
Chrome; uses ports 5199, 9333, 8787 and 8899. Results go to the OS temp folder (`--out` to choose).

| Script             | Before R1                           | After R1                                         |
| ------------------ | ----------------------------------- | ------------------------------------------------ |
| phase-1-7          | FAIL (15 passed, 2 failed, aborted) | **PASS** 25                                      |
| phase-1-8          | PASS 25                             | PASS 25                                          |
| phase-2-0          | FAIL (10 passed, 1 failed, aborted) | **PASS** 20                                      |
| phase-2-1          | PASS 25                             | PASS 25                                          |
| phase-2-2          | PASS 23                             | PASS 23                                          |
| phase-2-3          | PASS 21                             | PASS 21                                          |
| phase-2-4          | PASS 17                             | PASS 17                                          |
| phase-2-6          | FAIL (timeout, intermittent)        | PASS 31                                          |
| phase-2-7          | FAIL (timeout, intermittent)        | **Intermittent**: 2 of 5 runs pass all 30 checks |
| pages (96 screens) | PASS: no overflow, 0 errors         | PASS: same                                       |

Repairs:

- **Harness.** On Windows the runner first failed every script: Vite was started with a lower-case
  drive letter, the same issue as with Vitest. Fixed in the harness.
- **phase-1-7.** Since Phase 2.2, a tab adopts another tab's announced save before writing, so the
  old scenario no longer produced a conflict. The script now checks that adoption, then provokes a
  real conflict (a newer revision written to IndexedDB without an announcement) and keeps all the
  conflict-banner, unload-guard, keep-this-version and backup checks.
- **phase-2-0.** Updated for current APIs: the reader's newer read functions; runs report `status`;
  the browser credential vault removed in 2.1; `exportWorkspace` now async; current Talk wording.
  **Retired:** sections 5–6, which drove a test double speaking the Phase 2.0 model protocol and
  expected out-of-scope proposals to be submitted and then denied. Since 2.1 models use tool calls,
  and since 2.4 a change must be part of a plan step, so such proposals are refused earlier; the
  asserted behaviour no longer exists. Equivalent coverage: gateway denials, scope and attribution in
  phase-1-8; refusal before the pipeline in phase-2-1 §10; approval wait, resume and expiry in
  phase-2-1; one run per employee and cancellation in phase-2-2/2-4/2-6; persistence in
  phase-1-8/2-1/2-3; and `runtime.test.ts`, `execution.test.ts`.
- **Screenshots of background tabs** stalled for minutes in headless Chrome; the tab is now brought
  to the front first, and background throttling flags are disabled.

### Remaining failure: phase-2-7 (application defect, intermittent, pre-existing)

Runs that completed: unchanged code 1 pass in 3; final code 2 passes in 5. R1 does not touch the
workforce driver, tabs or storage. Two failure points, both in the workforce services that run in
one "leader" tab (Web Lock `project-hq:workforce-leader`):

1. **No tab holds the leader lock** (2 runs, before and after R1). Both tabs derive the "consolidated
   report ready" notification but nobody raises it. Earlier notifications were raised, so a leader
   existed and lost the lock without anyone taking over.
2. **The lock is held, but a newly launched objective never starts** (2 runs, final code): no run
   is created for its first assignment, and the scripted model reply prepared for it is never
   requested.

Either way, while it happens the notifier **and the driver that starts launched assignments** do
nothing, so an objective can stall. Likely area: `startWorkforceServices` in
`src/app/workforce.ts` (restart while a lock request is queued; whether the leader tab hears the
other tab's change). Not confirmed. Fixing it changes application behaviour outside R1, so it is
left for your decision. The script now prints the lock holder and each tab's derived events on a
timeout, to help.

## 8. Visual comparison

`scripts/browser/visual.mjs` captured six views (desktop dark, desktop light, employee selected,
1280×720, phone, phone landscape) with reduced motion emulated. Result:

- Before vs before (noise floor): 0 differing pixels in all six.
- Before vs after: 0 differing pixels in all six.

Screenshots are in the session's temporary folder, not the repository.

A pre-existing, intermittent console error `Framebuffer status: Incomplete Attachment` appeared
when switching to the phone view in some captures, on both builds. Likely cause (not proven): a
render target created during a resize to a fractional canvas height (523.27 px measured).

## 9. Remaining performance problems

1. WebGL contexts and textures retained per office visit (§5.3). Small fix available.
2. Software rendering saturates the main thread on a desktop-sized canvas (P4). Needs the Light tier.
3. No saving at all on 60 Hz devices while idle: the office still redraws every frame when nothing
   moves. Needs idle-aware rendering (adaptive quality phase).
4. Load: the longest task is 259 ms desktop and 702 ms throttled, above the 200/500 ms budgets. Not
   yet profiled.
5. Task board: about 160 ms React render per command with 500 tasks.
6. `OfficeInspector` re-renders on every workspace change.

## 10. Recommended next step

1. Approve the `Graphics.TargetCamera` cleanup (§5.3): small, measurable, removes a real GPU leak.
2. Decide on the workforce leader-lock defect (§7): it can stop launched objectives from progressing.
3. Then R2, as planned.
