# UI/UX blueprint

A proposal for review. Nothing here is built. Current behaviour is described in the
[audit](UI_REDESIGN_AUDIT.md).

Tags: **[exists]** uses current commands and screens' logic; **[new UI]** presentation only;
**[needs approval]** needs a new command, stored data, legal text or a changed behaviour.

## 1. Model

**The office is the app. Everything else is a sheet over it.**

- The office is mounted once and stays mounted.
- Opening anything shows a sheet; closing it returns to the same spot, zoom and person.
- Every existing URL keeps working. The address says which sheet is open.
- Walking is optional. Everything reachable by walking is reachable by clicking or tapping.
- Show what needs the founder; hide the rest until asked.

| Surface    | Use                                           | Desktop                           | Phone                            |
| ---------- | --------------------------------------------- | --------------------------------- | -------------------------------- |
| HUD        | Four persistent controls                      | Corners                           | Corners and bottom               |
| Card       | Quick glance at a person or object            | Docked, 320px                     | Bottom sheet, about 40% height   |
| Side sheet | Profile, room, approvals                      | Right, 420px, office stays live   | Bottom sheet, expandable to full |
| Full sheet | Boards, tables, objective builder, run detail | Centred, office dimmed and paused | Full screen                      |
| Dialog     | Confirm or a short form                       | Existing `Dialog`                 | Existing                         |

Cards and sheets are docked, not floating above sprites, so Phaser does not have to stream screen
positions to React.

## 2. Navigation

```
┌──────────────────────────────────────────────────────────┐
│ [▣ Company ▾]                       [! Needs you 2]      │
│                                                          │
│                     the office                           │
│                                                          │
│ [People]              [+ New work]           [− zoom +]  │
└──────────────────────────────────────────────────────────┘
```

| Control       | Contains                                                                                                                |
| ------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **Company**   | Settings, History (runs, activity), Projects, Tasks, Meetings, Help and tutorial, Export                                |
| **Needs you** | Pending approvals first, then failed or blocked work, then unread notifications. Badge counts only items needing action |
| **People**    | Roster with live status and search. Choosing someone moves the camera and opens their card                              |
| **New work**  | The delegation flow (section 6)                                                                                         |

No sidebar, top bar or breadcrumbs. `Ctrl/⌘+K` search is a later option, not part of this plan.

### Office objects

| Click                              | Opens                                                 |
| ---------------------------------- | ----------------------------------------------------- |
| Employee                           | Card, then profile                                    |
| Department door or board           | Department sheet: people, objective, lead, open tasks |
| Management project board           | Projects                                              |
| Meeting room or screen             | Meetings, schedule, in-progress meeting               |
| Reception desk                     | Office guide: tutorial, setup checklist **[new UI]**  |
| Empty desk, coffee machine, arcade | A one-line label. No panel, and no invented functions |

Every board that opens something shows a small visible affordance; users should not have to
discover it by clicking furniture at random.

### Route mapping

