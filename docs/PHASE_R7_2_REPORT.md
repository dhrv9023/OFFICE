# R7.2 report: truthful office activity

Dates 2026-12-10 to 2026-12-12 (the work spanned two sessions; the second rebuilt the measurement
baseline, §12). Nothing was committed, tagged, branched, stashed or pushed. R7.3 was not started.

## 1. Initial state

`master` at `0a8daed`; nothing staged; 137 changed paths (R1–R7.1 work, uncommitted). R7.1 accepted with
limitations: `deriveWorkforceActivity` and `failureResolution` existed, but the office still used the
task-only `deriveEmployeeStatus` and the run-presence `deriveAgentPresence`.

## 2. Architecture trace (verified in source)

```
records: runs (run store) · tasks · approvals · executions · plans · meetings · accessProfiles
         + seenFailedRuns (preference) + now (approval expiry only)
   ↓  deriveWorkforceActivity (R7.1, unchanged)          src/domain/rules/employeeActivity.ts
   ↓  officeActivity → { indicator, executing }           src/bridge/officeViewModel.ts
   ↓  buildOfficeViewModel; sameOfficeViewModel diff      (OfficePage.tsx, useMemo on record changes)
   ↓  handle.setViewModel → OfficeScene → EmployeeSprite.update
   ↓  employeeVisual → { bubble, typing, pulseOnEntry }  src/game/entities/employeeVisual.ts (pure)
visible: one marker, typing animation, one pulse
```

Before R7.2 the sprite decided typing itself: `agent === 'running' || (agent === null && status ===
'working')` (`EmployeeSprite.ts`), i.e. a task `in_progress` with no run typed. It now reads only the
view model's `activity`, and the view model reads only the R7.1 rule.

Independent status calculations still in use elsewhere (unchanged; R7.3): `displayStatus`
(`features/common/presentation.ts`) via `useAgentPresence` in `PeoplePanel`, `OfficeInspector`,
`EmployeeStatus`, New work's people list; `deriveEmployeeStatus` in `stores/selectors.ts` (Dashboard
counts) and `ProjectDetailsPage`; `employeeNow` in the card and profile (already truthful about runs).
The office scene no longer uses any of them.

## 3. Files changed

