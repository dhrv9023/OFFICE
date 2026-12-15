# R2 report: persistent office and sheet routing

Date 2026-12-06. Base: `master` at `0a8daed` plus the uncommitted Phase 0, R1 and R1.1 work, which
matched the accepted reports (verified before any change). Nothing was committed, tagged, branched or
pushed. Structural phase only: no visual redesign, sidebar, top bar and dashboard landing page kept.

## 1. Architecture before and after

|                                   | Before                                                                                  | After                                                                                                         |
| --------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Main area                         | One routed page at a time; `/office` mounted the office, every other route unmounted it | The office is mounted in the shell (`OfficeHost`); the routed page is drawn above it in a sheet (`SheetHost`) |
| Phaser game                       | Created on each visit to `/office`, destroyed on leaving                                | Created the first time the office is visible, then kept for the session                                       |
| Founder position, zoom, selection | Lost on every navigation                                                                | Kept                                                                                                          |
| Office under another page         | Not running                                                                             | Paused (no drawing) and `inert` under a full sheet; live beside a side sheet                                  |
| Escape                            | Each overlay hook listened for itself                                                   | One stack: only the topmost layer closes, overlays above sheets                                               |
| Scroll lock                       | Each modal saved and restored `body.style.overflow`                                     | Counted, so overlays may close in any order                                                                   |

```
AppShell
├─ Sidebar, TopBar, SaveStatusBanner        (unchanged)
└─ <main>
   ├─ OfficeHost   persistent; mounted once first visible; ErrorBoundary; inert when covered
   │   └─ OfficePage (canvas + inspector), props: paused, coverLeft, current
   └─ SheetHost    reads the route's handle; SideSheet | FullSheet | nothing (/office)
       └─ ErrorBoundary (per route) └─ <Outlet/>
TaskDetailsDrawer, BlockTaskDialog, Toaster  (unchanged, above everything)
```

Each route declares its presentation in a React Router `handle` (`sheet(kind, label)`); `AppShell` reads
the deepest match with `useMatches()`.

## 2. Route-to-sheet mapping

| Route                                | Sheet                                   | Office  |
| ------------------------------------ | --------------------------------------- | ------- |
| `/` Dashboard (landing page, kept)   | Full                                    | Covered |
| `/office`                            | None                                    | Shown   |
| `/workforce`                         | Full                                    | Covered |
| `/workforce/departments/:id`         | Side                                    | Beside  |
| `/workforce/plans/:id` (incl. `new`) | Full ("Business objective")             | Covered |
| `/employees`                         | Full                                    | Covered |
| `/approvals`                         | Side                                    | Beside  |
| `/runs`, `/runs/:id`                 | Full                                    | Covered |
| `/projects`, `/projects/:id`         | Full                                    | Covered |
| `/tasks`                             | Full                                    | Covered |
| `/meetings`                          | Full                                    | Covered |
| `/activity`                          | Full                                    | Covered |
| `/settings`                          | Full                                    | Covered |
| `*` Not found                        | Full                                    | Covered |
| `?task=…` on any route               | Task drawer above the sheet (unchanged) |         |

Side sheets are 640 px (full width below 640 px, where the office then counts as covered). URLs, page
content and query parameters are unchanged.

