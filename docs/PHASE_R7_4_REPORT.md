# Phase R7.4: off-screen attention indicators

Date: 2026-12-13. Branch `master` on `0a8daed`, uncommitted.

## 1. Verdict

**PASS.** All gates pass, and the full browser suite passed three times in a row on the final source.

Two things to know before accepting:

- **Panning costs more CPU** while people who need you are off screen (section 17).
- **Nothing was tested on a real device.** All phone and tablet results are emulated.

While building R7.4 the browser checks found three real bugs in it. All three are fixed (section 14).

## 2. Git baseline and final state

|                               | Before              | After |
| ----------------------------- | ------------------- | ----- |
| Branch, commit                | `master`, `0a8daed` | same  |
| Paths in `git status --short` | 163                 | 181   |
| Staged, stashes               | 0, 0                | 0, 0  |

The 18 added paths in that table are all R7.4 code and test files. This report and `docs/screenshots/r7-4/`,
written afterwards, make it 183. Earlier uncommitted work is preserved. Nothing was staged, committed, stashed or
pushed.

## 3. Expiry: root cause

The office page worked out what each person was doing only when a record changed. An approval expiring changes
no record, so nothing re-rendered until the runtime's minute sweep.

## 4. Expiry: reproduced in a real browser

Yes, before the fix, in Chrome: the hourglass stayed for 58.7 s while People said "Available".

## 5. Expiry: fix

The office's render loop notices that the view it was given has passed its `validUntil` and reports it once
(`view.expired`). Subscribers derive again. No timer, no polling and no record written.

After the fix, the button, the hourglass, the People list and the badge change within 0.4 s. The record is
still `pending`, which shows the change did not come from the sweep.

The R7.3 report said all surfaces agree. That was not true at expiry.

## 6. Bridge contract and coordinates

| Item         | Rule                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------ |
| App to scene | `trackMarkers(employeeIds)`: whose markers to report                                                   |
| Scene to app | `markers.moved`: revision, canvas size, uncovered right edge, one rectangle per marker                 |
| Coordinates  | Canvas logical pixels after scroll and zoom. The overlay maps them through the canvas element's box    |
| Cadence      | On the scene's render event. A moving camera at most every 100 ms; zoom, size, cover or people at once |
| Still camera | Nothing is reported                                                                                    |
| Old scenes   | The feed is cleared when a game goes                                                                   |

Phaser reports geometry only. It does not read the stores or IndexedDB, and there is no new Phaser layer.

## 7. Geometry

A person has a button when any part of their status marker is outside the uncovered canvas. A 0.5 px tolerance
absorbs rounding. Checked with a marker cut at each of the four edges: partly cut shows a button, whole does
not.

## 8. Crowding and capacity

- Only `failed`, `waiting_for_approval` and `blocked`, in that order, then by name.
- Each button starts where the line towards the person meets the edge, then takes the nearest free place. It
  touches no control and no other button (8 px).
- At most 6 buttons. Anyone without a place goes into one "+N" button, which gets its place first.
- The arrow is computed from where the button ended up.

The real office holds 5 people, all shown at once. On 360 × 640 with very long names: 2 buttons and "+3".
Larger numbers (24 and 100 synthetic people) are proven in layout tests only.

## 9. Overlay architecture

React HTML buttons over the canvas. Marker reports go to a small feed that only the overlay subscribes to, so
the office page and shell do not re-render while the camera moves. The overlay measures the canvas and the
controls over it when one appears, goes or resizes, never per frame.

## 10. Accessibility

- State icon plus first name plus arrow, never colour alone. Two people with the same first name get full names.
- Accessible name: name, role, reason, "Show in the office".
- Tab reaches each button with a visible focus ring; Enter and Space work.
- If a focused button disappears, focus goes to the office, not the page.
- 44 px high on touch screens, 32 px with a mouse.
- With reduced motion, buttons do not glide and the camera moves at once.

## 11. Phone card

With the employee card open at the bottom, all buttons are hidden and no approval, task, run, notification or
"seen" mark changes. Closing it brings back the correct ones. With the card at the side (844 px wide), the
buttons stay in the remaining space.

## 12. Selection

Choosing a button does exactly what choosing the person in People does. Both now use one function
(`useShowInOffice`), taken out of the People panel unchanged.

A drag that starts and ends on the same button chooses nobody.

## 13. Files changed, and why

**New**

