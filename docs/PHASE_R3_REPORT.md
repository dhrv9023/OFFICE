# R3 report: camera, pointer and touch interaction

Date 2026-12-06. Base: `master` at `0a8daed` plus the uncommitted Phase 0, R1, R1.1 and R2 work, which
matched the accepted reports before any change (53 changed paths, R2 files present, 16 route handles,
#20–#22 open). Nothing was committed, tagged, branched or pushed. No backend, database, workforce
reliability, #18 or #19 change; no tap-to-walk or pathfinding; no new HUD or visual redesign.

The goal set for R3: a phone user can find and inspect any employee without steering the founder with
the on-screen pad. That now works by choosing them in the team list (the camera moves to them) or by
dragging and pinching the office and tapping them.

## 1. What changed

| Area                   | Change                                                                                                                                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gestures               | New pure state machine `src/game/world/gestures.ts` (no Phaser, unit-tested): tap, drag, pinch, cancel, wheel. The scene feeds it Phaser pointer events and applies its pan/zoom actions                                                                      |
| Camera                 | Free camera: dragging, zooming at a point or jumping to a person stops following the founder; walking or "Recenter on you" resumes following. Whole-step zoom only (1×, 2×, 3×) about the pointer or the fingers. The office can never be dragged out of view |
| Jump to an employee    | `GameHandle.focusEmployee(id): boolean`. The team list in the office inspector moves the camera to the person (420 ms ease, instant with reduced motion, at least 2×), centred in the part of the office a side sheet leaves visible                          |
| Recenter               | `GameHandle.recenter()` and a "Recenter on you" button, enabled only while the camera is free. New bus event `camera.follow { following }`                                                                                                                    |
| #22                    | The camera controls (recenter, zoom out, level, zoom in) and the hint bar sit in the visible office beside a side sheet instead of under it; 44 px targets on touch screens                                                                                   |
| Copy                   | Hint bar, intro dialog and screen-reader instructions mention dragging, scrolling/pinching and the team list. "Click … to walk" was avoided: there is no tap-to-walk                                                                                          |
| Rotation / resize      | A free camera keeps the same point in the middle when the canvas changes size, so rotating a phone keeps the person you were looking at in view                                                                                                               |
| Diagnostics (dev only) | `__projectHqOffice.state()` also reports `following`, `gesture`, camera size/bounds/pan state, the view centre, the founder and employee world positions (browser tests map world to screen with them). Stripped from production builds as before             |
| Defects fixed (see §6) | Employees could never be clicked or tapped; on a landscape phone the team list was a 21 px sliver                                                                                                                                                             |

Files:

| File                                                                                                     | Change                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/game/world/gestures.ts` (new), `gestures.test.ts` (new)                                             | Gesture rules and 14 tests                                                                                                                  |
| `src/game/world/camera.ts`, `camera.test.ts` (new)                                                       | `scrollForZoomAt` (zoom about a screen point) and 2 tests                                                                                   |
| `src/game/scenes/OfficeScene.ts`                                                                         | Gesture wiring, free camera, `focusEmployee`, `recenter`, `resetGestures`, resize handling, tap-only activation, employees made interactive |
| `src/game/createGame.ts`                                                                                 | Handle methods; `input.activePointers: 2`; canvas `touch-action: none`; gestures reset on pause                                             |
| `src/bridge/gameEvents.ts`                                                                               | `camera.follow` event                                                                                                                       |
| `src/features/office/OfficeCanvas.tsx`                                                                   | `cameraRef` (`focusEmployee`), follow state, Camera group with recenter, position beside a side sheet, touch sizes, copy                    |
| `src/features/office/OfficePage.tsx`, `OfficeInspector.tsx`                                              | Team list jumps the camera; failure notice; office scrolled back into view when needed; inspector minimum height when stacked               |
| `OfficePage.test.tsx`, `shell.test.tsx`, `agents.test.tsx`, `runs.test.tsx`, `workforce.test.tsx`        | Fake handles gain the new methods; 4 new office tests                                                                                       |
| `scripts/browser/camera.mjs` (new), `frame-pacing.mjs` (new)                                             | 54-check camera/touch script; frame pacing probe                                                                                            |
| `scripts/browser/run.mjs`, `harness.mjs`, `office-lifecycle.mjs`, `perf.mjs`, `sheets.mjs`, `visual.mjs` | `camera` added to the suite; headful/extra-args Chrome option; readiness probes follow the renamed control group ("Zoom" → "Camera")        |
| `docs/OPEN_ISSUES.md`, `docs/screenshots/r3/`                                                            | #20 updated, #22 closed, #23–#24 added; 12 screenshots                                                                                      |

## 2. Gesture priority rules

A gesture lasts from the first pointer down to the last pointer up. Over the office canvas:

| Input                                      | Result                                                                                                                                                |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Press and release, moving ≤ threshold      | **Tap**: selects the person or object under it (as before; the inspector opens). Threshold 6 px mouse, 10 px touch                                    |
| Press, move past the threshold             | **Pan**: the office follows the pointer from the press point (no lag). That gesture can never select, even if released over a person                  |
| Mouse wheel / trackpad scroll              | **Zoom** one whole step per 100 px of accumulated scroll, about the pointer; the count restarts after 250 ms without scrolling                        |
| Two fingers                                | **Pinch**: one whole step per 25 % change in finger distance, about their midpoint; moving the midpoint pans. Never selects, nor does the finger left |
| Touch cancelled (system gesture, rotation) | Gesture ends, nothing selected (Phaser reports cancels as releases; the scene checks `wasCanceled`)                                                   |
| Window loses focus, office paused          | Any gesture in progress is dropped without a tap                                                                                                      |
| Over a sheet                               | The sheet gets the input: a full sheet makes the office `inert` and paused; a side sheet lies above the canvas. The sheet scrolls normally            |
| Escape                                     | Unchanged (topmost overlay, then sheet)                                                                                                               |
| Keyboard                                   | Unchanged: arrows/WASD walk (and bring the camera back to the founder), E/Enter/Space interact, +/− zoom. The camera buttons are reachable by Tab     |

Whole-step zoom keeps pixel art crisp (integer zoom, round pixels). Pens count as mouse (Phaser does not
distinguish them). Wheel scrolling is prevented only over the canvas (Phaser's canvas listener); elsewhere
the page and sheets scroll as before. Touches that start on the canvas never scroll or zoom the page
(`touch-action: none` plus Phaser's touch capture); touches elsewhere are untouched.

Why this order: the tap must be decided before Phaser tells the object it was released. Phaser emits the
object's pointer-up before the scene's, so the object handler asks the gesture machine "would this release
be a tap?" (`wouldTap`) and the scene's handler then ends the gesture. Measured in the browser: a drag that
returns and is released over a person does not select them.

## 3. Camera limits

- Zoom 1×–3× in whole steps (unchanged levels). Buttons, keys, wheel and pinch all step the same levels.
- Bounds: the existing camera bounds (office plus margin, grown to the view) clamp every scroll, so
  flinging the office in any direction stops at its edge (browser check: the view centre always stays over
  the office).
- Zooming about a point keeps the world point under it in place within one screen pixel (measured, wheel
  2× → 3×). Zooming out to 1× usually shows the whole office height; there the bounds, not the pointer,
  decide the vertical position.
- Phaser floors camera scroll every frame (round pixels). The scene keeps its own fractional scroll for
  the free camera, so slow drags at 2× and 3× are not swallowed.
- Kept across sheets: zoom, position and free/following mode are unchanged after a full sheet opens and
  closes (browser check), because the office is persistent (R2) and paused, not recreated.

## 4. Controls beside side sheets (#22), responsive layout

The Camera group (`role="group"`, `aria-label="Camera"`: "Recenter on you", "Zoom out", the level,
"Zoom in") and the hint bar are positioned with `right: covered + 12px`, where `covered` is the width a
side sheet covers (already measured in R2 for the camera inset). No z-index was raised. When less than
192 px of office is visible beside a sheet, the controls are not shown at all, rather than drawn over the
sheet or squeezed.

| Width | Side sheet open                                                           | Office alone                                                     |
| ----- | ------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| 1440  | Controls beside the sheet, clickable (550 px of office visible)           | Controls top right; no overflow                                  |
| 1024  | ~134 px of office visible: controls hidden (keys still work when focused) | No overflow                                                      |
| 768   | ~128 px visible: hidden                                                   | No overflow                                                      |
| 430   | Side sheets cover the office below 640 px (R2)                            | 44 px targets (pointer coarse), no overflow, pad still available |
| 390   | Same                                                                      | Same                                                             |

The 768–1024 case is honest, not ideal: R2's side sheet is up to 40rem wide, which leaves a strip of office
at tablet widths. Narrower side sheets there are recommended for R4 (#22 note).

Mobile: no permanent control panel was added. The existing direction pad (3 × 44 px) is unchanged and is
now optional: the office is usable without it (drag, pinch, tap, team list) and with the keyboard alone.

## 5. Jump to an employee, recenter

- Choosing a person in the inspector's team list opens their details (as before) and moves the camera to
  them. It changes nothing else: the selection comes from the app as before, the founder stays where they
  are, and no command runs (unit test: the workspace object is identical before and after).
- 420 ms `Sine.easeInOut` pan, zooming to 2× first if at 1×. With reduced motion the camera moves at once.
  Measured: all 5 employees centred to within 2 px (in the visible part of the office), each jump done
  within 0.7 s.
- If the person is not in the office (or the office failed to start), their details still open and a
  polite status line says "‹name› can't be shown in the office right now." (unit test).
- Stacked layout (phones, tablets): if the team list was scrolled so far that the office is mostly out of
  view, the page scrolls the office back into view (smooth, or instant with reduced motion). In portrait
  phones the list scrolls inside the inspector and the office never leaves the screen; the scroll happens
  in landscape (browser check at 390 and 430, both orientations).
- "Recenter on you" (or walking) glides the camera back to the founder; it then follows as before.

## 6. Defects found and fixed during R3

1. **Employees could never be clicked or tapped** (pre-existing, every phase so far). The scene bound
   pointer listeners to employee sprites but never made them interactive, so Phaser never hit-tested
   them; only furniture and doors responded. R2's touch hint ("tap people to see details") was therefore
   untrue. Fixed: employee sprites are interactive with their whole frame as the target (easier for a
   finger than pixel-perfect). Browser checks: click and tap select.
2. **Landscape phone: team list unreachable** (pre-existing layout). At 844 × 430 the office kept its
   360 px minimum and the inspector got 21 px, with no page scroll. Fixed: the stacked inspector keeps at
   least 16 rem, so the page scrolls to it. Portrait phones are unchanged (the inspector already had more).
3. **Rotation lost what you were looking at** (introduced with the free camera, caught before release).
   A resize kept the left edge; it now keeps the centre.

Not a code defect, recorded for the record: a production build made from Git Bash (`/e/…`, lowercase
drive) bundles React twice and the page dies (`reading 'useCallback'`). Builds and perf runs here were made
from PowerShell (`E:\`); the browser suite is unaffected (its harness uppercases the drive).

## 7. Frame pacing (#20)

Display: one physical panel, AUO, 1920 × 1080, **144 Hz** (Windows reports 60–144 Hz supported). No
physical 60 Hz display was available, and switching this panel to 60 Hz would change the user's system
settings, which was not authorised. New probe: `scripts/browser/frame-pacing.mjs` (production build;
requestAnimationFrame for the display, grouped WebGL draws for the office; 5 s each).

| Path                                    | Display | Office drawn: idle / walking / dragging | Gaps (median, p95) | Irregular gaps | Main-thread busy   |
| --------------------------------------- | ------- | --------------------------------------- | ------------------ | -------------- | ------------------ |
| Headful Chrome, GPU, physical panel     | 144 Hz  | 72 / 72 / 72 per s                      | 13.9 ms, 14.6 ms   | 0 / 0 / 0      | 5.5% / 6.0% / 7.4% |
| Headless Chrome, GPU                    | 144 Hz  | 72 / 72 / 72                            | 13.9 ms, 14.6 ms   | 0 / 0 / 0      | 5.5% / 5.9% / 6.9% |
| Headless, SwiftShader (software ~60 Hz) | 60 Hz   | 60 / 59.8 / 59.7                        | 16.6 ms, 18 ms     | 0 / 1 / 0      | 96% / 97% / 98%    |

Reading: at 144 Hz the 100 fps cap draws every second display frame, evenly (no alternating 1/2 frame
pattern). On the 60 Hz software path every display frame is drawn; the one irregular gap while walking
(26 ms) coincided with the browser itself missing a frame (33 ms) at ~97% CPU, which is the software
renderer's cost, not the cap. Dragging the camera paces exactly like walking. **The manual check stays
open**: these are intervals, not smoothness as a person sees it, and there was no real 60 Hz screen. To
close it: on a 60 Hz display run `node scripts/browser/frame-pacing.mjs --headful` and walk and drag by
eye. The cap was not changed, so no before/after comparison was needed; no power or universal-60 fps claim
is made.

## 8. Performance against R2

Production build, `perf:office`, medians of 3 runs, same machine (Ryzen 5 8645HS, Radeon 760M,
Chrome 158 headless, 144 Hz).

| Metric                                                | R2              | R3              |
| ----------------------------------------------------- | --------------- | --------------- |
| Office usable, desktop                                | 575 ms          | 609 ms          |
| Office usable, 4× CPU + slow network                  | 5.25 s          | 5.31 s          |
| Longest load task, desktop / throttled                | 156 / 649 ms    | 163 / 703 ms    |
| Deep link to a full sheet, desktop / throttled        | 231 ms / 2.35 s | 230 ms / 2.34 s |
| Textures, desktop / phone                             | 25.2 / 12.0 MB  | 25.2 / 12.0 MB  |
| Idle / walking busy, desktop                          | 5.2% / 6.2%     | 5.0% / 5.8%     |
| Idle / walking busy, phone 4× CPU                     | 21.6% / 27.7%   | 22.4% / 27.8%   |
| Under a full sheet: frames, busy (desktop / phone)    | 0, 1.4% / 7.0%  | 0, 1.6% / 7.1%  |
| Sheet open (in-page probe, median of 12, two batches) | 7.7 / 8.3 ms    | 8.3 / 8.5 ms    |
| 10 sheet cycles: contexts, listeners, canvases, DOM   | 0, 0, 0, 0      | 0, 0, 0, 0      |
| Main bundle (gzip, Vite)                              | ~271 KB         | 271.7 KB        |
| Game chunk (gzip)                                     | 328.2 KB        | 329.9 KB        |

No meaningful change. The load figures moved within the run-to-run spread seen in earlier phases (R1's
batches differed by more), and were not investigated further. `perf.mjs` reported the desktop sheet
opening at 124 ms in R3 against 16 ms in R2; that metric polls every 100 ms, so a ~16 ms open reads 16 or
~124 ms by chance (#23). Measured inside the page instead, R2 and R3 builds are the same (table). The
game chunk grows by ~1.8 KB for the gesture code; the main bundle by ~2.3 KB raw.

## 9. Tests

**Unit:** 1,195 passed, 6 skipped (20 new). `gestures.test.ts` (14): tap; jitter within the mouse and
touch thresholds; drag pans by the whole distance then follows; a drag that comes back never taps;
cancel; pinch out and in at the midpoint with whole steps and base reset; the finger left after a pinch
pans and never taps; a second finger turns a press into a pinch; cancelling one pinch finger; hover moves
ignored; wheel accumulation and reset; reset. `camera.test.ts` (2): zoom about a point keeps the point for
every point and step; zooming at the centre keeps the scroll. `OfficePage.test.tsx` (4): the team list
calls `focusEmployee` and changes no workspace state; the failure notice; recenter enabled only when free;
#22 position beside a side sheet, hidden with too little office, no second game. All five fake
`GameHandle`s gained the new methods. Typecheck, lint (including the layer rules that keep Phaser away
from stores, commands and IndexedDB), Prettier and the production build pass.

**Browser (`camera.mjs`, 54 checks, real CDP input):** desktop click, jitter click, drag from a person
(pans with the pointer, no select), drag-back-and-release over a person, drag released outside the canvas,
small and full wheel notches, wheel anchor, zoom limits, flinging in five directions, recenter, walking
re-follows; jump to all 5 employees (centred, < 0.7 s, business state unchanged); full sheet blocks wheel
and drag; camera kept across a sheet; #22 at 1440/1024/768; side sheet blocks the office and scrolls;
Escape; Tab to the camera buttons with a visible focus ring and Enter; +/−; reduced motion; at 390 and 430
with touch emulation: tap, one-finger drag (no page scroll, no page zoom), pinch out and in about the
fingers, two-finger tap, cancel, rotation mid-touch, 44 px targets with `pointer: coarse`, team list in
portrait and landscape, rotating back keeps the person in view; no overflow at 390/430/768/1024/1440; no
console errors.

**Full browser suite** (`npm run test:browser`, now 14 scripts): run 1 **14/14** (phase-1-7 25,
phase-1-8 25, phase-2-0 20, phase-2-1 25, phase-2-2 23, phase-2-3 21, phase-2-4 17, phase-2-6 31,
phase-2-7 30, workforce-leader 27, office-lifecycle 32, camera 54, sheets 20, pages); run 2 **13/14**: phase-2-6
stopped after 20 of 31 checks (timed out waiting for a run to complete after an approval; details below);
run 3 **14/14**. phase-2-6 alone was then run 5 more times: 5/5 passed.

The run 2 failure (new open issue #24): after the lost-permission approval in tab B, the run stayed
`waiting_for_approval`; both tabs reported workforce role `waiting` (neither was leader) and three
pending, unheld requests for the employee's run lock. This is the R1.1 leadership and run-lock area. R3
changed no workforce, lock, approval or agent code, so the camera work did not cause it. R3 excludes
workforce reliability, so it was recorded, not investigated: 1 failure in 7 runs of this script in R3
(R1.1 recorded 8/8).

Emulated touch and viewports are not real-device proof: no phone or tablet was used, and no screen
reader was run.

## 10. Screenshots

`docs/screenshots/r3/`: `r3-office-{390,430,768,1024,1440}`, `r3-side-sheet-{768,1024,1440}`,
`r3-touch-{390,430}` and `-landscape` (dev build, dark theme, taken by `camera.mjs`).

## 11. Remaining limitations

- #20 manual 60 Hz check still open (§7).
- Tablet widths with a side sheet leave ~130 px of office; controls hidden there (#22 note, R4).
- While a side sheet is open on desktop it covers the inspector, so the team list (and jumping) is not
  available until it is closed; dragging and zooming the visible office still work.
- The direction pad is unchanged. It is no longer needed to find anyone, but it still occupies the
  bottom-left corner on touch screens.
- Jumping centres a person unless the office edge is closer than half a view; then they are shown off
  centre but in view (all 5 seeded employees centred exactly).
- Not tested: real touch hardware, pens, trackpad pinch (it arrives as ctrl+wheel and steps like the
  wheel), a screen reader.

## 12. Acceptance checklist

| Requirement                                                                                                                     | Status                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Repository matched the accepted R2 state before work                                                                            | PASS                                                                                                      |
| Drag to pan with click/drag threshold; a drag never activates                                                                   | PASS                                                                                                      |
| Pointer cancel and leaving the canvas handled safely                                                                            | PASS                                                                                                      |
| Wheel zoom centred at the pointer; page scroll prevented only over the office                                                   | PASS                                                                                                      |
| Pinch zoom about the fingers; no accidental tap; cancellation and orientation                                                   | PASS (emulated touch)                                                                                     |
| Camera limits: whole-step crisp zoom, office cannot be lost, state kept across sheets                                           | PASS                                                                                                      |
| Jump to employee via typed `GameHandle`, from the existing team list; smooth, quick, graceful failure                           | PASS                                                                                                      |
| No business state changes from camera operations                                                                                | PASS                                                                                                      |
| Recenter control                                                                                                                | PASS                                                                                                      |
| #22: controls not under side sheets; desktop/tablet/phone; keyboard and touch; labels; no z-index escalation                    | PARTIAL: fixed at desktop; at 768–1024 a side sheet leaves too little office, so controls are hidden (§4) |
| Responsive 390, 430, 768, 1024, desktop: no overflow, touch targets, gestures not conflicting outside the canvas, sheets scroll | PASS (emulated)                                                                                           |
| Office usable without the walk pad and with keyboard only                                                                       | PASS                                                                                                      |
| No large permanent control panel on mobile                                                                                      | PASS (nothing added; existing pad unchanged)                                                              |
| Gesture priority rules defined and tested                                                                                       | PASS (§2)                                                                                                 |
| Escape unchanged                                                                                                                | PASS                                                                                                      |
| No tap-to-walk or pathfinding                                                                                                   | PASS                                                                                                      |
| #20 investigated: display refresh and frame behaviour recorded; no cap change                                                   | PASS                                                                                                      |
| #20 manual 60 Hz / high-refresh check by eye                                                                                    | NOT DONE (no 60 Hz display; needs a person; stays open)                                                   |
| Performance vs R2: no meaningful regression                                                                                     | PASS (§8)                                                                                                 |
| Unit, typecheck, lint, format, build                                                                                            | PASS                                                                                                      |
| Full browser suite at least twice                                                                                               | PASS with one intermittent failure: 14/14, 13/14 (phase-2-6, #24, not R3 code), 14/14                     |
| Scope: no sidebar removal, dashboard, HUD, profile, delegation, onboarding, backend, #18, #19                                   | PASS                                                                                                      |
| Nothing committed, tagged, branched or pushed                                                                                   | PASS                                                                                                      |

## 13. Recommendation for R4

Proceed to R4 as the roadmap orders it. Suggested inclusions for your approval:

1. Side sheets at tablet widths (768–1279 px): narrower, or overlaying with the office dimmed, so the
   office stays usable beside them (closes the #22 note).
2. Keep the team list reachable while a side sheet is open on desktop (the inspector sits under the
   sheet today), or put "find a person" into the office's own HUD when R4 designs it.
3. Decide the direction pad's future now that it is optional: smaller, collapsible, or hidden behind a
   control.
4. Fix #23 (time sheet opening inside the page) before the next performance comparison.
5. Look into #24 (intermittent leaderless workforce in phase-2-6) as its own reliability task, outside
   the UI phases.
6. The 60 Hz check (#20) on a real display, with the new probe, whenever a person can look at it.