**Why only two side sheets.** Pages pick their layout from the viewport width, not from the width of
the panel they are in, so a desktop-width page in a 640 px panel can overflow. Measured: Employees
overflowed by 17 px at 1440; Approvals and Department fit at 390, 820, 1024, 1280, 1440 and 1920. Making
pages container-aware would be visual work, so Employees is a full sheet (OPEN_ISSUES #21).

## 3. Files changed in R2

| File                                                                            | Change                                                                                                                |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `src/app/AppShell.tsx`                                                          | Main area holds `OfficeHost` and `SheetHost`; reads the route's presentation                                          |
| `src/app/routes.tsx`                                                            | A `handle` per route; `/office` renders `OfficeRoute` (nothing)                                                       |
| `src/app/sheets.ts`                                                             | **New.** Route presentation type, office mode, "side sheet beside the office" media query                             |
| `src/app/shell/OfficeHost.tsx`                                                  | **New.** Persistent office, deferred first mount, own error boundary, `inert` when covered                            |
| `src/app/shell/SheetHost.tsx`                                                   | **New.** Sheet per route, per-route error boundary, focus in and out, side-sheet edge                                 |
| `src/app/shell/OfficeRoute.tsx`                                                 | **New.** Empty element for `/office`                                                                                  |
| `src/components/Sheet.tsx`                                                      | **New.** `SideSheet`, `FullSheet`                                                                                     |
| `src/components/overlay.ts`                                                     | Escape stack (`useEscapeLayer`), counted `lockBodyScroll`; `useModalFocus` and `useDismiss` use both                  |
| `src/game/createGame.ts`                                                        | `setPaused`, `setViewportInset`; resume without a time jump; wake before destroy; game id in the dev-only debug state |
| `src/game/scenes/OfficeScene.ts`                                                | Camera follow offset for the inset; inset and camera in debug state                                                   |
| `src/features/office/OfficeCanvas.tsx`                                          | Props `paused`, `coverLeft`; office-unavailable copy; dev-only `__projectHqOfficeRemount` (tests the real teardown)   |
| `src/features/office/OfficePage.tsx`                                            | Props `paused`, `coverLeft`, `current` (its heading only when it is the page)                                         |
| `src/app/shell/shell.test.tsx`                                                  | **New.** 8 tests                                                                                                      |
| `src/components/overlay.test.ts`                                                | **New.** 5 tests                                                                                                      |
| `OfficePage.test.tsx`, `agents.test.tsx`, `runs.test.tsx`, `workforce.test.tsx` | Fake game handles gain the two new methods (no assertion changed)                                                     |
| `scripts/browser/sheets.mjs`                                                    | **New.** 20 checks                                                                                                    |
| `scripts/browser/office-lifecycle.mjs`                                          | Rewritten for the persistent office (§9 mapping)                                                                      |
| `scripts/browser/perf.mjs`                                                      | Deep-link load, office covered, sheet open time; lifecycle baseline after the first start                             |
| `scripts/browser/run.mjs`                                                       | Runs `sheets`                                                                                                         |
| `docs/screenshots/r2/*`, `docs/OPEN_ISSUES.md`, this report                     | Documentation                                                                                                         |

Not touched: database, server, domain, commands, runtime, workforce leadership, save conflicts, run
locks, page contents and styles (apart from the new sheet primitives and one error message).

## 4. Game lifecycle and loading

- **Deferred first start.** `OfficeHost` mounts the office (and so imports Phaser and starts the game)
  the first time it is visible: on `/office`, or beside a side sheet. A deep link to a full sheet renders
  that page without downloading the game code. The landing page (`/`, a full sheet) therefore loads as
  before.
- **Then persistent.** After the first start the office stays mounted for the session; navigating never
  recreates it. Verified: the same game id across 30 sheet cycles and through back/forward.
- **Real teardown** happens only when the shell itself unmounts (route-level error, page unload) or on
  "Try again" after a failure; both use the R1.1 cleanup.
- **Trade-off.** The first visit to the office after a full-sheet deep link pays the office start then
  (about 0.6 s on this machine, 5.2 s with 4× CPU and a slow network) instead of at page load. Not
  prefetched in the background: that would spend the data and CPU on visitors who never open the office.

## 5. Focus, keyboard and scroll

| Behaviour                                                     | Implementation                                                                                                                                                                       |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Opening a page from inside the app moves focus into its sheet | `SheetHost` focuses the sheet panel on every in-app route change                                                                                                                     |
| A fresh page load leaves focus at the top (skip link first)   | Focus is left alone until the first in-app navigation (found by phase-1-7: see §9)                                                                                                   |
| Closing returns focus to what opened it                       | The last focused element outside the sheet is remembered; restored if still connected and not inert, else the office                                                                 |
| Escape closes the topmost layer only                          | One document listener, layers ranked overlay > sheet, then most recent; one dismissal per key press                                                                                  |
| Escape typed in a form field does not close a page            | Sheets ignore Escape from inputs, textareas, selects and editable content (dialogs still close)                                                                                      |
| Tab inside sheets                                             | Sheets are page regions, not modal: the sidebar and top bar stay reachable. The office is `inert` under a full sheet, so Tab never reaches it. Dialogs above sheets still trap focus |
| Keyboard control of the office under a full sheet             | Impossible: `inert` prevents focus, and the office's keys are bound to its focused frame                                                                                             |
| Body scroll lock                                              | Counted lock; sheets scroll internally (`overscroll-contain`)                                                                                                                        |
| Semantics                                                     | Side sheet: `role="dialog"`, `aria-modal="false"`, labelled. Full sheet: `role="region"`, labelled. Close button "Close {page}". One visible `h1` at a time                          |

## 6. Pause and resume

- `GameHandle.setPaused(true)` stops Phaser's render loop (`loop.sleep()`): no animation frames, no
  drawing. `setPaused(false)` resets the frame clock and wakes the loop, so movement and tweens do not
  jump. Idempotent; a request before boot is applied right after Phaser starts; ignored after destroy.
  Phaser's own tab-visibility handling never restarts a slept loop.
- A paused game is woken before it is destroyed, because Phaser tears games down on its next loop step.
- Paused when the office is covered: under any full sheet, and under a side sheet below 640 px.
- **Not paused by this:** agent runs, the workforce leader, notifications, saving. They do not run in
  the office. Verified: a run started under a full sheet completed while the office stayed paused.
- `setViewportInset(px)` shifts the camera's follow offset by half the covered width (at the current
  zoom), so the founder stays in the visible part beside a side sheet (1440 px: 288 px covered).

