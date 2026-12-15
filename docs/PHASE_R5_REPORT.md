# R5 report: employee card, profile and approval accessibility

Date 2026-12-07. Nothing was committed, tagged, branched, stashed or pushed.

## 1. Starting point

| Item         | Found                                                                                                           |
| ------------ | --------------------------------------------------------------------------------------------------------------- |
| Branch, HEAD | `master`, `0a8daed` (as reported)                                                                               |
| Working tree | 99 uncommitted paths (40 modified, 9 deleted, 50 untracked): the Phase 0–R4 work as left by R4. Nothing staged  |
| Documents    | R4 report, R4 parity checklist, R3 report, blueprint, design system, roadmap, performance strategy: all present |

## 2. Inventory of the old inspector, and where each action is now

Before R5 a selected employee opened one long scrolling panel in the office inspector, with two
sub-panels (Talk, Instruct) that each added a second back bar and a second name header. Business logic
was, and still is, in the commands and dialogs named below; R5 moved entry points only.

| #   | Old inspector item                                                                 | Logic lives in                                    | R5 location                                                                               |
| --- | ---------------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 1   | Name, role, department, avatar                                                     | workspace `employees`, `departments`              | Identity header (card and profile, the same component)                                    |
| 2   | Status pill                                                                        | runs, tasks, meetings                             | Header status line (`employeeNow`, §3)                                                    |
| 3   | "In a meeting: …"                                                                  | `deriveEmployeePresence`                          | Header status line                                                                        |
| 4   | Rename (pencil)                                                                    | `RenameEmployeeDialog` → `renameEmployee`         | Settings → Rename                                                                         |
| 5   | AI access: status, Manage                                                          | `AccessDialog` → `updateAccessProfile`            | Settings → Manage AI access; also the readiness action when access is the problem         |
| 6   | Focus ("Working on" + current task, opens the task)                                | `focusOf`, task drawer                            | Header status line; the task opens from Work → Open tasks                                 |
| 7   | Workload bar                                                                       | `workloadOf`                                      | Work → Capacity                                                                           |
| 8   | Assign a new task                                                                  | `TaskFormDialog` → `createTask`                   | Work                                                                                      |
| 9   | Assign an existing task (n unassigned)                                             | `AssignExistingTaskDialog` → `assignTask`         | Work                                                                                      |
| 10  | Talk (sub-panel: conversation, composer, "what they did")                          | `TalkPanel` → `sendMessage`, `agentRuntime.start` | Talk tab (same component, no header of its own); card → Talk                              |
| 11  | Meet                                                                               | `ScheduleMeetingDialog` → `scheduleMeeting`       | Overview → Meetings                                                                       |
| 12  | "AI employee": provider · model                                                    | workspace `agentConfigs`                          | Settings → AI configuration                                                               |
| 13  | Workload badge, "n of m assignments", reasons                                      | `deriveWorkload`                                  | Work → Capacity                                                                           |
| 14  | Department workspace link                                                          | route                                             | Settings → Department                                                                     |
| 15  | Coordinated assignments (links to objectives)                                      | `openAssignmentsOf`, `assignmentStatus`           | Work → Coordinated assignments                                                            |
| 16  | "Now: …" live run box, Open the run                                                | run store, `describeRunActivity`                  | Header status line; Work → Now (the run card); readiness "Open the run"                   |
| 17  | "n proposals waiting for you · Decide"                                             | approvals                                         | Readiness → Review (opens that request); card "Review request"                            |
| 18  | Recent runs                                                                        | run store                                         | Work → History (run cards, each linking to its run)                                       |
| 19  | Instruct (sub-panel: instruction, Start, live run, history)                        | `AgentRunPanel` → `agentRuntime.start`            | Work → Instruct (same component, no header of its own)                                    |
| 20  | Configure                                                                          | `AgentConfigDialog` → `updateAgentConfig`         | Settings → Configure AI; also the readiness action when configuration is the problem      |
| 21  | Open tasks list (opens the task), Reassign                                         | task drawer; `AssignTaskDialog` → `assignTask`    | Work → Open tasks                                                                         |
| 22  | All their tasks on the board                                                       | route                                             | Work                                                                                      |
| 23  | See the department team                                                            | route                                             | Settings → Department                                                                     |
| 24  | Meetings, Past meetings (with notes)                                               | `MeetingSummary`                                  | Overview → Meetings                                                                       |
| 25  | Skills                                                                             | workspace                                         | Overview → Skills                                                                         |
| 26  | Recent activity                                                                    | workspace `activity`                              | Overview → Recent activity, plus a link to their full Activity page                       |
| 27  | "Cannot run yet" boxes in Talk and Instruct with Access / AI configuration buttons | `agentReadiness`, provider status                 | One readiness block (Overview). Talk and Instruct show one line and "See what is missing" |

