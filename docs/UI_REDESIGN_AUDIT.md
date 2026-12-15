# UI redesign audit (Phase 0)

Audit date 2026-12-05, `master` at `0a8daed`. No source, style, scene, dependency or schema was
changed. Companion documents: [blueprint](UI_UX_BLUEPRINT.md), [design system](UI_DESIGN_SYSTEM_PROPOSAL.md),
[performance](UI_PERFORMANCE_STRATEGY.md), [roadmap](UI_REDESIGN_ROADMAP.md).

**How to read the evidence.** "Code" means read in the source. "Measured" means observed in
headless Chrome on one Windows machine (details in the performance document). Nothing was tested
on a physical phone or tablet, in Safari or in Firefox. Live model calls were not made.

**Baseline.** `vitest run`: 90 files and 1,131 tests passed, 3 files and 6 tests skipped.
`tsc -b` passed. Production build passed. Lint, database tests and `scripts/browser/*` were not run.

## 1. Headline

The product underneath is much stronger than the interface in front of it. Commands,
authorization, approvals, the agent runtime, coordination plans and deliverables exist and are
tested. The office is a working renderer with a clean one-way boundary. What is missing is the
experience the vision describes: the office is one page of a conventional dashboard app.

## 2. Frontend architecture

### 2.1 Structure

React 19, TypeScript, React Router, Zustand, Tailwind v4, Phaser 3.90, Vite. Layers are enforced
by ESLint ([eslint.config.js](../eslint.config.js)): `domain/` is pure, `game/` cannot import React,
stores or commands, only `commands/` writes business state, only `services/storage` touches
IndexedDB.

### 2.2 Routes ([routes.tsx](../src/app/routes.tsx))

All routes render inside one `AppShell` (sidebar, top bar, save banner, routed page, task drawer,
toasts).

| Route                                                              | Page                             | Role today                                                   |
| ------------------------------------------------------------------ | -------------------------------- | ------------------------------------------------------------ |
| `/`                                                                | Dashboard                        | **Landing page.** Ten metric cells, projects, team, activity |
| `/office`                                                          | Office                           | Canvas plus a 22rem inspector rail                           |
| `/workforce`, `/workforce/departments/:id`, `/workforce/plans/:id` | Workforce, department, objective | Coordination                                                 |
| `/employees`                                                       | Roster                           | Overlaps Workforce and the dashboard                         |
| `/approvals`                                                       | Requests and execution log       |                                                              |
| `/runs`, `/runs/:id`                                               | Agent runs                       |                                                              |
| `/projects`, `/projects/:id`                                       | Projects                         |                                                              |
| `/tasks`, `/meetings`, `/activity`, `/settings`                    |                                  |                                                              |

Pages are imported statically. The only code split is Phaser, loaded on first office mount.

### 2.3 Stores

| Store              | Holds                                     | Writer           |
| ------------------ | ----------------------------------------- | ---------------- |
| `workspaceStore`   | One immutable `WorkspaceState`            | `commands/` only |
| `runStore`         | Agent runs                                | Run recorder     |
| `appStore`         | Boot phase, save status                   | Lifecycle        |
| `uiStore`          | `selectedEmployeeId`, `activeProjectId`   | UI               |
| `preferencesStore` | Theme, sidebar collapsed (`localStorage`) | UI               |
| `toastStore`       | Toasts                                    | UI               |

### 2.4 Rendering patterns

- About two dozen components subscribe to the **whole** workspace with
  `useWorkspace((state) => state)` (office page and inspector, dashboard, boards, drawers, most
  feature pages). Any change anywhere re-renders them. See performance finding P6.
- `OfficePage` protects the canvas: it keeps the same view-model object while nothing visible
  changed ([OfficePage.tsx](../src/features/office/OfficePage.tsx)). This is good and should stay.
- `useAgentPresence` recomputes presence per consumer from five subscriptions.

### 2.5 Components and design system

There is a real, small system in `src/components/` (Button, Dialog, Popover, DropdownMenu, Tabs,
Tooltip, Field, Badge, Avatar, StatusIndicator, EmptyState, focus-trap hooks) and theme tokens in
[styles/index.css](../src/styles/index.css) for dark and light. It is worth keeping. Gaps: no side
sheet or bottom sheet primitive (the task drawer is bespoke), and no touch size variants.

### 2.6 Responsive layout

- At 1024px and above: sidebar (240px, collapsible to 60px) plus the page.
- Below 1024px: the sidebar becomes a drawer. The office stacks canvas (`62vh`) over the inspector.
- Measured: no horizontal overflow at 1440, 1280, 820, 844×390 or 390.

### 2.7 Navigation and settings

Sidebar: 10 destinations in two groups plus Settings and a team strip. Top bar: breadcrumb,
notifications, theme toggle. Workspace menu: Settings and Export. Settings tabs: Appearance,
AI provider, Workspace data, Storage.

## 3. Phaser office

