# R4 report: office HUD, People, Needs you and navigation consolidation

Date 2026-12-06. Nothing was committed, tagged, branched or pushed (one accidental `git mv` staged a rename
during the work; it was unstaged at once, and the index is empty).

## 1. Starting point

| Item           | Found                                                                                                                                                                                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Branch, HEAD   | `master`, `0a8daed` (as reported)                                                                                                                                                                                                                        |
| Working tree   | 63 uncommitted paths: the Phase 0–R3 work as reported in `PHASE_R3_REPORT.md`; no stash                                                                                                                                                                  |
| Documents read | All nine requested (`UI_REDESIGN_AUDIT`, `UI_UX_BLUEPRINT`, `UI_DESIGN_SYSTEM_PROPOSAL`, `UI_PERFORMANCE_STRATEGY`, `UI_REDESIGN_ROADMAP`, `PHASE_R1_REPORT`, `PHASE_R1_1_REPORT`, `PHASE_R2_REPORT`, `PHASE_R3_REPORT`) and `OPEN_ISSUES`. None missing |

## 2. Files changed and why

| File                                                                                                                                                                                                            | Change                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/app/shell/Hud.tsx` (new)                                                                                                                                                                                   | The HUD row: Company menu, People, Work menu, Needs you                                                                                                       |
| `src/app/shell/HudPanel.tsx` (new)                                                                                                                                                                              | Shared disclosure for HUD panels (anchored to the row so it fits phones; Escape/outside click; focus in and back)                                             |
| `src/app/shell/PeoplePanel.tsx` (new)                                                                                                                                                                           | People: everyone with live status, search, "show in the office"                                                                                               |
| `src/app/shell/NeedsYou.tsx` (new)                                                                                                                                                                              | Needs you: decisions, failed work, blocked work, then updates (the old notifications panel's behaviour)                                                       |
| `src/app/shell/workLinks.ts` (new)                                                                                                                                                                              | The Work menu's pages                                                                                                                                         |
| `src/app/attention.ts`, `useAttention.ts` (new)                                                                                                                                                                 | What needs the founder, derived from records only                                                                                                             |
| `src/app/AppShell.tsx`                                                                                                                                                                                          | HUD row instead of sidebar, drawer and top bar; safe-area padding                                                                                             |
| `src/app/routes.tsx`, `navigation.ts`, `sheets.ts`                                                                                                                                                              | `/` is the office; `/dashboard` added; optional parent link for detail sheets (Project)                                                                       |
| `src/components/Sheet.tsx`, `src/app/shell/SheetHost.tsx`                                                                                                                                                       | Sheet header slot for the parent link                                                                                                                         |
| `src/features/approvals/ApprovalsPage.tsx`                                                                                                                                                                      | `?request=apr_…` brings that request into view and focuses it                                                                                                 |
| `src/features/office/OfficePage.tsx`, `OfficeCanvas.tsx`                                                                                                                                                        | Serves "show this person" requests (also while the office is starting); camera controls as a column in a narrow strip (#22); walk pad not shown in that strip |
| `src/game/scenes/OfficeScene.ts`                                                                                                                                                                                | A person jumped to stays centred when the visible area changes (found by the new browser test, §4)                                                            |
| `src/stores/uiStore.ts`, `preferencesStore.ts`, `src/services/preferences.ts`                                                                                                                                   | Focus request (IDs only); "seen" failed runs (per browser, never changes the run)                                                                             |
| `src/app/NotFoundPage.tsx`, `index.html`                                                                                                                                                                        | "Back to the office"; `viewport-fit=cover` for safe areas                                                                                                     |
| Removed: `Sidebar`, `SidebarNav`, `TeamPresence`, `TopBar`, `NotificationsMenu`, `WorkspaceMenu`, `ThemeToggle`, `AppNav`                                                                                       | Replaced (parity checklist); `AppNav` was already unused                                                                                                      |
| Tests: `App.test`, `shell.test`, `NeedsYou.test` (was `NotificationsMenu.test`), `attention.test` (new), `DashboardPage.test`, `ApprovalsPage.test`, `ProjectsPage.test`, `integration.test`, `OfficePage.test` | Old navigation steps rewritten through the HUD; new R4 tests (§11)                                                                                            |
| Scripts: `hud.mjs`, `hud-perf.mjs` (new); `run.mjs` (adds `hud`), `phase-1-7`, `phase-1-8`, `sheets`, `office-lifecycle`                                                                                        | Same checks through the HUD; `/` → `/dashboard` where the dashboard was meant                                                                                 |
| Docs: `R4_FEATURE_PARITY_CHECKLIST.md`, this report, `OPEN_ISSUES.md`, `screenshots/r4/`                                                                                                                        |                                                                                                                                                               |

## 3. The HUD

```
┌─────────────────────────────────────────────────────────────────────┐
│ [▣ My company ▾]                      [People] [Work ▾] [Needs you 2] │  ← one quiet row, outside the sheets
├─────────────────────────────────────────────────────────────────────┤
│  (Room)                                              [◎ − 2× +]      │
│                          the office                                  │  ← sheets open here, below the row
│  [walk pad]          hint                                            │
└─────────────────────────────────────────────────────────────────────┘
```

| Control       | Why it exists                                                                                                                                                                                                                                                                                                                                | Contains                                                                                  |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **Company**   | The fourth control. The sidebar's workspace menu carried the only trust signal about where data lives ("Saved locally" / "Not saved") plus Settings and Export; the theme switch had no other quick home. The blueprint's "Company" control. Not decorative: it is the only route to Settings and Export, and it answers "is my work saved?" | Name and save state; Settings; Export workspace; switch theme                             |
| **People**    | Find anyone without walking (R3's goal), now from any state                                                                                                                                                                                                                                                                                  | Everyone with live status and current task, search, "All employees and departments"       |
| **Work**      | The existing work pages, without a second sidebar                                                                                                                                                                                                                                                                                            | Dashboard, Projects, Tasks, Meetings, Workforce, Runs, Activity                           |
| **Needs you** | Make urgent work impossible to miss                                                                                                                                                                                                                                                                                                          | Decisions, failed work, blocked work (counted), then updates (notifications, not counted) |

Rationale. The blueprint drew the controls in the office's corners. That fails the brief's hardest rule: with a
full page open (office covered) or a side panel at tablet width (~130 px of office left), corner controls are
under the sheet. So the four controls sit in one row **above** the area where sheets open: always visible,
never covered, never over the office. The row is quiet (no band colour beyond the app canvas, muted text,
labels on every phone wider than 360 px, one amber count only when something needs action). It costs the same
48 px the top bar used, and the office gained the 240 px the sidebar took. "New work" from the blueprint is
R6; "Work" reaches the existing pages instead. No new design language: existing tokens, `DropdownMenu`, the
overlay stack.

Responsive: four controls at every width from 390 px; icon + label from 360 px; 44 px targets on touch
screens; the company name and save state show from 768 px (always in the menu and the accessible name).
Panels are anchored to the row and are `min(26rem, viewport − 1 rem)` wide, `max-height` capped by `100dvh`.
Safe areas: the row pads by `env(safe-area-inset-*)`; with an emulated 47 px top inset the controls start
at 49 px (Chrome's safe-area emulation; not a real notch).

## 4. People

- Choosing someone, from any state, opens their existing details and moves the camera to them (R3's jump).
  An open page gives way to the office (one navigation, so Back returns to it).
- Reachable while a side panel is open, at tablet and desktop widths: the panel opens above everything
  (R3's open issue). Tested at 768 and 1440 with the Department panel open: the person ends centred.
- A defect the browser test found: the jump was computed while the closing side panel still covered part
  of the view, so the person ended off-centre. The scene now keeps the person centred when the visible area
  changes, until the user moves the camera themselves.
- Opening, searching and closing the list never touches the camera (unit and browser tests).
- A person chosen while the office is still starting (deep link to a page, first visit) is shown as soon as
  it is ready, instead of "can't be shown".
- States: real data only. No employees: "No employees in this workspace" (no command creates employees, so
  no button is offered). No match: "No one matches …". The list needs no loading state (the workspace is
  loaded before the shell renders); if the office cannot start, details still open and the R3 notice says
  the person cannot be shown.
- Phones: one list, 56 px rows, 44 px search field, the panel scrolls itself (no nested scroll inside rows).

## 5. Needs you

Data sources (all persisted records, `src/app/attention.ts`):

| Group                     | Source                                                                                            | Leaves the list when                                                        | Counted                |
| ------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ---------------------- |
| Waiting for your decision | `approvals` with status `pending`, soonest expiry first                                           | Decided, cancelled, expired or stale (the record)                           | Yes                    |
| Failed work               | Runs `failed` or `timed_out` that no later run continues; failure label from `classifyRunFailure` | Continued; or "Mark as seen" (per-browser preference, the run is unchanged) | Yes                    |
| Blocked work              | Tasks with status `blocked`, with their reason                                                    | Unblocked (the record)                                                      | Yes                    |
| Updates                   | Notifications (not dismissed), newest first                                                       | Dismissed                                                                   | No (a dot when unread) |

Opening: a request goes to `/approvals?request=apr_…` (scrolled into view and focused); a failed run to
`/runs/:id`; a blocked task opens the existing task drawer over the current page; an update goes where the
old bell went. Deciding stays on the Approvals page with its confirmation (no approval from the tray).
Dismissing or reading updates calls the existing notification commands only; tests show the requests are
unchanged and still listed. Overdue and unassigned tasks are not counted (planning signals; they remain on
the Dashboard). Empty state: "Nothing needs you right now…", no celebration.

## 6. Parity

The full checklist with evidence is `docs/R4_FEATURE_PARITY_CHECKLIST.md`: 18 routes/URLs, 9 sidebar and
drawer features, 9 top-bar features, 13 dashboard items, 6 office and 5 global behaviours. Every row has a
working replacement and evidence. Gate: **passed**, with two recorded caveats:

1. From a **modal dialog** (task drawer, confirmations, forms) the HUD is behind the dialog: a pending request
   is one Escape and one click away. The old sidebar was equally behind it.
2. A page that was one sidebar click away is two now (open Work, choose).

## 7. Removed and retained

Removed: the desktop sidebar (and its collapse toggle), the navigation drawer and its menu button, the top
bar (breadcrumb, bell, theme toggle), the dashboard as landing page. Retained: the dashboard page itself
(`/dashboard`, unchanged), every route, every page and its actions, the office inspector, the walk pad, the
skip link. Nothing of the old navigation had to be kept as a fallback (§6); your preference to keep one
temporary element was not needed because no capability depended on it.

## 8. Screenshots

`docs/screenshots/r4/`: `r4-{390-portrait, 430-portrait, 390-landscape, 768, 820, 1024, 1280, 1440}` and
the same with `-panel` (Department side panel open), plus `r4-390-safe-area`. Dev build, dark theme, taken by
`hud.mjs` in the final suite run.

## 9. Keyboard and accessibility

| Check             | Result                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| Tab order         | Skip link → Company → People → Work → Needs you → office → camera buttons (browser)                      |
| Visible focus     | HUD buttons and rows have focus outlines (browser check on People)                                       |
| Escape            | Closes only the topmost layer: a HUD panel over a side panel closes first, then the side panel (browser) |
| Focus return      | To the HUD button after a panel closes; to Work after a page opened from it closes (browser, unit)       |
| Names             | Icon-only states keep accessible names; Needs you says how many items and unread updates                 |
| Touch targets     | 44 px on touch screens at 390–820 (browser); 36 px with a mouse                                          |
| Typing in a field | Typing "wasd" in the People search does not move the founder (browser)                                   |
| Pointer ownership | Sheets and HUD sit outside the canvas; R3 tests (wheel/drag over sheets) pass                            |
| Not office-only   | Every action is reachable through lists and pages (parity checklist)                                     |

Limitations: no screen reader was run; no real phone, Safari or Firefox was tested (Chrome emulation only);
the HUD has no "you are here" marker (the open page's label and heading say it).

## 10. Performance against R3

Production builds, medians of 3 (`perf:office`), same machine. The first R4 batch read higher on the phone
path than R3's recorded batch, so both builds were then measured **alternately in the same session**
(2 × 2 runs each), which is the fair comparison:

| Metric (same-session A/B)          | R3 build (4 runs)           | R4 build (4 runs)           |
| ---------------------------------- | --------------------------- | --------------------------- |
| Phone 4× idle busy                 | 25.3 / 25.8 / 28.9 / 30.3 % | 25.0 / 24.1 / 26.4 / 26.4 % |
| Phone 4× walking busy              | 32.8 / 32.7 / 35.7 / 40.8 % | 31.0 / 31.3 / 32.6 / 34.0 % |
| Desktop idle / walking busy        | 5.7–7.6 / 6.4–8.6 %         | 5.5–6.7 / 6.1–7.1 %         |
| Longest load task, desktop         | 234–327 ms                  | 188–247 ms                  |
| Longest load task, phone throttled | 834–1007 ms                 | 751–941 ms                  |
| Office usable, desktop             | 741–884 ms                  | 610–736 ms                  |
| Textures, desktop                  | 25.2 MB                     | **30.6 MB**                 |

No regression in CPU or load; the machine was busier today than on R3's day (R3's own build measured 3–8
points higher today on the phone path). Textures grew on desktop because the office canvas is wider without
the 240 px sidebar (its render target is larger; phone textures unchanged at 12.0 MB). Not claimed as an
improvement either: the spreads overlap.

From the standard batch (R4, medians of 3; R3's recorded values in brackets): deep link to a full page 230 ms
desktop (230), 2.33 s throttled (2.34); under a full page 0 frames/s (0), busy 1.8% (1.6); 10 page cycles
leave 0 contexts, listeners, canvases, DOM nodes (0). Main bundle 273.3 KB gzip (271.7), game chunk 333.0 KB.

HUD (`hud-perf.mjs`, production build, 3 runs):

| Metric                                            | Desktop                          | Phone 390 px, 4× CPU                            |
| ------------------------------------------------- | -------------------------------- | ----------------------------------------------- |
| Open, click → painted (People / Needs you / Work) | 6.2 / 4.4 / 5.7 ms               | 26.8 / 19.8 / 13.7 ms                           |
| Close, Escape → painted                           | 6.1 / 6.7 / 5.4 ms               | 16.5 / 14.1 / 8.0 ms                            |
| Busy, office idle                                 | 5.5% (5.4–5.5)                   | 24.7% (21.9–25.3)                               |
| Busy with People open                             | 5.6% (5.5–5.8)                   | 26.5% (23.3–26.9), +1.4–1.8 points in every run |
| Busy with Needs you open                          | 5.3% (5.3–5.6)                   | 24.5% (23.5–31.4)                               |
| 20 open/close cycles of every panel               | 0 listeners, 0 nodes, 0 contexts | 0, 0, 0                                         |

No new timers, polling or animation loops: the panels subscribe to stores only while open; the Needs you
count derives from store selectors. With a panel open over a full page the office draws no frames
(browser check). The frame cap is unchanged; frame pacing (72/s even at 144 Hz) is the same as R3.

## 11. Tests and checks

**Unit:** 1,212 passed, 6 skipped (`npm run check`: typecheck, lint with 0 warnings, Prettier, Vitest).
New or rewritten for R4: `attention.test.ts` (6), `App.test.tsx` (HUD reaches every page the sidebar
listed, the office as home, parent link, panel focus/Escape, one panel at a time, theme, company menu,
not found), `shell.test.tsx` (People from the office, a full page and a side panel; camera untouched;
person chosen before the office starts; Needs you counts records; one click to a request from the office,
a full page with the office paused, a side panel, another route and the People list; dismissing updates
changes no request; blocked task opens its drawer), `OfficePage.test.tsx` (#22 column), and the
sidebar/bell/breadcrumb steps of `NeedsYou`, `DashboardPage`, `ApprovalsPage`, `ProjectsPage` and
`integration` tests rewritten through the HUD (same assertions on the capability).

**Browser (`hud.mjs`, 35 checks):** layout at the 8 required viewports with and without a side panel (16);
#22 column usable at 768; Needs you from 6 states; People beside a side panel at 768 and 1440; camera
unchanged by every HUD control; tab order; focus ring; Escape stacking with focus return and typing safety;
Work by keyboard; no frames behind a full page with a panel open; dismissing changes no request; safe area;
no console errors.

**Full browser suite (`npm run test:browser`, 15 scripts), three runs:**

| Run | Result    | Failures                                                                                                                                                                                                                                                                                      |
| --- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **13/15** | `phase-2-3` stopped after 7 checks: Chrome could not fetch `/src/commands/index.ts` from that script's dev server ("Failed to fetch dynamically imported module"). `camera` stopped after 20 checks: a DevTools call at the 768 px step never returned (Node exit 13). Neither printed a FAIL |
| 2   | **15/15** | —                                                                                                                                                                                                                                                                                             |
| 3   | **15/15** | —                                                                                                                                                                                                                                                                                             |

Both failing scripts were then run three more times each: 3/3 passed. Each failed once in six runs during
R4. Both failures are in the test harness (a module fetch from the dev server; a DevTools call that never
answered) rather than an assertion about the app, but they were not investigated further and are recorded
as intermittent. `hud` (new) passed 3/3 in the suite. #24 (`phase-2-6`) did not recur in R4 (3/3).

**Production build:** passes (from PowerShell; see the drive-letter note in R3).

## 12. Open issues

- **#20** 60 Hz smoothness by eye: still open; no 60 Hz display here, and no claim is made.
- **#22** controls at tablet widths beside a side panel: **resolved** (a usable one-button-wide column at
  768–1023 px; the row elsewhere). Closed in `OPEN_ISSUES.md`.
- **People under a side panel** (R3 limitation): resolved by the People panel.
- **#24** leaderless workforce flake: untouched (excluded from R4; your decision: its own reliability
  investigation).
- **#18, #19**: untouched.
- **#25 (new, minor):** the task drawer is modal, so the HUD is one Escape away from it (§6). The People panel adds
  about 1.5 points of main-thread time on the 4× phone path while open.
- **Real devices:** none tested.

## 13. Acceptance

| Criterion                                                                                                                                                           | Status                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Repository state verified first                                                                                                                                     | PASS                                                                                                |
| Parity inventory complete before removal (`R4_FEATURE_PARITY_CHECKLIST.md`)                                                                                         | PASS                                                                                                |
| Office is the home screen and visually dominant; HUD quiet, no permanent sidebar                                                                                    | PASS                                                                                                |
| Four controls; fourth justified by a real need                                                                                                                      | PASS (Company: save state, Settings, Export, theme)                                                 |
| Existing tokens; light and dark                                                                                                                                     | PASS (tokens only; light theme checked by eye on phase-1-7's light screenshots; the R4 set is dark) |
| HUD never covers employees, office interactions or camera controls                                                                                                  | PASS (outside the office)                                                                           |
| Safe areas                                                                                                                                                          | PASS (emulated insets only)                                                                         |
| No overlaps or inaccessible controls at 390/430/390-landscape/768/820/1024/1280/1440, with and without a side panel                                                 | PASS                                                                                                |
| People: find anyone without walking; reachable over a side panel; R3 jump; details; camera kept; real-data states; phone-friendly                                   | PASS                                                                                                |
| Needs you: real records, actionable first, opens the exact record, dismissal mutates nothing, meetings/panels never hide approvals, calm empty state, commands only | PASS                                                                                                |
| Pending approval within one click from any state                                                                                                                    | PARTIAL: all states tested except modal dialogs, which need one Escape first (as before R4)         |
| Required approval-visibility tests (full page, side panel, People, other route, paused office)                                                                      | PASS                                                                                                |
| Work access and dashboard information preserved                                                                                                                     | PASS                                                                                                |
| #22 at tablet widths with a visible touch alternative                                                                                                               | PASS                                                                                                |
| People list under side panel                                                                                                                                        | PASS                                                                                                |
| #20                                                                                                                                                                 | NOT DONE (open; needs a real 60 Hz display and a person)                                            |
| Walk pad evaluated, kept as secondary                                                                                                                               | PASS (§14)                                                                                          |
| Keyboard, focus, Escape, labels, targets, typing safety, pointer ownership                                                                                          | PASS (no screen reader run)                                                                         |
| Performance vs R3: no regression; zero frames behind a full page; no unbounded loops                                                                                | PASS (desktop textures +5.4 MB from the wider canvas)                                               |
| Unit, typecheck, lint, format, build                                                                                                                                | PASS                                                                                                |
| Full browser suite three times, failures reported                                                                                                                   | PASS with intermittent failures reported: 13/15, 15/15, 15/15 (§11)                                 |
| Sidebar, top bar, dashboard landing retired only after the gate                                                                                                     | PASS                                                                                                |
| Out of scope respected (profile, delegation, monitoring, onboarding, backend, #18, #19, #24, tap-to-walk)                                                           | PASS                                                                                                |
| Nothing committed, tagged, branched or pushed                                                                                                                       | PASS                                                                                                |

## 14. Walk pad

Kept, unchanged, as a secondary control (your preference). Findings: it is no longer needed to find or
inspect anyone (People, tap, drag, pinch); keyboard walking still works; it takes 140 × 140 px, about 10% of
the office area on a 390 × 844 phone; it does not conflict with gestures (it is a DOM layer; drags on it never
reach the canvas) or with the HUD (which is outside the office). One change: it is not drawn in the narrow
strip beside a side panel at tablet widths, where it was cut off. Removal or collapse should wait for real
device use.

## 15. Recommendation for R5

Proceed to R5 (employee card and profile). R4 gives it its entry points: People and the office both open a
person's details, and the inspector is the natural place for the R5 card. Suggested inclusions, for your
approval: make the task drawer non-modal (or let the HUD stay usable above it) so the one-click rule holds
everywhere; consider a "you are here" cue in the HUD; and run the #20 check and a first real-phone session
before R9 so device findings can shape R5–R8.