## 7. Error isolation

| Failure                                         | Result (tested)                                                                                                                                                                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A page throws while rendering                   | Its sheet shows "This page hit a problem"; the office and the shell stay; the next route renders normally (the boundary is keyed by route). Unit test, full and side sheet                                    |
| The office throws while rendering               | The office's own boundary shows "The office view crashed"; pages unaffected (existing boundary, now in the host)                                                                                              |
| The game cannot start (module or WebGL failure) | "The office couldn't be displayed" with the team list beside it and a note that every page still works; pages open normally; "Try again" starts exactly one game. Unit test and browser test (module blocked) |
| Recovery                                        | Never creates a second game: retry destroys before it creates (one canvas measured after recovery)                                                                                                            |

## 8. Performance against R1.1

Production build, `perf:office`, medians of 3 runs, same machine (Ryzen 5 8645HS, Radeon 760M,
Chrome 158 headless, ~144 Hz).

| Metric                                                                 | R1.1                   | R2                                                            |
| ---------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------- |
| Office usable, desktop                                                 | 640 ms                 | 575 ms                                                        |
| Office usable, 4× CPU + slow network                                   | 5.25 s                 | 5.25 s                                                        |
| Longest load task, desktop / throttled                                 | 171 / 623 ms           | 156 / 649 ms                                                  |
| **Deep link to a full sheet: page shown**, desktop / throttled         | n/a                    | 231 ms / 2.35 s; game code not downloaded; 323 KB transferred |
| Textures, desktop / phone                                              | 25.2 / 12.0 MB         | 25.2 / 12.0 MB                                                |
| Idle busy, desktop                                                     | 5.6%                   | 5.2%                                                          |
| Walking busy, desktop                                                  | 6.9%                   | 6.2%                                                          |
| Idle busy, phone viewport 4× CPU                                       | 19.6% (18.5–20.2)      | 21.6% (21.4–22.9)                                             |
| Walking busy, phone 4× CPU                                             | 26.8%                  | 27.7%                                                         |
| **Office under a full sheet**: frames drawn, busy (desktop / phone 4×) | n/a                    | 0 / s, 1.4% / 7.0%                                            |
| After closing the sheet                                                | n/a                    | 72 frames/s, 5.1%                                             |
| Sheet open time (desktop / phone 4×)                                   | n/a (full page change) | 16 / 122 ms                                                   |
| 10 sheet cycles: contexts, listeners, canvases, DOM nodes              | 0, 0, +55, +55         | 0, 0, 0, 0                                                    |
| Main bundle (gzip)                                                     | 268 KB                 | 271 KB                                                        |

