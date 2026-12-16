# UI performance and device strategy

Audit date 2026-12-05, `master` at `0a8daed`. Nothing in the application was optimised. The
"what-if" results below were produced by patching a **copy of the built bundle** in a temporary
folder.

## 1. Method and limits

| Item               | Value                                                                       |
| ------------------ | --------------------------------------------------------------------------- |
| Machine            | Windows 11, AMD Radeon integrated graphics, 12 logical cores                |
| Browser            | Chrome 158, headless, driven over the DevTools protocol                     |
| Build              | Production build served by `vite preview` on localhost, unless marked "dev" |
| Phones and tablets | Viewport, pixel ratio and touch emulation, with CPU throttling              |
| No-GPU case        | SwiftShader software rendering                                              |
| Refresh rate seen  | About 144Hz with the GPU, 60Hz in software                                  |
| Repetitions        | **One run per scenario.** Treat figures as indicative, not benchmarks       |

**Not measured:** real phones or tablets, iOS Safari, Android Chrome, Firefox, thermal throttling,
battery drain, GPU time, total GPU memory, multi-hour sessions, running agents under load.
CPU throttling slows the main thread only; it does not imitate a weak GPU or little memory.

## 2. Results

### 2.1 Bundle and load

| Asset                          | Raw      | Gzip   |
| ------------------------------ | -------- | ------ |
| App chunk                      | 930 KB   | 268 KB |
| Phaser and office chunk (lazy) | 1,228 KB | 330 KB |
| CSS                            | 60 KB    | 12 KB  |
| Inter, Latin                   | 48 KB    | n/a    |

| Cold load                               | Transferred | First contentful paint | Office usable | Longest main-thread task |
| --------------------------------------- | ----------- | ---------------------- | ------------- | ------------------------ |
| Dashboard, desktop                      | 320 KB      | 0.17s                  | n/a           | none over 50ms           |
| Office, desktop, localhost              | 642 KB      | 0.15s                  | 1.1s          | 459ms                    |
| Office, phone viewport, 4× CPU, slow 4G | 642 KB      | 2.2s                   | 5.5s          | 712ms                    |

### 2.2 Steady state (office open)

"Busy" is the share of time the main thread was running tasks. Five-second windows.

| Scenario                       | Idle FPS / busy             | Walking FPS / busy |
| ------------------------------ | --------------------------- | ------------------ |
| 1440×900                       | 144 / 10.5%                 | 144 / 12.6%        |
| 1920×1080                      | 144 / 10.3%                 | 144 / 11.5%        |
| 1440×900, DPR 2                | 144 / 10.9%                 | 144 / 12.6%        |
| 1280×720, 4× CPU               | 144 / 45%                   | 142 / 51%          |
| Tablet 820×1180, 4× CPU        | 144 / 50%                   | 142 / 58%          |
| Phone 390×844                  | 144 / 12%                   | 144 / 12%          |
| Phone, 4× CPU                  | 144 / 46%                   | 143 / 50%          |
| Phone, 6× CPU                  | 144 / 58%                   | 139 / 70%          |
| **Software**, 1440×900         | 60 / 97%                    | 59 / 99%           |
| **Software**, 1440×900, 4× CPU | 48 / 99.6% (p95 frame 33ms) | 45 / 99.6%         |
| **Software**, phone            | 60 / 33%                    | 60 / 34%           |
| **Software**, phone, 4× CPU    | 60 / 56%                    | 60 / 62%           |
| Projects page (no canvas)      | 143 / 2.6%                  | n/a                |

About 5 draw calls per frame. Scrolling the canvas off screen on a phone did not stop rendering.

### 2.3 Memory

Estimated as width × height × 4 over live WebGL textures (excludes framebuffers and renderbuffers).

| Canvas          | Live textures now       | With FX pipelines disabled (what-if) |
| --------------- | ----------------------- | ------------------------------------ |
| Desktop 838×834 | 108.5 MB (162 textures) | 25.2 MB (80)                         |
| Phone 390×523   | 22.7 MB (120)           | 12.0 MB (80)                         |

Office ↔ dashboard cycling, after forced garbage collection:

|                    | Start  | After 10 | After 30 |
| ------------------ | ------ | -------- | -------- |
| JS heap            | 3.5 MB | 11.7 MB  | 17.0 MB  |
| DOM nodes          | 714    | 3,199    | 8,059    |
| JS event listeners | 195    | 337      | 617      |

In a separate 20-visit run, 20 WebGL context objects were still alive, with 21
`visibilitychange` listeners on `document` (1 at start) and 20 copies each of five `body`
listeners. Waiting 20 seconds released nothing.

### 2.4 React with more data (dev build)

Time from sending one message (a command unrelated to tasks) to the next frame, median of 20.