Nothing was removed. Two actions appear twice, deliberately: Manage AI access and Configure AI are in
Settings (where they are looked for) and are offered by the readiness block when they are what is missing.
No command, permission or validation changed; no command was added.

**Tabs chosen: Overview · Work · Talk · Settings.** The brief proposed Activity as the third tab. The
application has two real sub-features with their own screens: the conversation, and instructions with their
runs. Runs are placed with the work they execute (Work → Instruct / Now / History), recent events on
Overview with a link to the existing Activity page filtered to the person, and the conversation gets the
tab, because Talk is one of the card's three actions and needs a destination. An Activity tab would have
split runs from the instruction form that starts them, or duplicated them. This follows the brief's "adapt
it to the actual application"; it is easy to change if you prefer Activity.

## 3. Card and profile

**Card** (`EmployeeCard`): opens when someone is selected by a tap in the office, by walking up and
pressing E, or from People. It shows the identity header, at most one line about what needs you (their
pending request, their failed run, their blocked task) or, failing that, the first thing missing for AI
work, and three actions: the most useful next step, Talk, Profile. The next step is "Review request" →
"Open failed run" → "See blocked work" → "Set up" → "Give work", in that order of need.

- The status line is `employeeNow`: **"Working now" only while a real AI run of theirs is in progress.**
  A task marked in progress with no run reads "Task in progress · … · no AI run right now" (unit and
  browser tests). The office sprite's own animation is unchanged (R7 owns the status language).
- Desktop (≥ 1024 px): docked in the inspector column. 640–1023 px (tablets, phones held sideways): docked
  at the right of the office, 320 px wide, and its edge is given to the camera so the selected person stays
  in the visible part. Below 640 px: a bottom sheet over the lower part of the office (43% of it at 390 px),
  with a close button and safe-area padding; the office above stays draggable.
- Opening or closing the card never moves the camera or the zoom. People still moves the camera to the
  person (R3), by design.
- Not modal. Escape closes the sheet variant.

**Profile** (`/employees/:employeeId`, a side sheet): one identity header (the page's only h1), one tab
list, one readiness block, no back bars. The tab is in the address (`?tab=work`), so reload, Back and
links keep it; an unknown tab falls back to Overview; an unknown person gets an honest empty state. It
opens beside the live office on wide screens and full width on phones, with R2's focus, Escape and close
behaviour. Closing it returns to the office with the same person's card. The Employees page links each
name to the profile.

## 4. Readiness

One block (`employeeReadiness`, Overview). It combines checks that already existed:

| Condition                                             | Source                                     | Level   | Action offered            |
| ----------------------------------------------------- | ------------------------------------------ | ------- | ------------------------- |
| AI access disabled or suspended                       | `accessProfiles` (`agentReadiness`)        | Blocker | Manage AI access          |
| Missing "See employee profiles" permission            | access grants (`agentReadiness`)           | Blocker | Manage AI access          |
| No provider or model                                  | `agentConfigs` (`agentReadiness`)          | Blocker | Configure AI              |
| Provider not available in this app                    | provider registry                          | Blocker | Configure AI              |
| Provider service unreachable; Gemini key missing      | provider service status (live, not stored) | Blocker | Open AI provider settings |
| A proposal of theirs waits for you                    | `approvals`                                | Note    | Review (that request)     |
| A run is in progress (one instruction at a time)      | run store                                  | Note    | Open the run              |
| At capacity (open assignments ≥ limit)                | `deriveWorkload`, `agentConfigs` limit     | Note    | Change the limit          |
| Assignment blocked by a failed/cancelled prerequisite | `assignmentStatus`                         | Note    | See their work            |
| Blocked tasks                                         | `tasks`                                    | Note    | See their work            |

Verdicts: "Cannot receive AI work yet" (any blocker), "Can receive work, with things to know" (notes only),
"Ready to receive work". The block always ends with: "Ready means set up to run, not that results are
always right…". No score, no rating, nothing stored, nothing changed by reading it (unit test compares the
workspace object before and after). While the provider service is still being checked, nothing is claimed
about it.