Phone idle is about 2 points higher than R1.1's batch. R1's own batches differed by more (21.9–27.4%),
so it may be noise, but it was not investigated further; it remains under the 25% budget on this
high-refresh path only (the 60 Hz caveat from R1 still applies).

Browser lifecycle (dev build, `office-lifecycle.mjs`): 30 sheet cycles keep one game, 18 of 18 full sheets
paused it, 12 of 12 side sheets left it running, the founder's position was unchanged, and contexts,
`window`/`document`/`body` listeners, all JS listeners and Phaser's texture camera were back to the baseline,
with no growth between cycle 15 and 30. 30 real teardowns and 15 during startup retain nothing.

The probe stays honest: the lifecycle baseline is taken after the office's first start and one warm-up
round (it would otherwise count the one live game, or React's hold on the last page it rendered, as
retention), and the R1.1 fix for its own texture tracker is kept. No physical device was tested.

## 9. Tests

**Unit:** 1,175 passed, 6 skipped (13 new). `shell.test.tsx`:

- one game across navigation, paused under a full sheet and resumed;
- no game for a full-sheet deep link until the office is shown;
- every route in its sheet with its name;
- focus into the sheet and back to the navigation link;
- Escape: closes the sheet, not while typing, and a dialog above closes first (with scroll lock and
  release);
- the sidebar above every sheet;
- a crashing page isolated, in a side and a full sheet;
- a failing office with pages still working.

`overlay.test.ts`: topmost-only Escape, overlays above sheets, the editable-field exception, listener
removal, and the counted scroll lock.

**Browser:** `sheets.mjs` (20 checks):

- a fresh load of all 14 routes in their sheets, with timings, and full sheets not loading the game;
- the skip link first on a fresh load;
- back/forward across six steps with focus and the same game;
- one visible `h1`;
- focus moving into a sheet from the navigation, then back;
- real Escape with a dialog above, and from a textarea;
- scroll lock and release;
- 80 Tab and Shift+Tab presses never reaching the office;
- an agent run completing while paused, and resume afterwards;
- the phone navigation drawer;
- the game module blocked, then "Try again" starting one game.

**Full `npm run test:browser`:** 13 of 13 scripts, twice. Extra runs: `office-lifecycle` 3 of 3 and
`sheets` 3 of 3. Before the fix in §5, phase-1-7 caught one real defect: a fresh load moved focus into
the sheet, so the skip link was no longer the first Tab stop. That is fixed, and `sheets.mjs` now checks
it.

**Assertion mapping (nothing deleted for being red):**

| Old check (office-lifecycle, R1.1)                                   | Why it changed                                    | Replacement                                                                                            |
| -------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| "each of the 30 mounts created its own game" (via navigation)        | Navigation no longer destroys the game, by design | "30 sheet cycles: one game throughout"; real teardowns through the dev seam, "each created a new game" |
| "the debug handle of a destroyed game is removed when leaving"       | Leaving the office no longer destroys it          | Each teardown yields a new game id; handle ownership unchanged in code                                 |
| "window.onblur/onfocus not left set by a destroyed game"             | A live game now always owns them                  | Listener counts back to the live baseline after 30 + 15 teardowns                                      |
| "texture camera holds no destroyed game" (empty)                     | The live game legitimately uses it                | "holds only the live game's objects" (render list ≤ baseline)                                          |
| `sheets.mjs` first draft: "focus is in the sheet after a fresh load" | Wrong for accessibility (phase-1-7)               | "the first Tab stop is still the skip link"                                                            |

## 10. Screenshots

`docs/screenshots/r2/`: `1440-`, `820-`, `390-` × `office`, `side-sheet-approvals`, `full-sheet-projects`
(dev build, dark theme). No horizontal overflow at any of them.