| Page       | 0 tasks | 500 tasks | p95 at 500 |
| ---------- | ------- | --------- | ---------- |
| Office     | 8.2ms   | 8.9ms     | 10.9ms     |
| Task board | 7.0ms   | **116ms** | 200ms      |

The task board then held 14,893 DOM elements. Office figures include one frame of waiting, so its
React cost is within noise. Development React is slower than production; compare the two columns,
not the absolute values.

## 3. Findings

| ID  | Finding                                                                                                                | Severity                       | Confidence                                                                                                                                                                              | Fix direction                                                                                                            |
| --- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| P1  | Phaser allocates FX render targets in many sizes; the scene uses no FX. Most of the 108 MB                             | High for low-memory devices    | Measured and reproduced both ways                                                                                                                                                       | `disablePreFX`, `disablePostFX` in [createGame.ts](../src/game/createGame.ts). Office looked identical in one screenshot |
| P2a | The unused sound manager leaves five `body` listeners per visit                                                        | High for long sessions         | Measured; gone with audio off                                                                                                                                                           | `audio: { noAudio: true }`                                                                                               |
| P2b | One WebGL context (still live, not lost) and one `visibilitychange` listener survive per visit **even with P2a fixed** | High                           | **Cause proven in R1**: Phaser's static `Graphics.TargetCamera` (used by `generateTexture`) keeps each game's scene and Graphics objects. The visibility listener was **not** the cause | Clear that camera's references when the game is destroyed (see [PHASE_R1_REPORT.md](PHASE_R1_REPORT.md) §5.3)            |
| P3  | Continuous rendering at refresh rate when nothing moves                                                                | High for battery and weak CPUs | Measured                                                                                                                                                                                | Cap the frame rate; sleep when hidden behind a sheet or off screen                                                       |
| P4  | Without GPU acceleration a large canvas consumes the main thread                                                       | Medium                         | Measured in SwiftShader only                                                                                                                                                            | Detect software renderers; use the lightest tier                                                                         |
| P5  | Load has a 459ms (desktop) and 712ms (throttled) blocking task                                                         | Medium                         | Measured; which work it is was not profiled. Texture generation is the likely part                                                                                                      | Profile first; then generate textures in slices or cache them                                                            |
| P6  | Whole-store subscriptions and an unvirtualised board                                                                   | Medium, grows with data        | Measured in dev                                                                                                                                                                         | Narrow selectors, memoised cards, windowing for long columns                                                             |
| P7  | No route-level code splitting: 268 KB gzip before anything shows                                                       | Low to medium                  | Code, build output                                                                                                                                                                      | Lazy-load secondary sheets                                                                                               |

**Status after R1** ([PHASE_R1_REPORT.md](PHASE_R1_REPORT.md)): P1 and P2a fixed; P3 partly
(frame limit 100, which helps only displays above about 100 Hz); P6 narrowed for the office page
only; P2b, P4, P5 and P7 open.

**What-if with P1, P2a and a 30fps cap together** (GPU machine; superseded by R1 measurements, which
showed that a cap of 30 or 60 drops frames on 60 Hz displays):

| Scenario            | Busy now | Busy what-if |
| ------------------- | -------- | ------------ |
| Desktop idle        | 10.5%    | 5.2%         |
| Phone, 4× CPU, idle | 45.9%    | 20.6%        |

These are evidence that the changes are worth making, not a guarantee about the final product. A
30fps cap also affects walking smoothness, which needs a human judgement.

### What already behaves well

- Canvas resolution is not multiplied by DPR, so high-density phones do not pay 9× the pixels.
- The floor and back walls are one baked texture.
- The view model is compared before it reaches the scene.
- Long frames are clamped so nobody walks through walls after a tab switch.
- Held keys are released on blur and hidden tabs.
- Browsers stop animation frames in hidden tabs (platform behaviour; not separately measured).

## 4. Device compatibility

| Target                       | Status                    | Main risks                                                                                                                                                                                                                             |
| ---------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop with GPU             | Healthy in testing        | Texture memory, long sessions                                                                                                                                                                                                          |
| Laptop, integrated GPU       | Likely healthy            | Battery drain from continuous rendering                                                                                                                                                                                                |
| No GPU or blocklisted driver | At risk                   | P4                                                                                                                                                                                                                                     |
| Tablet                       | Layout works              | Inspector below the canvas; no pan or pinch                                                                                                                                                                                            |
| Android phone                | Layout works in emulation | CPU use, load time, covered canvas, untested on hardware                                                                                                                                                                               |
| iPhone                       | **Untested**              | Context and memory limits; safe areas (viewport meta has no `viewport-fit=cover`); `100vh` behaviour; desktop notifications generally need an installed web app; Safari can evict script-written storage after a period without visits |
| Low memory                   | At risk                   | P1, P2                                                                                                                                                                                                                                 |
| High-performance             | Healthy                   | Wasted work at 144Hz                                                                                                                                                                                                                   |