| Topic              | Finding (code unless stated)                                                                                                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scenes             | One: [OfficeScene.ts](../src/game/scenes/OfficeScene.ts), about 480 lines. No boot or preload scene                                                                                                                   |
| Renderer           | `Phaser.AUTO`, `pixelArt`, `roundPixels`, `Scale.RESIZE`. No frame cap. Audio and FX pipelines left at their defaults                                                                                                 |
| Camera             | Integer zoom 1–3, default 2 when the canvas is 720px or wider, else 1. Follows the founder with bounds. No drag pan, wheel zoom or pinch. The product spec §5.1 lists these; they do not exist                        |
| Device pixel ratio | Not applied. Backing store equals CSS size (measured at DPR 1, 2 and 3), and the browser upscales                                                                                                                     |
| Coordinates        | 2:1 isometric, 64×32 tiles, pure functions in [isoMath.ts](../src/game/iso/isoMath.ts), painter's-order depth. 26×18 tile floor                                                                                       |
| Movement           | Founder only: WASD, arrows or a four-button touch pad, with collision. No click or tap to walk, no pathfinding                                                                                                        |
| Employees          | Always seated. They type, or show a status bubble. A meeting moves them to a chair instantly                                                                                                                          |
| Interaction        | Nearest object plus E/Enter/Space; or click/tap anything interactive from any distance. Targets: employees, empty desks, doors, project and department boards, meeting screen, reception desk, coffee machine, arcade |
| Assets             | All generated in code at start-up. No image files ([ASSETS.md](ASSETS.md)). Portraits in React use the same character art                                                                                             |
| React bridge       | Game → app: typed event bus. App → game: `GameHandle` (`setViewModel`, `select`, `zoomBy`, `setVirtualDirection`, `setBackdrop`, `destroy`). The scene holds no business data                                         |
| Lifecycle          | Created per `OfficeCanvas` mount and destroyed on unmount, so leaving the office loses founder position and zoom and rebuilds every texture                                                                           |
| Cleanup            | The app's own listeners are removed. Phaser's are not all removed (performance finding P2)                                                                                                                            |
| Accessibility      | Keys are bound to the focused office element only; the inspector roster is a non-canvas path                                                                                                                          |

The scene is sound. **Nothing found justifies rebuilding it.** It needs camera controls, pointer
input, a few new handle methods and configuration changes.

## 4. Existing product functionality

"Office today" is what the inspector already offers.

| Capability        | What actually exists                                                                                                                                                        | Office today                     | Best exposure in the redesign                      |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------- |
| Employees         | Five seeded. Rename only. **No hire, remove, or edit of role or skills**                                                                                                    | Roster, profile                  | Click the person                                   |
| Departments       | Five fixed. Objective and lead editable (`updateDepartment`). Capacity and workload derived                                                                                 | Room panel, link out             | Click the room or its board                        |
| Projects          | Create, edit, lifecycle transitions, delete, progress                                                                                                                       | Board shows counts, links out    | Management project board → sheet                   |
| Tasks             | Create, edit, assign, reassign, status, block, delete, **dependencies**, deadlines, priority, kanban                                                                        | Assign and reassign from profile | Profile, department board, task drawer             |
| Assignment rules  | `checkAssignment`: department match unless allowed; one active task per person                                                                                              | Enforced                         | Unchanged                                          |
| Coordination      | Objective → draft (manual or **AI coordinator proposes assignments**) → review readiness → launch → driver starts runs as dependencies complete → report. Max 8 assignments | Only per-employee list           | The central "New work" flow                        |
| Agent execution   | Browser runtime, one run per employee, tools through identity-bound gateways, cost and token limits                                                                         | Instruct, Talk                   | Profile                                            |
| Run history       | Separate versioned store; list, detail, steps, usage, failure classification                                                                                                | Recent runs                      | Profile "Work" and a history sheet                 |
| Approvals         | Founder-only decisions, expiry (default 24h), execution log                                                                                                                 | A count and a link               | Persistent attention control plus in-office marker |
| Notifications     | In-app centre, deduplicated events, optional desktop alerts while the tab is hidden                                                                                         | Top bar                          | Merged attention tray                              |
| Meetings          | Records: schedule, start, complete, cancel; **read-only preparation runs**; founder decisions and follow-ups. No simulated conversation                                     | Meeting room panel               | Meeting room                                       |
| Employee settings | Access status and grants (`AccessDialog`); provider, model, instructions, limits (`AgentConfigDialog`)                                                                      | Both                             | Profile "Settings"                                 |
| Messages          | Persisted founder ↔ employee messages that can start a run                                                                                                                  | Talk                             | Profile "Chat"                                     |
| Deliverables      | Per run: summary, findings, recommendations, evidence, unverified-claim warning. **No files or artefacts; no deliverable export**                                           | Via run card                     | A review view with evidence beside claims          |
| Reports           | Plan report (decided, reported, suggested, outstanding) and meeting summary                                                                                                 | None                             | Objective view                                     |
| Activity          | Append-only log with filters                                                                                                                                                | Recent per employee              | Secondary sheet                                    |

### Does not exist

Do not design as though these are present:

- Onboarding, an HR character, a tutorial beyond one keyboard-help dialog.
- Any way to change the company name (it is displayed; no command writes it) or store company details.
- Terms, privacy policy or acceptance records.
- Accounts, sign-in, billing in the browser app. The Supabase backend (Phase 2.9 G1–G3) is local
  only and **not connected to the frontend**.
- Work that continues with the app closed. Runs execute in the browser tab; a reload marks them
  interrupted, and runs waiting for approval are re-attached.
- Sync between devices. Data is IndexedDB in one browser.

### Truthfulness gaps in the office

These matter because of the "no fake activity" rule.

1. **Typing without AI work.** A person types and shows "working" when a task is merely
   `in_progress`, even with no run ([EmployeeSprite.ts](../src/game/entities/EmployeeSprite.ts),
   `working`). It is intentional Phase 1 behaviour, but now reads as an AI working when none is.
2. **Failed ad-hoc runs are invisible.** `deriveAgentPresence` returns running, waiting,
   unavailable, blocked-assignment or nothing. A failed instruction leaves no mark.
3. **A meeting hides everything else.** The meeting bubble replaces "waiting for your approval".

## 5. UX problems

| #   | Problem                                                                                                                                                    | Evidence                             |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| U1  | The office is not the product: `/` is a dashboard and the office is the second of ten destinations                                                         | Code, screenshots                    |
| U2  | Three layers of chrome. The canvas gets 54% of a 1440×900 window and 48% of 1280×720                                                                       | Measured                             |
| U3  | Overlapping destinations: Dashboard, Workforce, Employees, Runs and the sidebar strip all answer "who is doing what"                                       | Code                                 |
| U4  | Many inspector actions navigate away, which destroys the office                                                                                            | Code                                 |
| U5  | First real AI work needs: start a service in a terminal, add a key, then **per employee** choose provider and model and enable access. Nothing guides this | Code, screenshot of "cannot run yet" |
| U6  | The welcome is a keyboard cheat sheet, and shows keyboard instructions on touch devices too                                                                | Code                                 |
| U7  | Finding someone means walking or using a list; choosing from the list does not move the camera, so the selected person may be off screen                   | Code                                 |
| U8  | The employee profile is one long column (1,180px of content in an 834px panel) with eight or more sections; "Instruct" shows two stacked back bars         | Measured, screenshot                 |
| U9  | An objective needs an existing project before it can launch                                                                                                | Code, screenshot                     |
| U10 | The sidebar badge is the main "you must act" signal; removing the sidebar needs a replacement first                                                        | Code                                 |
| U11 | Implementation vocabulary reaches the user: Runs, Execution log, Workforce, grants                                                                         | Screenshots                          |
| U12 | On phones the inspector sits below the canvas, so tapping a person changes content partly out of view; the walk pad covers a large part of the floor       | Screenshot                           |
| U13 | Escape does not close the inspector; the intro dialog declares `role="dialog"` without the shared focus handling                                           | Code                                 |

## 6. Architecture constraints

1. Keep the one-way flow: intent → command → domain rule → store → view.
2. Phaser stays a renderer. New abilities arrive as `GameHandle` methods and bus events.
3. The canvas must become **persistent** (mounted in the shell) for the office to be the primary
   interface. This is the main structural change.
4. Keep every URL. Notification targets, task links (`?task=`), tests and browser scripts depend
   on them.
5. Authorization, approvals and the runtime stay untouched. UI calls the same commands.
6. Anything stored in the workspace snapshot changes a versioned schema with migrations. Onboarding
   should not require one without approval.
7. Layout facts are domain data validated by `validateOfficeLayout`; changing rooms or desks is not
   a cosmetic edit.
8. The provider service accepts loopback only. AI work is limited to the machine running it.

## 7. Performance and device findings (summary)

Full numbers in [UI_PERFORMANCE_STRATEGY.md](UI_PERFORMANCE_STRATEGY.md).

- Frame pacing is healthy on this machine's GPU, including 6× CPU throttling.
- Texture memory is about four times what the art needs, because of unused FX render targets.
- Every office visit retains a WebGL context object and listeners.
- The office renders continuously at the display's refresh rate even when nothing moves.
- Without a GPU, a desktop-sized canvas saturates the main thread.
- The task board does not scale: 500 tasks made an unrelated command take 116ms median (dev build).
- The largest mobile risk is not rendering: a phone has its own empty local workspace and cannot
  reach the AI service.

## 8. Retain, redesign, remove

**Retain:** domain, commands, runtime, storage, bridge, isometric maths, collision, procedural art,
portraits, theme tokens, shared primitives, dialogs for existing actions, the evidence-versus-claim
presentation of deliverables, boot and recovery screens.

**Redesign:** shell and navigation, home, office HUD and inspector, employee profile, objective
flow, first-run experience, attention signals, in-office status language, touch interaction.

**Remove (only after the replacement ships and is tested):** permanent sidebar, top bar and
breadcrumbs on the office, dashboard as landing page, sidebar team strip, the large controls and
rooms lists in the inspector, the keyboard-only intro dialog. No working capability is removed.