| File                                         | Why                                                                |
| -------------------------------------------- | ------------------------------------------------------------------ |
| `src/features/common/expirySignal.ts`        | Expiry nudge                                                       |
| `src/game/world/validity.ts`                 | Whether the shown view has expired                                 |
| `src/bridge/markerGeometry.ts`               | Marker contract and visibility rule                                |
| `src/game/world/markers.ts`                  | World to canvas, and the reporting cadence                         |
| `src/features/office/markerFeed.ts`          | Latest report, for the overlay only                                |
| `src/features/office/attentionPeople.ts`     | Who needs the founder                                              |
| `src/features/office/attentionLayout.ts`     | Placement and "+N"                                                 |
| `src/features/office/OffscreenAttention.tsx` | The buttons                                                        |
| `src/app/useShowInOffice.ts`                 | Shared with People                                                 |
| `scripts/browser/offscreen.mjs`              | 30 browser checks                                                  |
| 8 test files                                 | Expiry, geometry, markers, validity, layout, people, feed, overlay |

**Edited**

| File                                                                                              | Why                                                      |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `src/bridge/officeViewModel.ts`                                                                   | `validUntil`; view derivation moved here                 |
| `src/bridge/gameEvents.ts`                                                                        | Two events                                               |
| `src/features/common/workforceActivity.ts`, `useWorkforceActivity.ts`, `src/app/useAttention.ts`  | Re-derive on expiry                                      |
| `src/game/scenes/OfficeScene.ts`, `src/game/entities/EmployeeSprite.ts`, `src/game/createGame.ts` | Report markers and expiry; remove the old canvas at once |
| `src/features/office/OfficeCanvas.tsx`, `OfficePage.tsx`                                          | Mount the overlay; restart fix                           |
| `src/app/shell/PeoplePanel.tsx`                                                                   | Use the shared function                                  |
| `scripts/browser/run.mjs`                                                                         | Register the new script                                  |

## 14. Test results

Final source, unchanged throughout the run:

| Check                   | Result                                                                                 |
| ----------------------- | -------------------------------------------------------------------------------------- |
| Typecheck, lint, format | Pass                                                                                   |
| Unit and integration    | 114 files (111 passed, 3 skipped); **1,501 passed, 6 skipped, 0 failed** (R7.3: 1,407) |
| Production build        | Pass                                                                                   |

**Bugs found by the checks and fixed in the product**

| Bug                                                                 | Effect                                                                        | Fix                                               |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------- |
| Old canvas stayed for one frame after a teardown                    | A restarted office could keep the old one in memory (4 of 80 batches; R7.3 0) | Remove the canvas immediately                     |
| A "ready" from the game being replaced counted for the next one     | After quick restarts, buttons sometimes vanished (12 of 100 batches)          | Status is tied to the attempt                     |
| A very fast drag could end on a button that had moved with the view | Someone's card opened                                                         | A press that moved more than 10 px chooses nobody |

After the fixes: 0 of 80 batches kept a context, and 150 restarts while starting showed correct buttons each
time. The phone section passed 44 of 44 in a loop.

**Earlier suite sets that did not count**

| Set | Result                | Cause                                                                                                                                          |
| --- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 18/19, 19/19, 19/19   | First bug above                                                                                                                                |
| 2   | 19/19, 18/19, 19/19   | Third bug above                                                                                                                                |
| 3   | 18/19, 19/19, stopped | A fault in the new check itself: it counted leftover buttons just after asking for a restart, sometimes while the old office was still running |

For set 3 the check was changed to count at the moment each old office is torn down, which is stricter. A probe
of 120 teardowns found no button left at that moment. No product code changed.

## 15. Three consecutive full browser suites

|                | Run 1    | Run 2    | Run 3    |
| -------------- | -------- | -------- | -------- |
| Scripts passed | 19 of 19 | 19 of 19 | 19 of 19 |
| Checks passed  | 514      | 514      | 514      |
| Failed         | 0        | 0        | 0        |
| Skipped        | 0        | 0        | 0        |
| Errors         | 0        | 0        | 0        |
| Retries        | 0        | 0        | 0        |
| Timeouts       | 0        | 0        | 0        |
| Finished       | 17:16    | 17:40    | 18:06    |

`pages` reports by exit code only, so it adds no checks to the count. It exited 0 each time.

## 16. Screenshots

In `docs/screenshots/r7-4/`, from the third run: the eight screen sizes (at rest and crowded), light theme,
beside a side sheet, the card open on a phone and in landscape, and "+3" closed and open.

## 17. Performance, R7.3 and R7.4, same probes

Three runs each unless noted. These were measured before the third fix, which adds two small event handlers;
they were not re-measured after it.