Two constraints are product-level, not rendering:

1. **A phone is a separate, empty company.** No sync, no hosted backend.
2. **No AI work from a phone.** The provider service is loopback only.

Also: testing on a phone over a plain-HTTP LAN address is likely to fail, because ID generation
uses `crypto.randomUUID`, which browsers expose only in secure contexts. Use HTTPS or USB port
forwarding.

Non-integer pixel ratios (common on Windows at 125% or 150%, and on Android) may make pixel art
scale unevenly. This follows from the configuration and was not checked visually.

## 5. Adaptive rendering proposal

One setting, **Office quality: Auto / Full / Balanced / Light**.

|                         | Full   | Balanced            | Light                        |
| ----------------------- | ------ | ------------------- | ---------------------------- |
| Frame cap               | 60     | 60 walking, 30 idle | 30, lower when idle          |
| Idle tweens and bobbing | On     | On                  | Off                          |
| Typing animation        | On     | On                  | Static pose plus status icon |
| Camera smoothing        | On     | On                  | Off                          |
| Behind a full sheet     | Paused | Paused              | Paused                       |
| Blur behind overlays    | Off    | Off                 | Off                          |

Auto starts at **Balanced** and chooses **Light** for: reduced-motion preference, a software
renderer, low reported device memory or core count (hints only; not available everywhere), or a
sustained missed-frame rate measured at runtime. Never raise quality automatically mid-session.

Notes:

- Do not lower render resolution: it is already one backing pixel per CSS pixel, and pixel art
  degrades badly below that.
- Changing the frame cap while running needs a short spike to confirm Phaser supports it cleanly.
- Phaser's `fps.limit` discards the remainder of each interval (R1), so the effective rate is the
  refresh rate divided by a whole number, and a limit equal to the refresh rate drops frames. The
  caps in the table above are targets, not `fps.limit` values: implement them with headroom
  (R1 uses 100 for "about 60–80 on high-refresh displays") or with the app's own pacing.
- Reduced motion is read once when the game is created; it should apply live.
- Always keep a non-canvas roster so every action works if the office cannot render.
- Pause rules: hidden tab (rely on the browser, verify), sheet covering the office, canvas off
  screen, no input and no state change for a while (drop to a very low rate).
  **Agent execution is never paused by rendering rules.**

## 6. Proposed budgets

Targets to agree, on the named reference conditions. "Phase 0" is from section 2; "After R1" is
from [PHASE_R1_REPORT.md](PHASE_R1_REPORT.md) (medians of 3, same machine).

| Metric                                       | Budget                            | Phase 0                    | After R1                                 |
| -------------------------------------------- | --------------------------------- | -------------------------- | ---------------------------------------- |
| Transfer to first office                     | ≤ 700 KB                          | 642 KB                     | 642 KB                                   |
| Office usable, desktop localhost             | ≤ 1.5s                            | 1.1s                       | 0.67s                                    |
| Office usable, 4× CPU + slow 4G              | ≤ 6s                              | 5.5s                       | 5.4s                                     |
| Longest load task, desktop / throttled       | ≤ 200ms / ≤ 500ms                 | 459 / 712ms                | 259 / 702ms                              |
| Live textures, desktop / phone               | ≤ 40 MB / ≤ 20 MB                 | 108.5 / 22.7 MB            | 25.2 / 12.0 MB                           |
| Idle busy, desktop                           | ≤ 8%                              | 10.5%                      | 6.3% (144 Hz GPU)                        |
| Idle busy, 4× CPU phone                      | ≤ 25%                             | 46%                        | 23.8–26.0% (144 Hz GPU only)             |
| Walking frame rate, GPU device               | 60 steady; 30 acceptable on Light | at refresh rate            | refresh rate up to ~95 Hz; ~72 at 144 Hz |
| New WebGL contexts after 30 sheet open/close | 0                                 | not applicable yet         | not applicable yet                       |
| New contexts and listeners per navigation    | 0                                 | 1 context, 6+ listeners    | 1 context, about 1.2 listeners           |
| Command to paint, 500 tasks, production      | ≤ 100ms                           | not measured in production | not measured in production               |

Do not promise 60fps on every device.

## 7. Testing method

1. Turn the audit probes into a committed script beside `scripts/browser/` (needs approval): cold
   load, idle and walking samples, texture total, 30-cycle leak check.
2. Run on the same machine before and after each change; take the median of at least three runs.
3. Real devices before release: one low-end Android, one mid-range Android, one older and one
   current iPhone, one iPad, one Windows laptop on battery.
4. A one-hour soak with the office open and a few runs, recording heap each ten minutes.
5. Profile the load long task and a 500-task board in a production build before optimising them.