| Route                                                            | Becomes                                                                                                         |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `/`                                                              | The office (the dashboard's attention items move to "Needs you") **[needs approval: changes the landing page]** |
| `/office`                                                        | Same as `/`                                                                                                     |
| `/employees`, `/workforce`                                       | People sheet, with workload filters                                                                             |
| `/workforce/departments/:id`                                     | Department sheet                                                                                                |
| `/workforce/plans/:id`                                           | Objective full sheet                                                                                            |
| `/approvals`                                                     | Needs-you sheet                                                                                                 |
| `/runs`, `/runs/:id`, `/activity`                                | History full sheets                                                                                             |
| `/projects`, `/projects/:id`, `/tasks`, `/meetings`, `/settings` | Full sheets                                                                                                     |
| `?task=`                                                         | Task drawer over whatever is open **[exists]**                                                                  |

## 3. Entrance and welcome

Shown once, to a new workspace only. A workspace with any project, task or run skips it.

1. **Entrance.** A still or gently animated view of the office exterior or reception, the product
   name, one sentence ("Your company, with AI employees you direct"), and **Enter**. Loading
   progress appears here, covering the measured 1–6s load with something honest.
2. The camera settles at reception.

## 4. HR-led onboarding

The guide is a character at reception, labelled **"Office guide"**. It is scripted, is not one of
the five employees, creates no employee record and never claims to think or work.

| Step                     | Content                                                                                                            | Notes                                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Welcome                | Two sentences and what happens next                                                                                | **[new UI]**                                                                                                                                                |
| 2 Company                | Company name, required, 1–120 characters                                                                           | **[needs approval]** no rename command exists. Further details (industry, description) have nowhere to be stored and nothing that would use them: leave out |
| 3 Terms and privacy      | Links, one required checkbox, version shown                                                                        | **[needs approval]** you must supply the legal text; none should be generated here. A local flag is not a legal record                                      |
| 4 How your team works    | Three cards: they use a real model you connect; everything they propose is checked; sensitive actions wait for you | **[new UI]** also state: work runs only while this app is open, and data stays in this browser                                                              |
| 5 Connect AI (skippable) | Checklist: provider service running → key or connection → choose who gets AI access                                | **[exists]** per step. Access is enabled per person with the grants visible; never silently for everyone                                                    |
| 6 Enter                  | Short walk into the office                                                                                         |                                                                                                                                                             |

Rules: skippable except step 3; resumable; reachable again from Help; fully usable by keyboard
and screen reader as an ordinary form beside the art. Completion is a per-browser preference, so no
schema change; the trade-off is that a new browser asks again.

### Tutorial (after entry)

Four coach marks, each dismissed by doing the thing: click a person → open "Needs you" →
"New work" → move around (shows keys or touch controls to match the device). Replaces the current
keyboard-help dialog.

## 5. Employee interaction

### Card (first click)

Portrait, name, role, department, one status line with its reason, current task or run, and at
most three actions: **Give work**, **Chat**, **Open profile**. If something waits on the founder,
that replaces the first action.

### Profile (side sheet, four tabs)

| Tab          | Contents                                                                                      | Source                                  |
| ------------ | --------------------------------------------------------------------------------------------- | --------------------------------------- |
| **Now**      | Current run with phase and step, waiting reason, stop; open assignments; pending proposals    | [exists]                                |
| **Work**     | Tasks (assign, reassign), run history, deliverables                                           | [exists]                                |
| **Chat**     | Message history and composer; what they did with the last message                             | [exists]                                |
| **Settings** | Description, skills (read-only), AI model and instructions, access and grants, limits, rename | [exists]; skills editing does not exist |

Meetings appear under Now when relevant. Readiness problems show once, at the top, with a single
"Set up" action instead of repeating in several places.

## 6. Delegation: "New work"

| Step        | Founder does                                                                                            | Behind it                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 1 Describe  | Writes the objective; optional instructions                                                             | [exists]                                                                                          |
| 2 Context   | Picks a project, or names a new one; picks everyone, a department or people                             | [exists] `createProject` is called at step 4, so abandoning leaves nothing behind                 |
| 3 Recommend | "Suggest a team" (AI coordinator) or add by hand                                                        | [exists] `draftWithCoordinator`; needs one configured employee, otherwise manual only, and say so |
| 4 Review    | Per assignment: owner, why, dependencies, readiness, what they may do, what needs approval. Edit freely | [exists] `createPlan`/`updatePlan`, `validatePlan`, `planWarnings`                                |
| 5 Confirm   | **Launch**                                                                                              | [exists] `launchPlan`                                                                             |

After launch the sheet closes and the office shows who started. Quick one-person work stays on the
profile ("Give work"): a task, or an instruction.

The UI offers at most 8 assignments, matching the current limit. It never starts anything without
the launch or start action.

## 7. Monitoring and review

### One status language, in the office and the interface

| State                    | Marker                                                   | Motion           | Source                                                             |
| ------------------------ | -------------------------------------------------------- | ---------------- | ------------------------------------------------------------------ |
| AI working               | Working bubble                                           | Typing           | Live run only                                                      |
| Task in progress, no run | Small "assigned" tag                                     | None             | **[needs approval]** today this also types                         |
| Waiting for approval     | Amber hourglass                                          | One gentle pulse | [exists]                                                           |
| Failed, not yet seen     | Red mark                                                 | None             | **[new UI]** derived from run records; "seen" kept as a preference |
| Blocked                  | Orange exclamation                                       | None             | [exists]                                                           |
| Suspended                | Grey pause                                               | None             | [exists]                                                           |
| In meeting               | Meeting bubble; approval or failure still takes priority | None             | **[needs approval]** priority change                               |
| Available                | Nothing                                                  | None             |                                                                    |

Colour is always paired with a shape. An off-screen person who needs the founder gets an edge
indicator; the "Needs you" badge covers the rest.

### Approvals

Needs-you → request → what, who, why, the exact change, expiry → **Approve** or **Reject**, using the
current confirmation flow. No one-tap approval from the office floor.

### Failures

Show the existing failure category, what did and did not happen (confirmed actions), and the
actions the runtime already allows. Never retry automatically.

### Deliverables and reports

A reading view: **their report** and **what was actually done** side by side (stacked on phone),
keeping the unverified-claim warning. Objective reports keep the decided / reported / suggested
separation. File artefacts and export do not exist; do not show controls for them.

## 8. Secondary functionality

- **Meetings:** meeting room → upcoming, schedule, start, preparation updates, decisions, summary.
- **Departments:** room sheet; objective and lead editable.
- **Notifications:** inside Needs you; desktop alerts toggle moves to Settings.
- **Settings:** Appearance (theme, office quality, reduced motion), AI provider, Data, Storage.
- **Account:** one honest line, "Local workspace, saved in this browser". No billing placeholder:
  there is nothing to bill and no account to manage.

## 9. Input

| Intent       | Mouse and keyboard              | Touch                                              |
| ------------ | ------------------------------- | -------------------------------------------------- |
| Open         | Click; or walk and press E      | Tap                                                |
| Look around  | Drag **[new]**                  | Drag **[new]**                                     |
| Zoom         | Wheel **[new]**, +/−, buttons   | Pinch **[new]**, buttons                           |
| Move founder | WASD, arrows; click floor later | Tap floor later; walk pad optional, off by default |
| Close        | Escape                          | Swipe down or close button                         |

Zoom stays in whole steps so pixel art stays crisp. With a sheet open the camera offsets so the
selected person stays visible.

## 10. Empty, error and recovery states

Boot, storage-error and recovery screens keep their behaviour and gain the new styling. Save
warnings and cross-tab conflicts remain persistent banners over the office. If the canvas fails,
the People list and all sheets still work.

## 11. Decisions needed from you

1. Office as the landing page, dashboard retired once parity is reached?
2. Company name command for onboarding: approve a new founder-only command?
3. Terms and privacy: who writes them, and is a local acceptance flag enough for now?
4. Stop the typing animation for task status without a live run?
5. Is phone support "view and review on that device's own data" for now? Real phone use needs the
   hosted backend.