## 11. Remaining limitations

1. **Side sheets are limited to pages that fit** (#21). Pages are not container-aware.
2. **Office controls under a side sheet** (#22): the zoom buttons are covered at desktop widths;
   keyboard zoom still works.
3. **First office start after a full-sheet deep link** happens on first visit, not at load (§4).
4. **Phone idle +2 points** versus R1.1's batch, unexplained (§8).
5. **Persistence ends at unload.** The office survives in-app navigation only; a reload or a new tab
   starts it again.
6. **Manual walking-smoothness check** (#20) at 60 Hz and on a high-refresh display: still outstanding.
   Not blocking; kept open as a performance validation item.
7. Unchanged and not addressed: #18 (simultaneous-write conflicts) and #19 (tab frozen while executing
   a run).
8. Viewport emulation only; no physical phones or tablets; Chrome only.

## 12. Acceptance checklist

| Requirement                                                                              | Status                                                    |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Repository matched the accepted reports before work                                      | PASS                                                      |
| Office mounted at most once per session; no game recreation on navigation                | PASS                                                      |
| Pages render as sheets above the office                                                  | PASS                                                      |
| Founder position and office state survive navigation                                     | PASS                                                      |
| Existing routes and direct URLs work; meaning unchanged                                  | PASS                                                      |
| Browser back and forward                                                                 | PASS                                                      |
| Reload of a deep link opens the right sheet                                              | PASS                                                      |
| Phaser not loaded before the shell; no long blank screen for deep links                  | PASS (231 ms; game code not downloaded)                   |
| SideSheet: responsive, internal scroll, close, keeps the office, focus, mobile           | PASS                                                      |
| FullSheet: covers, pauses, resumes, office stays mounted                                 | PASS                                                      |
| Agent and workforce processing never paused by rendering                                 | PASS                                                      |
| `GameHandle`: pause/resume, camera inset, safe before init and after destroy, idempotent | PASS                                                      |
| Phaser independent of stores, commands and IndexedDB; typed bridge kept                  | PASS (lint layer rules pass)                              |
| All listed routes migrated; sidebar, top bar, dashboard kept                             | PASS                                                      |
| Focus into sheets and back to the trigger                                                | PASS                                                      |
| Tab stays out of the office under a full sheet; sheets non-modal by design               | PASS                                                      |
| Escape closes the topmost dismissible layer only                                         | PASS                                                      |
| Body scroll lock and release, nested dialogs                                             | PASS                                                      |
| Back/forward keeps focus usable                                                          | PASS                                                      |
| Screen-reader labels and semantics                                                       | PASS (labels and roles checked; no screen reader was run) |
| Office failure leaves pages usable; non-canvas access to the team                        | PASS                                                      |
| Page failure leaves the office alive; no second game on recovery                         | PASS                                                      |
| 30 sheet cycles: zero extra contexts; no accumulating listeners                          | PASS                                                      |
| Same game across navigation; no duplicates                                               | PASS                                                      |
| No meaningful regression vs R1.1                                                         | PASS, with the phone idle note (§8)                       |
| No continuous rendering under a full sheet                                               | PASS (0 frames)                                           |
| Unit, typecheck, lint, format, build                                                     | PASS                                                      |
| Full browser suite, repeated                                                             | PASS (13/13 twice)                                        |
| Manual 60 Hz / high-refresh walking check                                                | NOT DONE (open, non-blocking)                             |
| Scope: no redesign, no sidebar removal, no #18/#19 changes                               | PASS                                                      |

## 13. Recommendation for R3

Proceed to R3 (camera and pointer input: drag to pan, wheel and pinch zoom, camera to a person, recentre),
as the roadmap orders it. R2 gives it what it needs: the persistent game, `setViewportInset` for the
side-sheet case, and pause semantics that pointer input must respect. Suggested additions to R3's scope,
for your approval: move the office's on-canvas controls out from under side sheets (#22), and do the
manual frame-cap check (#20) on real displays, since R3 changes how the camera moves.