| General                              | R7.3                  | R7.4                         |
| ------------------------------------ | --------------------- | ---------------------------- |
| Office usable, desktop (ms)          | 580, 655, 605         | 576, 626, 626                |
| Office usable, throttled phone (ms)  | 5430, 5418, 5533      | 5445, 5481, 5482             |
| Idle busy, desktop (%)               | 5.1 to 5.2            | 5.0 to 5.1                   |
| Idle busy, phone 4× (%)              | 20.4 to 22.9          | 19.9 to 21.9                 |
| Walking busy, desktop (%)            | 5.6 to 6.2            | 5.9 to 6.1                   |
| Walking busy, phone (%)              | 26.4 to 27.5          | 27.7 to 30.3 (one noisy run) |
| People open, desktop / phone (ms)    | 5.0 to 5.9 / 23 to 25 | 3.9 to 6.0 / 26 to 28        |
| Needs you open, desktop / phone (ms) | 4.2 to 6.0 / 18 to 21 | 4.3 to 5.5 / 15 to 18        |
| Covered office, frames drawn         | 0                     | 0                            |

| With 5 people blocked (medians of 8 runs) | R7.3           | R7.4          |
| ----------------------------------------- | -------------- | ------------- |
| Idle busy, desktop / phone (%)            | 5.6 / 21.7     | 5.7 / 22.7    |
| Idle React commits                        | 0              | 0             |
| Pan, drawn fps                            | 71.9 / 71.7    | 71.9 / 71.6   |
| Pan, frame gap p95 (ms)                   | 14.1           | 14.1          |
| **Pan busy, desktop / phone (%)**         | **6.5 / 27.4** | **10.8 / 43** |
| Pan React commits in 5 s                  | 2              | 40 to 47      |
| Glide busy, desktop / phone (%)           | 7.6 / 32.2     | 9.9 / 35      |
| Glide longest gap, phone (ms)             | 27.9           | 27.9 to 41.7  |

**Regression:** panning uses noticeably more CPU, with no drop in frame rate. Most of it is the 100 ms glide
(without it: 7.6 / 32.3 %). I kept the glide because without it the buttons jump ten times a second. It can be
removed if you prefer the lower cost.

**Geometry updates:** still for 5 s, 0 reports and 0 DOM changes. Moving for 4.8 s, 44 reports over 766 frames,
with no button added or removed.

**Size:** main JavaScript +9.8 KB (uncompressed), game chunk +2.2 KB, CSS +0.2 KB.

## 18. Lifecycle and leaks

| Check                    | Result                                                      |
| ------------------------ | ----------------------------------------------------------- |
| Ten restarts             | Listeners 240 to 240, one canvas, no button at any teardown |
| 40 restarts, both builds | One step of 56 DOM nodes, then flat                         |

Chrome keeps one previous office in memory. That step exists in R7.3 too, so the test allows 60 nodes.

## 19. Limitations

- The Approvals page, Workforce and Department counts, the pending approvals notice and readiness still count
  an expired record until the sweep. A covered office updates at its next render or the sweep.
- "Needs you" lists blocked tasks only; "blocked" here also covers assignments blocked by failed earlier work.
- People without a desk have no marker, so no button.
- Below 192 px of free office the overlay is hidden. If even "+N" cannot fit, nobody is listed.
- Visibility is judged against the canvas, not the browser window (844 × 390 scrolls).
- The open "+N" list covers controls while it is open.
- A drag that starts on a button does not pan the office, as with other controls.
- At the default camera 3 of 5 people are out of view at 1440 and 390 wide, and 5 of 5 at 844 × 390, so buttons
  are a common sight.
- No real device was used.

## 20. Deliberately changed assertions

No existing assertion was changed or removed. In existing test files:

- `shell.test.tsx` and `OfficePage.test.tsx` gained only a `trackMarkers` stand-in.
- `officeViewModel.test.ts` and `workforceActivity.test.ts` gained new cases only.

The only assertion changed was in the new `offscreen.mjs`, as described in section 14.

## 21. Scope

R7.5, R7.6 and R7.7 were not started. No new status, dependency, schema, stored state, backend, AI runtime or
approval command. No camera rewrite, and the R7.3 hook and R7.1 failure rules are unchanged apart from
re-deriving on expiry.

---

_Added 2026-12-15: R7.7 dealt with the panning cost, late expiry on other pages and people without desks (section 19). See `PHASE_R7_7_REPORT.md`. The report above is as delivered._