## 5. #25: approvals behind modal dialogs

**Investigation.** Modals (`Dialog`, `ConfirmDialog`, the task drawer) are portals at `z-50` with a
backdrop over the whole app, a Tab cycle and an Escape layer. The HUD is behind them, so its count is
dimmed and not clickable. Two defects turned up while testing the fix:

1. The Tab cycle was not a trap. It only wrapped Tab at the modal's own ends; focus that landed outside
   (by code or a click) stayed outside, and Tab then walked the page behind the modal.
2. That happened in practice: a link that opens a page and the task drawer together (a notification's
   "Open task" from another page) let R2's sheet focus handling pull focus out of the drawer.

**Fix (smallest safe).**

- A notice slot at the top of every modal (`ModalNotice`; the shell fills it with
  `PendingApprovalsNotice`). While requests are pending, each modal says "A request is waiting for your
  decision" (or "n requests…"), from the approval records.
- Task drawer and ordinary dialogs: the notice has **Close and review**. It closes this modal exactly as
  its own close button does (nothing saved, nothing decided) and opens Approvals. The decision is made
  there with its existing confirmation. No approval dialog ever opens over another modal.
- Confirmations (`alertdialog`, including destructive ones): the notice informs only ("It stays in Needs
  you until you decide."). A confirmation is answered or cancelled first; then the HUD is one click away.
- Not shown on the Approvals page (its dialogs are the decisions).
- The trap is now enforced: the topmost modal takes focus back if it lands outside (a stack, so a dialog
  opened from the drawer keeps it), and the sheet host no longer moves focus while a modal is open.

**Evidence.** Unit (`shell.test.tsx`, `overlay.test.ts`): drawer, form dialog and confirmation each show
the notice; "Close and review" lands on `/approvals` with the drawer closed and approvals and notifications
byte-identical; a half-typed form creates nothing; the confirmation offers no button, Escape cancels it and
the project survives; no notice when nothing is pending or on Approvals; focus cannot leave the drawer.
Browser (`profile.mjs`): the same with real keyboard input (Tab stays inside the drawer and reaches the
button, Enter lands on Approvals with focus in the sheet; Escape closes only the form dialog and focus
returns to its button).

**Status: resolved**, with the confirmation policy above stated as deliberate: from a confirmation the
request is visible, and reachable after answering or cancelling it.

## 6. Responsive and accessibility

`profile.mjs` (emulated viewports and touch): card and all four tabs at 390 and 430 portrait, 390
landscape (844 × 390), 768 and 1440.

| Check               | Result                                                                                                                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Horizontal overflow | None at any size, any tab                                                                                                                                                           |
| Tabs                | All four fit without sideways scrolling at 390 px                                                                                                                                   |
| Touch targets       | ≥ 44 px on touch for every enabled control in the card and every tab (tabs themselves raised to 44 px)                                                                              |
| Scrolling           | One scroller (the sheet); no nested vertical scroller; the end of every tab is reachable                                                                                            |
| Card coverage       | 43% of the office at 390 (bottom sheet), 26% in landscape (right dock); the selected person is not under it                                                                         |
| Safe areas          | Card sheet pads by the bottom and left insets; HUD and frame as in R4 (emulated insets only)                                                                                        |
| Keyboard            | Tabs: arrows, Home, End (existing component); Escape closes dialog → profile → nothing else; focus returns to the control that opened a dialog; focus enters the sheet on open (R2) |
| Names               | "Open …'s profile", "Close …", "Rename …", "Readiness" region, tab list named after the person                                                                                      |
| One-handed          | Card actions are at the bottom edge of the bottom sheet; tab bar and primary actions near the top of each tab; see limitations                                                      |

Limitations: no screen reader was run; nothing was tested on a real device (§7); the profile's primary
actions sit under the header, not at the bottom of the screen, so a tall phone needs a reach for the tabs.

## 7. Real-device testing

**Not done. Pending founder validation.** No physical phone was available to this session; every phone
result above is Chrome emulation. `docs/R5_REAL_DEVICE_CHECKLIST.md` has the setup and 20 steps (office,
People, card, profile, tabs, scrolling, editing a setting, returning with camera state, approvals while
other UI is open, rotation, TalkBack/VoiceOver, font size, external keyboard) with Pass/Fail columns for an
Android phone and an iPhone.

## 8. Performance against R4

Production builds. As in R4, the R4 and R5 builds were measured **alternately in the same session**
(`perf:office`, 2 × 2 runs each), because this machine's readings drift between sessions.

| Metric (4 runs each)                           | R4 build                    | R5 build                    |
| ---------------------------------------------- | --------------------------- | --------------------------- |
| Phone 4× idle busy                             | 26.9 / 28.8 / 29.8 / 26.5 % | 26.8 / 27.8 / 24.7 / 23.4 % |
| Phone 4× walking busy                          | 32.3 / 32.3 / 35.3 / 31.8 % | 31.8 / 33.3 / 29.5 / 28.6 % |
| Desktop idle / walking busy                    | 5.8–6.3 / 6.6–8.1 %         | 5.5–6.4 / 6.9–7.3 %         |
| Office under a full page: frames, busy         | 0, 2.2–2.4 %                | 0, 1.5–2.5 %                |
| Longest load task, desktop / phone throttled   | 194–248 / 561–918 ms        | 109–228 / 632–875 ms        |
| Office usable, desktop / phone throttled       | 705–819 ms / 5.26–5.70 s    | 457–759 ms / 5.33–5.66 s    |
| Deep link to a full page                       | 245–260 ms                  | 148–246 ms                  |
| Textures, desktop / phone                      | 30.6 / 12.0 MB              | 30.6 / 12.0 MB              |
| 10 page cycles: contexts, listeners, DOM nodes | 0, 0, 0                     | 0, 0, 0                     |

No regression; the ranges overlap, so no improvement is claimed either. Main bundle 276.8 KB gzip
(R4: 273.3; +3.5 KB for the card, profile and notice); game chunk unchanged (333.0 KB).

Card and profile (`profile-perf.mjs`, new; 3 runs, median of 8 per run; click → painted):

| Metric                                                                                 | Desktop (3 runs)                     | Phone 390 px, 4× CPU (3 runs)                             |
| -------------------------------------------------------------------------------------- | ------------------------------------ | --------------------------------------------------------- |
| Card open / close                                                                      | 4.7–6.3 / 4.4–6.4 ms                 | 26–40 / 8–13 ms                                           |
| Profile open / close                                                                   | 5.7–8.1 / 6.2–6.4 ms                 | 35–58 / 37–63 ms                                          |
| Tab switch                                                                             | 6.2–9.4 ms                           | 32–48 ms                                                  |
| Busy: office idle                                                                      | 6.1–6.3 %                            | 25.7–31.5 %                                               |
| Busy: card open                                                                        | 5.7–6.0 %                            | 25.8–32.9 %                                               |
| Busy: profile open                                                                     | 6.1–6.4 %                            | 0.3–1.4 % (it covers the office on a phone, which pauses) |
| 20 cycles (card → profile → 3 tabs → close): listeners, nodes, contexts at 0 / 10 / 20 | identical in every run (227, 396, 1) | identical in every run (453, 792, 1)                      |

For scale, R4 measured a page opening in about 8 ms and HUD panels in 4–7 ms (desktop) and 14–27 ms
(phone 4×); the card and profile are in the same range. Nothing polls: the card and profile subscribe to
the stores only while shown; the provider service is asked once when a profile opens (as the old Instruct
and Talk panels did), never for a card. `profile.mjs` (dev build) also ran 30 card + profile cycles with no
growth in listeners or nodes between cycle 15 and 30, one canvas and the same game throughout.

## 9. Checks

**`npm run check`** (typecheck, lint with 0 warnings, Prettier, Vitest): passes. **Unit: 1,233 passed, 6
skipped** (21 more than R4). New: `employeeState.test.ts` (11: the status line never says working without
a run; readiness for disabled access, missing provider, suspended profile, unknown provider, unreachable
service, missing key, pending proposal, run in progress, blocked tasks; nothing mutated),
`overlay.test.ts` (enforced trap, nested modals), `shell.test.tsx` (People → card → profile → close with
one game and the camera untouched; tab from the address; office resumes beside a profile opened from a
full page; unknown person; the four #25 cases; focus stays in a drawer opened together with a page).
Ported to the new path with the same assertions: `OfficePage.test.tsx` (card; the profile keeps every
action across four tabs; assign new/existing, reassign, rename, Talk, meeting presence),
`agents.test.tsx` (instruct, talk, configure), `runs.test.tsx` (card shows a run waiting for approval).

**Production build:** passes (PowerShell, `E:\`).

**Browser (`profile.mjs`, new, 43 checks):** §3, §5, §6 above. The phase scripts that used the
inspector's buttons (`phase-1-7`, `2-0`, `2-1`, `2-4`, `2-6`, `2-7`) now go team list → card → profile →
tab and keep their checks; `camera.mjs` reads the card wherever it is shown.

**Full browser suite (16 scripts), three runs:**

| Run | Result    | Notes                                          |
| --- | --------- | ---------------------------------------------- |
| 1   | **16/16** | Run with the stall diagnostics described below |
| 2   | **16/16** |                                                |
| 3   | **16/16** |                                                |

Per run: phase-1-7 25, phase-1-8 25, phase-2-0 20, phase-2-1 25, phase-2-2 23, phase-2-3 21,
phase-2-4 17, phase-2-6 31, phase-2-7 30, workforce-leader 27, office-lifecycle 32, camera 54, hud 35,
profile 43, sheets 20, and `pages` (96 screenshots, no overflow, no console errors). No intermittent
failure occurred in these three runs (#24 did not recur; the two harness flakes seen once each in R4 did
not recur).

**Before those three, four full runs failed, all the same way, and it was a defect in the test harness.**
15 of 16 scripts passed each time; then the last script (`pages`, screenshots only) stopped at exactly
the same step, loading `/settings?tab=ai` at 768 px, and never finished (the first time it sat for 44
minutes, because the runner had no time limit). Cause, found by adding diagnostics rather than by
guessing: the harness started the Vite dev server but never read its output. Vite prints an error with a
stack for every request to the provider service while that service is not running; the unread pipe
filled up late in a long run, Vite blocked on its next write and stopped answering, and the browser's page
load hung. R5's profile screens ask for the provider status more often, which is why the pipe now filled
before the suite ended and had not in R4. It passed whenever `pages` was run alone or after one script.

Fixed in the harness (no application change): child-process output is always drained
(`harness.mjs`); every script now has a 10-minute limit and fails with "timed out" instead of hanging the
run (`run.mjs`); the CDP helper reports which browser call has gone unanswered for a minute, probes the
page and the server, and logs any dialog the page opens (`cdp.mjs`); the dev server's log is saved with
each run's results. `pages.mjs` also now shoots the dashboard at `/dashboard` (it still used `/`, missed
in R4).

## 10. Remaining limitations and open issues

- Real-device session pending (§7). #20 (60 Hz by eye) still open.
- The office sprite still animates "working" for a task in progress without a run; only the card and
  profile follow the stricter rule. Changing the sprite is R7 (status language).
- On phones the card covers the walk pad and the hint while it is open.
- A tap-selected person can be under the bottom card if they stood low on the screen; the camera is
  deliberately not moved for a tap (People does centre them).
- From a confirmation dialog an approval is visible but reachable only after answering it (by design, §5).
- Role, department and skills are still not editable (no commands exist); Settings says so.
- #18, #19, #24 untouched (#24: its own reliability investigation, per your decision).

## 11. Acceptance

| Criterion                                                                                                                   | Status                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Starting state verified; documents read                                                                                     | PASS                                                                                            |
| Every existing employee action identified, with where its logic lives                                                       | PASS (§2)                                                                                       |
| Card answers who / role and department / doing what / needs you / next action, from real records                            | PASS                                                                                            |
| "Working" only for a real active AI run                                                                                     | PASS for card and profile; the office sprite still follows the old rule (R7)                    |
| Card opens from a tap and from People; camera and zoom preserved; closes without resetting                                  | PASS                                                                                            |
| Card: clear route to the profile; docked on desktop, bottom sheet on phones; does not cover the person unnecessarily        | PASS (emulated); a tap-selected person low on a phone screen can be under it (§10)              |
| Four clearly named tabs; one identity header; one navigation area; one readiness block; no nested back bars                 | PASS (Overview, Work, Talk, Settings; deviation from the proposed Activity tab explained in §2) |
| Every inspector action still available; duplicates only with a reason; no new commands or permissions                       | PASS (two deliberate duplicates, §2)                                                            |
| Selected employee and active tab preserved; predictable tab navigation                                                      | PASS (tab in the address)                                                                       |
| Missing provider configuration handled honestly; empty states without fake examples                                         | PASS                                                                                            |
| Readiness from real state; not a score; warnings say what to do                                                             | PASS                                                                                            |
| #25: approvals discoverable and reachable from modals without bypassing safety                                              | PASS, with the stated policy for confirmations (visible; reachable after answering)             |
| #25 tests: task drawer, form dialog, confirmation, keyboard only, Escape, focus return, no accidental decision or dismissal | PASS                                                                                            |
| Modal focus trapping preserved                                                                                              | PASS, and strengthened (two defects found and fixed, §5)                                        |
| Phone layouts: 390, 430, 390 landscape, tablet, desktop; 44 px; no overflow; no scroll traps; tabs fit                      | PASS (emulated only)                                                                            |
| Real-device checklist prepared; session status stated                                                                       | PASS (checklist); the session itself is **NOT DONE**, pending founder validation                |
| Architecture preserved; no new persistence, polling, backend, duplicate employee state                                      | PASS                                                                                            |
| Performance vs R4; no leaks over repeated open/close                                                                        | PASS                                                                                            |
| Regression tests added (§9)                                                                                                 | PASS                                                                                            |
| Unit, typecheck, lint, format, production build                                                                             | PASS                                                                                            |
| Full browser suite three times; failures reported                                                                           | PASS: 16/16 three times, after four runs lost to a harness defect that was found and fixed (§9) |
| Out of scope respected (R6–R8, backend, #18, #19, #24, tap-to-walk, ratings, AI changes, HUD redesign)                      | PASS                                                                                            |
| Nothing committed, tagged, branched or pushed                                                                               | PASS                                                                                            |

## 12. Recommendation for R6

Proceed to R6 (delegation / New work). R5 gives it its entry point: the card's "Give work" and the Work
tab are where one-person work starts today, and the readiness block already says whether a person can take
it. Suggested inclusions for your approval: decide whether the Activity-tab question (§2) should be
revisited once delegation shows what "work history" needs; run the real-device checklist first if you can,
since the bottom card and the tab bar are the two things most likely to need adjusting on a real phone.