| File                                       | Status                                | Change                                                                                                                                                                                                                                                                         |
| ------------------------------------------ | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/bridge/officeViewModel.ts`            | edited (already modified before R7.2) | `OfficeEmployee.activity` replaces `status` and `agent`; `OfficeIndicator`, `OfficeActivity`, `officeActivity`; one `deriveWorkforceActivity` call per build; diff compares `indicator` and `executing`; source adds `approvals`, `executions`; inputs `seenFailedRuns`, `now` |
| `src/features/office/OfficePage.tsx`       | edited (already modified)             | passes approvals, executions, the seen preference and `systemClock.now()`                                                                                                                                                                                                      |
| `src/game/entities/employeeVisual.ts`      | new                                   | pure mapping activity → bubble, typing, pulse                                                                                                                                                                                                                                  |
| `src/game/entities/EmployeeSprite.ts`      | edited                                | applies `employeeVisual`; no endless tween; one approval pulse on entry, tracked and stopped; `debugState().pulsing`                                                                                                                                                           |
| `src/game/assets/textures.ts`              | edited                                | `failedBubbleTexture` (red cross), `assignedBubbleTexture` (slate clipboard), same generated-pixel system                                                                                                                                                                      |
| `src/game/scenes/OfficeScene.ts`           | edited (already modified)             | dev-only debug state adds `pulsing` and the scene's tween count                                                                                                                                                                                                                |
| `src/bridge/officeViewModel.test.ts`       | edited                                | 34 tests (was 9)                                                                                                                                                                                                                                                               |
| `src/game/entities/employeeVisual.test.ts` | new                                   | 5 tests                                                                                                                                                                                                                                                                        |
| `src/commands/coordination.test.ts`        | edited                                | one assertion updated (§9)                                                                                                                                                                                                                                                     |
| `src/features/office/OfficePage.test.tsx`  | edited (already modified)             | one assertion updated (§9)                                                                                                                                                                                                                                                     |
| `scripts/browser/office-activity.mjs`      | new                                   | browser test, 13 checks                                                                                                                                                                                                                                                        |
| `scripts/browser/run.mjs`                  | edited (untracked)                    | registers `office-activity` (with the provider service)                                                                                                                                                                                                                        |
| `docs/screenshots/r7-2/`                   | new                                   | 1440, 768, 390                                                                                                                                                                                                                                                                 |
| `docs/PHASE_R7_2_REPORT.md`                | new                                   | this report                                                                                                                                                                                                                                                                    |

R7.1 files were not touched.

## 4. Office view model

`OfficeEmployee.activity = { indicator, executing }`, nothing else about work:

- `indicator`: the R7.1 primary state (`failed`, `waiting_for_approval`, `blocked`, `running`,
  `suspended`, `in_meeting`, `assigned`), or `null` for available. One presentation rule lives in the
  bridge: **available with a run that exists but is paused** (R7.1 `run_waiting`) is shown as
  `assigned` (§7).
- `executing`: R7.1 `execution.kind === 'executing'` (a run preparing or running). The only input that
  can start typing.

No record ids are sent to Phaser (the office needs none yet). The derivation runs once per view-model
build, which happens only when a record changes, never per frame. `sameOfficeViewModel` compares the two
fields, so available→running, running→waiting, running→failed, failed→seen, failed→resolved,
blocked→available and meeting→approval all reach the scene (tested), while unrelated changes (a new
project, someone else's finished run) do not (tested). The game instance is never recreated.

## 5. Sprite behaviour

- Typing: `executing && presence === 'at_desk'` (in a meeting they sit, as before). Starts when the run
  is preparing or running, stops on the next view model that says otherwise.
- One marker per employee, from `indicator`.
- **The endless bubble tween is removed.** Every marker is still. Only the approval hourglass pulses
  (scale 1 → 1.3 → 1, 440 ms, once) when the marker changes to it. The pulse is tracked: a state change
  stops it and resets the scale; `destroy` stops it; repeated updates with the same marker add nothing.
- Textures are created once per key (existing cache); two new keys.

## 6. State-to-visual mapping

| Primary (R7.1)                                              | Marker (texture key)                                | Typing                       | Motion             |
| ----------------------------------------------------------- | --------------------------------------------------- | ---------------------------- | ------------------ |
| failed (unresolved, unseen)                                 | red cross `bubble.failed`                           | only if a run truly executes | none               |
| waiting for approval (record pending, not past expiry)      | amber hourglass `bubble.agent.waiting_for_approval` | no (paused run)              | one pulse on entry |
| blocked                                                     | orange "!" `bubble.blocked`                         | only if a run truly executes | none               |
| running                                                     | green dots `bubble.working`                         | yes                          | typing             |
| suspended                                                   | grey pause `bubble.agent.unavailable`               | only if a run truly executes | none               |
| in meeting                                                  | meeting `bubble.meeting`                            | no (seated in the meeting)   | none               |
| assigned (in progress / in review, no run; or a paused run) | slate clipboard `bubble.assigned`                   | no                           | none               |
| available                                                   | none                                                | no                           | none               |

"Typing only if a run truly executes" covers the approved precedence cases where a higher marker sits
above real execution (running + blocked task; suspended + still-running run, where R7.1 makes running
primary anyway). The marker follows the precedence; the animation follows execution truth.

Existing texture keys keep their meaning, so earlier browser assertions stay valid. Not-started (`todo`)
work shows no marker: R7.1 made it `queued` with primary `available`.

## 7. Resuming runs

Verified: after a decision the stored run stays `waiting_for_approval` until the runtime's `reconcile`
resumes it under the employee's lock and records `running` (or ends it, e.g. failed after an expired
request). "Resuming" exists only as an in-memory flag (`live.resuming`, `runtime.ts:169`, `:1564`); there
is no record to show. R7.2 therefore shows that window as **assigned** (a run exists, not executing): no
typing before the run is recorded as running, and never "available" while it exists. No new state,
field or schema. If you want a distinct "resuming" marker, it needs a domain-level record first.

## 8. Reduced motion

`prefers-reduced-motion` is read once when the game is created (`createGame({ reducedMotion })`); R7.2
keeps that. With it set, the approval pulse is not played (browser-tested). Nothing else in the markers
moves in either mode. Changing the setting while the office is open takes effect on the next office
start; live switching is a settings/architecture change left for R9 (as planned).

## 9. Tests

| File                            | Tests       | Covers                                                                                                                                                                                                                                   |
| ------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `officeViewModel.test.ts`       | 34 (25 new) | the brief's 20 record→view-model cases; a run of another employee; completed, cancelled, timed-out, failed never executing; every listed transition reaches the scene, unrelated changes do not; the Phase 2.6 test now on the R7.1 rule |
| `employeeVisual.test.ts`        | 5           | typing only for execution at a desk; truth over marker; one marker per state, failed ≠ blocked, available none; meeting does not hide failure or approval; only the hourglass pulses                                                     |
| `office-activity.mjs` (browser) | 13          | below                                                                                                                                                                                                                                    |

Browser checks (real runs through the runtime and a scripted model; records through the commands):
assigned without a run, no typing; blocked; a real run types and nobody else does; approval: hourglass,
typing stops, one pulse that ends; a meeting does not hide the approval; after rejecting through the
command, no hourglass and no typing once the run ended; failed marker distinct from blocked; marked
seen: marker gone, failed run still in the records; 20 status changes add no tweens (2 → 2); same game
and sprite positions throughout; the card still opens from People; reduced motion: no pulse; no console
errors.

Assertions changed because R7.2 corrects the behaviour they encoded (reasons written in each test):

- `officeViewModel.test.ts`: `status: 'working'` for a task in progress → `{ indicator: 'assigned',
executing: false }`; the Phase 2.6 case: a waiting run **with no approval record** is no longer
  "waiting for approval" (R7.1 decision C) but assigned.
- `coordination.test.ts`: the owner of a failed assignment: `'blocked'` → `'failed'` (failed now differs
  from blocked); the dependent stays `'blocked'`.
- `OfficePage.test.tsx`: the in-progress task in the pushed view model: `'working'` → assigned, not
  executing.

No other assertion was changed; phase-2-6 and phase-2-7 office assertions pass unchanged.

## 10. Full browser suite

One full run (18 scripts, new `office-activity` included), 2026-12-12:

| Scripts  | Passed | Failed | Skipped | Errors |
| -------- | ------ | ------ | ------- | ------ |
| 18 of 18 | 475    | 0      | 0       | 0      |

`pages`: 96 screens, no overflow, 0 console errors. Camera, profile, hud, sheets, office-lifecycle and
new-work cover the R2–R6 behaviour the brief lists (camera on tap and from People, sheets keep the game,
HUD, card and profile, launch notice).

## 11. Unit and static checks

1,371 tests: **1,365 passed, 6 skipped, 0 failed** (R7.1: 1,335; +30). Typecheck, lint, format check and
production build: all exit 0.

## 12. Performance

Baseline: the scratchpad was cleared between sessions, so the R7.1-equivalent baseline was rebuilt from a
copy of the tree with the R7.2 runtime edits reversed (sprite and textures from Git; view model and
OfficePage edits undone). Its main chunk is byte-identical to the first session's baseline (993,186 B);
the game chunk differs by 38 B (the debug fields left in `OfficeScene`).

**Bundle (gzip):** main 283.4 → 284.8 kB (+1.4 kB); game 329.5 → 329.9 kB (+0.4 kB).

**perf.mjs**, production, 4 alternating pairs × 2 runs, medians (seed workspace, no markers showing):

| Metric                                                            | R7.1 office    | R7.2           |
| ----------------------------------------------------------------- | -------------- | -------------- |
| Cold office usable, desktop / phone 4× + slow 4G                  | 674 / 5,659 ms | 676 / 5,656 ms |
| Deep link shown, phone                                            | 2,444 ms       | 2,430 ms       |
| Idle main-thread busy, desktop / phone 4×                         | 5.7 / 24.3 %   | 5.8 / 24.4 %   |
| Walking drawn fps, desktop / phone 4×                             | 72 / 72        | 72 / 71        |
| Texture memory estimate                                           | 30.6 MB        | 30.6 MB        |
| 10 office open/close cycles: listeners, DOM nodes, WebGL contexts | 0 growth       | 0 growth       |
| Console errors                                                    | 0              | 0              |

**With markers showing** (dev servers, same records in both: Ryan assigned, Daniel blocked, Sarah and
Emma in a meeting, Alex suspended; 6 alternating loads each, busy over 5 s):

|                            | R7.1 office                 | R7.2      |
| -------------------------- | --------------------------- | --------- |
| Markers / employees typing | 5 / **1 (Ryan, no AI run)** | 5 / **0** |
| Main-thread busy, 1×       | 9.4 %                       | 9.0 %     |
| Main-thread busy, 4× CPU   | 34.7 %                      | 33.9 %    |

The busy difference is within noise: removing the endless tween and the false typing did not measurably
change CPU on this machine. The derivation cost was measured in R7.1 (≤ 0.35 ms at 50 employees,
300 runs, 1,000 tasks) and now runs once per record change instead of the previous per-employee scans.
Status changes do not accumulate tweens (browser: 2 → 2 after 20 changes).

## 13. Screenshots

`docs/screenshots/r7-2/r7-2-office-1440.png`, `-768.png`, `-390.png` (emulated viewports, not devices).
At 1440 the frontend developer shows the slate clipboard (task in progress, no run) and the backend
developer the orange "!".

## 14. Known limitations

- **The office and the React lists disagree until R7.3.** In the 1440 screenshot the inspector beside
  the office still reads "Ryan Miller · Working" and "Team · 1 of 5 working" (from `displayStatus`),
  while his sprite correctly shows assigned work and does not type. People, the Dashboard counts and
  `EmployeeStatus` behave the same way. This is the R7.3 migration, out of R7.2's scope.
- Reduced motion is read at office start only (§8).
- Resuming has no marker of its own; shown as assigned (§7).
- `todo` work shows no marker (R7.1 decision: queued, primary available).
- One browser run of the full suite for sign-off (the brief asked for the full suite; R6 used three).
- No physical-device validation.

## 15. Git status

`master` at `0a8daed`; nothing staged; no stash, branch or tag. 137 paths before, 146 after:
newly modified `officeViewModel.test.ts`, `coordination.test.ts`, `textures.ts`, `EmployeeSprite.ts`;
new `employeeVisual.ts`, `employeeVisual.test.ts`, `office-activity.mjs`, `docs/screenshots/r7-2/`,
this report. `officeViewModel.ts`, `OfficePage.tsx`, `OfficePage.test.tsx`, `OfficeScene.ts` and
`run.mjs` were already changed or untracked, so they add no paths. No other file changed.

## 16. Acceptance and invariant-to-test mapping

| Criterion                                | Status                                             | Proven by                                                                                                                                                                              |
| ---------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The office uses the R7.1 activity        | PASS                                               | view model calls `deriveWorkforceActivity`; tests 1–20                                                                                                                                 |
| No typing without real execution         | PASS                                               | tests 3, 4, 7–12, "a run of another employee", "a … run is never execution"; visual "types only while a run actually executes"; browser "nobody else types", base-vs-new probe (1 → 0) |
| Assigned distinct from working           | PASS                                               | tests 3–4; visual markers; browser assigned check; screenshot                                                                                                                          |
| Failed distinct from blocked             | PASS                                               | tests 9, 12–13; visual; browser "failed marker … different from blocked"                                                                                                               |
| Approval from approval records           | PASS                                               | tests 7–8; Phase 2.6 case (no record → not waiting); browser approval and rejection                                                                                                    |
| Meetings do not hide higher attention    | PASS                                               | tests 18–19; visual; browser meeting + approval                                                                                                                                        |
| Suspended does not lie about execution   | PASS                                               | tests 15–16                                                                                                                                                                            |
| Resuming shown truthfully                | PASS (as assigned; no record of "resuming" exists) | Phase 2.6 case; §7                                                                                                                                                                     |
| Reduced motion within scope              | PASS                                               | browser "reduced motion: no pulse"                                                                                                                                                     |
| No Phaser lifecycle or camera regression | PASS                                               | browser: same game, positions, no extra tweens; full suite (camera, sheets, office-lifecycle, profile, hud)                                                                            |
| Relevant browser tests pass              | PASS                                               | phase-2-6, phase-2-7, office-activity in §10                                                                                                                                           |
| Full browser suite passes                | PASS                                               | §10 (one run)                                                                                                                                                                          |
| Unit tests and static checks pass        | PASS                                               | §11                                                                                                                                                                                    |
| Performance measured                     | PASS                                               | §12                                                                                                                                                                                    |
| No unrelated files changed               | PASS                                               | §15                                                                                                                                                                                    |
