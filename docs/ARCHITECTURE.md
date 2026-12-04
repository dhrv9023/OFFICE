# Project HQ — Architecture

## 1. Principles

1. **Domain first.** Business rules live in pure TypeScript with no React, Phaser or browser APIs.
2. **Single source of truth.** Zustand stores (hydrated from IndexedDB) own all employee, department, project, task, activity and notification data.
3. **Phaser is a renderer.** It reads a snapshot, renders, and emits _intents_. It never mutates domain data. It owns only ephemeral view state (pixel position, current animation frame, camera).
4. **One-way flow.** Intent → command → domain rule → store → (React re-render, Phaser view update, persistence).
5. **Services behind interfaces.** Persistence and (future) AI execution are injected via interfaces.

## 2. Layers

```
┌────────────────────────────────────────────────────────────┐
│ UI layer (React)      components/, features/*/ui           │
│   dumb presentational + feature containers; no rules       │
├────────────────────────────────────────────────────────────┤
│ Application layer     stores/, commands/                   │
│   Zustand slices; commands orchestrate domain + services   │
├───────────────┬────────────────────────────────────────────┤
│ Game layer    │ Domain layer (pure TS)                     │
│ (Phaser)      │   entities, rules, selectors, seed data    │
│ game/         │   domain/                                  │
├───────────────┴────────────────────────────────────────────┤
│ Services layer        services/                            │
│   StorageService (IndexedDB), AgentService (stub), Clock   │
└────────────────────────────────────────────────────────────┘
```

Dependency rule: arrows only point downward/inward. `domain/` imports nothing from other layers. `game/` imports from `domain/` (types only) and `bridge/`. React imports stores and commands. Nothing imports React or Phaser except their own layers.

## 3. Directory layout

```
project-hq/
├─ docs/
├─ public/
├─ src/
│  ├─ app/                    # App shell, providers, boot/hydration, error boundary
│  ├─ domain/                 # PURE TS
│  │  ├─ types/               # Employee, Department, Project, Task, ActivityEvent, Notification
│  │  ├─ rules/               # task transitions, status derivation, progress, validation
│  │  ├─ seed/                # departments, employees, office layout definition
│  │  └─ ids.ts
│  ├─ stores/
│  │  ├─ internal/            # the writable workspace store (commands only)
│  │  ├─ workspace.ts         # read-only access + React hook
│  │  ├─ selectors.ts         # pure queries and derived values
│  │  └─ uiStore.ts           # selection (ephemeral, not business state)
│  ├─ commands/               # handlers/ (pure), createCommands (binding), execution, reads, index (wired instance)
│  ├─ runtime/                # agent runtime (2.0–2.1): lifecycle, runtime, tools, provider port, proposals — capabilities injected
│  ├─ providers/              # model provider adapters (2.1: Gemini), behind ModelProvider
│  ├─ services/
│  │  ├─ storage/             # StorageService interface + IndexedDB impl + migrations
│  │  └─ providerService.ts   # write-only client for the local provider service (2.1); no keys in the browser
│  ├─ bridge/                 # Typed event bus + Phaser<->store adapter
│  ├─ game/                   # PHASER ONLY
│  │  ├─ createGame.ts
│  │  ├─ scenes/              # BootScene, OfficeScene
│  │  ├─ entities/            # EmployeeSprite, DeskZone, RoomZone
│  │  ├─ systems/             # Navigation, Camera, Animation
│  │  └─ assets/              # procedural texture generators
│  ├─ features/               # React feature modules
│  │  ├─ office/              # OfficeView (mounts Phaser), controls
│  │  ├─ employees/           # roster, profile panel
│  │  ├─ projects/            # switcher, create dialog, progress
│  │  ├─ tasks/               # board, list, create/edit dialog
│  │  ├─ activity/            # feed
│  │  └─ notifications/       # toasts + center
│  ├─ components/             # reusable UI primitives (Button, Dialog, Badge, EmptyState ...)
│  ├─ hooks/
│  └─ styles/
(tests are co-located: `foo.ts` + `foo.test.ts`)
```

## 4. Data models (implemented in Phase 1.1)

Source of truth: `src/domain/types/`. All fields are `readonly`; state is never mutated in place.

**Identifiers** are strings with a kind prefix encoded in the type (`type TaskId = \`task_${string}\``), so IDs of different kinds cannot be mixed up at compile time. New IDs come only from an injected `IdGenerator` (`services/ids.ts`in production: prefix + UUID;`createSequentialIdGenerator`in tests). **Timestamps** are ISO-8601 UTC strings from an injected`Clock`. A project **deadline** is a calendar day, `YYYY-MM-DD`.

| Entity          | Fields                                                                                                                                    |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `Department`    | `id`, `name`, `description`, `color` (hex), `roomId`                                                                                      |
| `Employee`      | `id`, `name`, `role`, `departmentId`, `description`, `skills[]`, `currentTaskId`, `deskId`, `avatarId`, `createdAt`                       |
| `Project`       | `id`, `name`, `description`, `category`, `objectives[]`, `requirements[]`, `priority`, `status`, `deadline`, `createdAt`, `updatedAt`     |
| `Task`          | `id`, `projectId`, `departmentId`, `assigneeId`, `title`, `description`, `priority`, `status`, `dependencies[]`, `createdAt`, `updatedAt` |
| `ActivityEvent` | `id`, `actorId`, `eventType`, `description`, `projectId`, `taskId`, `employeeId`, `timestamp`                                             |
| `Notification`  | `id`, `title`, `message`, `type`, `relatedEntityId`, `isRead`, `createdAt`                                                                |

Enumerations: `Priority` = low · medium · high · critical. `ProjectStatus` = planning · active · on_hold · completed · archived. `ProjectCategory` = web_app · mobile_app · website · api_service · internal_tool · other. `TaskStatus` = todo · in_progress · in_review · blocked · done · cancelled. `NotificationType` = info · success · warning · error.

Supporting types:

- `Actor` — `{kind:'user'} | {kind:'agent', employeeId} | {kind:'system'}`; stored on events as `ActorId` (`'user' | 'system' | EmployeeId`).
- `Result<T, E>` — `{ok:true, value} | {ok:false, error}`. Rules and commands return it instead of throwing.
- `DomainError` — union discriminated by `code`: `validation`, `not_found`, `invalid_reference`, `duplicate_id`, `invalid_transition`, `assignment_rejected` (with `reason`), `dependency_cycle` (with `cycle`), `dependencies_incomplete` (with `blockedBy`), `conflict` (with `reason`), `invalid_actor`. Every variant carries a user-presentable `message`.
- `WorkspaceState` — the whole durable business state as one immutable value: `departments`, `employees`, `projects`, `tasks` (maps by ID) plus `activity[]` and `notifications[]`.
- `OfficeLayout` — rooms, doors, desks and waypoints in isometric tile coordinates (static data, not part of `WorkspaceState`).

**Relationships**: Department 1—N Employee; Department 1—1 Room; Employee 1—1 Desk; Project 1—N Task; Task → Department (owning discipline); Task → Employee (assignee, optional); Task N—N Task (dependencies, same project, acyclic). Events and notifications reference entities by ID.

### Business rules (`src/domain/rules/`, all pure)

- **Task workflow** (`taskTransitions.ts`) — explicit table: todo → in_progress · blocked · cancelled; in_progress → in_review · blocked · todo · cancelled; in_review → done · in_progress · blocked · cancelled; blocked → todo · in_progress · cancelled; done and cancelled are terminal (no reopening). Starting work additionally requires an assignee who is free and resolved dependencies.
- **One active task per employee** (`employeeStatus.ts`) — "active" = in_progress or in_review. Queued and blocked tasks do not occupy anyone.
- **Employee work status** (derived, never stored) — active task in progress → `working`; in review → `reviewing`; no active task but a blocked one → `blocked`; otherwise `idle`.
- **Work status vs presence** — presence (at desk, in a meeting, on a break) cannot be derived from tasks and is _not_ modelled yet. When it arrives (Phase 1.6) it is a second, explicit axis next to work status, never a replacement for it.
- **`Employee.currentTaskId`** — the employee's active task. It is stored, but written in exactly one place (`syncCurrentTasks`, run by every command that changes tasks) and checked by `validateWorkspace`, so it cannot drift.
- **Project lifecycle** (`projectTransitions.ts`) — explicit table: planning → active · on_hold · archived; active → on_hold · completed · archived; on_hold → active · planning · archived; completed → active · archived; archived → planning · active. Completing needs every task closed; completed projects take no new tasks; archived projects accept only a restoring status change. Never automatic (TD-39).
- **Project progress** (`projectProgress.ts`) — done ÷ (total − cancelled) × 100, rounded; 0% when there are no counted tasks.
- **Assignment** (`assignment.ts`) — assignee must be in the task's department unless `allowCrossDepartment: true` is passed; closed tasks cannot be assigned; an active task can only be handed to someone free; an active task cannot be unassigned.
- **Dependencies** (`dependencies.ts`) — distinct existing tasks of the same project, never the task itself, never a cycle. A dependency is resolved only when **done**. A cancelled prerequisite keeps its dependents from starting (`dependencies_incomplete`, with the cancelled IDs listed); the explicit waiver is to remove or replace the dependency with `updateTask`. Cancelling a task that others depend on raises a warning notification naming how many are now stranded.
- **Validation** (`validation.ts`) — field validators accept `unknown` and return normalised values; unknown properties are dropped.
- **Integrity gate** (`workspaceIntegrity.ts`) — `buildWorkspace` / `validateWorkspace` check duplicate IDs and every relationship and invariant. Used for seed data, the saved workspace on startup and import files (via `restoreWorkspace`, §7).

## 5. Phaser ↔ React communication

Two channels with strictly different directions.

### 5.1 Store → Phaser (state down) — implemented in 1.5

`bridge/officeViewModel.ts` builds an `OfficeViewModel` from `WorkspaceState` (employees with seat, department colour, derived work status; selected employee). `OfficePage` rebuilds it on store changes but keeps the same object while nothing the office shows changed (`sameOfficeViewModel`), and `OfficeCanvas` pushes it with `handle.setViewModel`. The scene diffs: spawns, updates or removes employee sprites. It never reads a store.

### 5.2 Phaser → React (intents up) — implemented in 1.5

`bridge/gameEvents.ts` is the whole contract: `scene.ready`, `scene.error`, `player.moved` (on tile change only), `interaction.focus`, `interaction.hover`, `interaction.activate` (with `source: 'keyboard' | 'pointer'`), `camera.zoom`. Targets are typed (`employee`, `desk`, `room_entrance`, `object`) and carry IDs only. `OfficePage` decides what they mean: today, selection (`uiStore.selectEmployee`) and a details panel built from store data. Phase 1.6 attaches commands here.

### 5.3 Lifecycle

`OfficeCanvas` creates the game once per mount (lazy import, StrictMode-safe: a cancelled first mount never creates a game), destroys it on unmount, reads callbacks through refs so re-renders never recreate the scene, and owns focus: keys only drive the founder while the office element has focus. Verified in the browser: one canvas after repeated route changes, unchanged window-listener counts, no canvas after leaving.

### 5.4 What Phaser owns vs. what it must not own

| Phaser owns (ephemeral)             | Store owns (truth)                             |
| ----------------------------------- | ---------------------------------------------- |
| sprite x/y, facing, animation frame | employee status, current task, desk assignment |
| camera pan/zoom                     | selected employee                              |
| tweens, particles, hover state      | tasks, projects, notifications, activity       |

Reloading must reproduce the same office from the store alone (sprites snap to the place implied by status).

## 6. Application layer (implemented in Phase 1.1)

### One canonical state

All durable business data lives in a single `WorkspaceState` value inside one Zustand vanilla store (`stores/internal/workspaceStore.ts`). Separate stores per entity were rejected: a task change must update the task, the assignee's `currentTaskId`, the activity log and notifications together, and several stores would let subscribers observe the gap between those writes. The store contains data only — no actions.

- `stores/workspace.ts` — read-only API: `useWorkspace(selector)`, `getWorkspace()`, `subscribeWorkspace(listener)`.
- `stores/selectors.ts` — pure queries, including the derived values (`selectEmployeeStatus`, `selectProjectProgress`, `selectEmployeeSummaries`, `selectUnreadNotificationCount`). Derived values are never stored.
- `stores/uiStore.ts` — transient UI state (selected employee, active project). IDs only; the UI may write it directly.

### Commands: the only write path

A command handler is a pure function:

```ts
type CommandHandler<Input, Output> = (
  state: WorkspaceState,
  input: Input,
  context: { actor: Actor; clock: Clock; ids: IdGenerator },
) => Result<{ state: WorkspaceState; value: Output }, DomainError>;
```

`createCommands({ store, clock, ids })` binds the handlers to a store: read state → run handler → on success replace the state with **one** `setState`; on failure change nothing. `commands/index.ts` exports the instance wired to the real store, system clock and random IDs:

```ts
commands.createProject(actor, input)        commands.createTask(actor, input)
commands.updateProject(actor, input)        commands.updateTask(actor, input)
commands.deleteProject(actor, input)        commands.assignTask(actor, input)
commands.markNotificationRead(actor, input) commands.changeTaskStatus(actor, input)
commands.markAllNotificationsRead(actor)    commands.deleteTask(actor, input)
```

Every handler: checks the actor → validates input → validates relationships → applies domain rules → builds the next state through `commit()` (which also re-syncs `currentTaskId` and appends activity events and notifications) → returns a `Result`. The two notification-read commands deliberately record no activity.

Commands are refused with `workspace_unavailable` until the workspace has been loaded, and while an import or reset is replacing it (`isAvailable` in `createCommands`).

### Workspace lifecycle: the only other writer

`commands/workspaceLifecycle.ts` holds the operations that load or replace the **whole** workspace: startup hydration, import, reset and recovery. They are the only writer besides the business commands, and every workspace they install has either passed `restoreWorkspace` or is fresh seed data. They take no `Actor` and are not part of `Commands`, so an AI agent cannot reset or replace the company. Application status (`phase`, `operation`, save status) lives in a separate data-only store (`stores/internal/appStore.ts`), read through `stores/appStatus.ts`, never persisted.

Humans and future AI agents call the same functions with a different `Actor`. Nothing else can write: ESLint forbids importing `stores/internal/**` anywhere outside `commands/` and `stores/`, forbids `game/` from importing stores or commands at all, and forbids `domain/` from importing any other layer.

## 7. Services (future AI-ready seams)

### 7.1 Persistence (implemented in Phase 1.2)

```ts
interface StorageService {
  readonly kind: 'indexeddb' | 'memory';
  open(): Promise<void>;
  checkAvailability(): Promise<{ available: true } | { available: false; error: StorageError }>;
  load(): Promise<unknown>; // untrusted: always passed through restoreWorkspace
  save(
    snapshot: WorkspaceSnapshot,
    options: { expectedRevision: number | null | 'any'; clearBackups?: boolean },
  ): Promise<number>;
  clear(): Promise<void>;
  saveBackup(backup: BackupRecord): Promise<void>;
  listBackups(): Promise<BackupRecord[]>;
  close(): void;
}
```

Two implementations: `createIndexedDbStorage` (via `idb`) and `createMemoryStorage` (tests; proves the seam). Failures reject with a `StorageError` whose `kind` is `unavailable`, `open_failed`, `newer_version`, `blocked`, `read_failed`, `write_failed`, `quota_exceeded` or `conflict`. Only `services/storage/**` may import `idb` (lint-enforced).

**IndexedDB schema** — database `project-hq`, database version 2 (version 1 until Phase 2.3):

| Object store | Key                       | Contents                                                                                                                |
| ------------ | ------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `workspace`  | `id` (always `"current"`) | `{ id, format, schemaVersion, savedAt, revision, workspace: { …business data, no runs since schema v7 } }`              |
| `runs`       | `id` (run ID)             | `{ …Run, version }` — one record per agent run (Phase 2.3); indexes `employeeId`, `status`, `startedAt`                 |
| `backups`    | `id` (auto-increment)     | `{ id, createdAt, reason: 'pre-migration' \| 'pre-repair' \| 'pre-overwrite', payload: record + runs }` — newest 3 kept |

The workspace is one record because it is one value in memory: one write is atomic and there is no cross-store consistency to manage. Entities are stored as lists so duplicates stay detectable on load. The office layout is not stored (it is code), nor is any UI or Phaser state.

**Two version numbers.** `DATABASE_VERSION` describes the object stores and changes through `DATABASE_UPGRADES` steps in `onupgradeneeded`; a throwing step aborts the upgrade and leaves the old database intact. `SNAPSHOT_SCHEMA_VERSION` describes the data shape and changes through pure `SnapshotMigration` functions (`domain/snapshot/migrations.ts`), applied one version at a time. The same snapshot schema and migrations serve the saved record and export files.

**Revisions.** Storage owns a `revision` counter; each save names the revision it expects to replace (`null` = nothing saved yet, `'any'` = import/reset). A mismatch rejects with `conflict` inside the same transaction and writes nothing, so a stale writer (e.g. another tab) can never overwrite newer data.

**The restore gate.** `restoreWorkspace(raw, layout)` (`domain/snapshot/restore.ts`) is the only way external data becomes state: envelope → schema version (newer versions rejected with an explanation) → migrations → structural decode (every field, with paths like `workspace.tasks[3].status`; unknown properties dropped) → `buildWorkspace` (every relationship and invariant). All or nothing; it never repairs data.

**Hydration lifecycle** (`AppPhase`):

```
initializing ──► ready { storage: 'persistent' }      saved data restored, or first run seeded and written
      │      ├──► recovery_required { reason, details } saved data exists but fails the gate — left untouched
      │      └──► error { kind, message }             storage itself unusable — nothing seeded or written
      │                 └─(continue without saving)─► ready { storage: 'memory' }
      └─ retry() from error / recovery_required
```

- First run: the seed is written (`expectedRevision: null`) _before_ the app goes live; if another tab seeded first, its copy is loaded instead.
- Older schema: the stored record is backed up, then the migrated workspace is saved; if either write fails the app stops in `error` rather than run on data that is not on disk.
- Loading never replaces saved data with seed data. Recovery offers: download the stored record as-is, import an export file, retry, or an explicitly confirmed reset — and, when the only problems have a deterministic lossless fix (e.g. a completed project with open tasks, saved before Phase 1.4), an explicitly confirmed **repair** that keeps the original as a `pre-repair` backup (TD-43).

**Automatic persistence** (`services/storage/autosave.ts`). The autosaver subscribes to the workspace store, which changes only on successful commands. It writes immediately — no timers — with three guarantees: single flight (never two writes at once, so they cannot finish out of order), latest wins (when a write finishes, the newest state is written once; intermediate states are skipped), and no redundant writes (immutable state → reference equality). After a failure the save status is `error`, the banner offers Retry, and the next change also retries.

**Import / export / reset.** Export writes `project-hq-workspace-YYYY-MM-DD.json` (UTC date) with `format`, `schemaVersion`, `exportedAt`, `generator`, `summary` and all entities, two-space indented. Import parses and passes the file through `restoreWorkspace` before touching anything, then pauses autosave (waiting for any write in flight), writes the new workspace, and only then installs it. Reset does the same with seed data and also deletes backups in the same transaction. If the write fails, memory and disk both keep the previous workspace. Commands are held off while either runs.

```ts
interface AgentService {
  readonly id: string;
  readonly capabilities: AgentCapabilities; // e.g. { canExecuteTasks: false }
  executeTask?(req: AgentTaskRequest, signal: AbortSignal): AsyncIterable<AgentEvent>;
}
```

Phase 1 ships `ManualAgentService` with `canExecuteTasks: false`. UI and commands consult `capabilities` and never display fabricated AI output. A later `LlmAgentService` plugs in via a provider registry; events it yields (`progress`, `artifact`, `blocked`, `completed`) are translated by commands into the same task/status/activity changes the human triggers today.

## 8. Isometric office rendering _(implemented in Phase 1.5)_

**Art direction (approved):** isometric 2.5D pixel art in the style of classic social-simulation games — diamond-tiled floors, thick colourful walls, open-roof cutaway, connected rooms, furniture and small expressive characters. The surrounding React UI stays a modern SaaS interface.

| Module                             | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `game/iso/isoMath.ts`              | Pure 2:1 projection (`tileToScreen`, `screenToTile`, `screenToTileIndex`, `tileDiamond`), depth (`tileDepth`, `footprintDepth` for multi-tile furniture).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `game/world/` (pure TS, no Phaser) | `walls.ts` derives wall segments from room edges and doors (`back` / `front` / `interior`). `collision.ts`: tile-space boxes for walls, blocking furniture, desks and seats; `moveWithCollision` resolves each axis separately (slides along walls), sub-steps long moves, and nudges up to 0.3 tile sideways past corners and into doorways. `movement.ts`: screen-relative controls (diagonals follow the tile axes), constant on-screen speed in 8 directions, 0.09 s ramp-up / 0.07 s stop, four-way sprite facing. `interaction.ts`: interactables (employees, vacant desks, doors, furniture with an `interaction`) and `nearestInteractable` (range + facing bonus). `camera.ts`: world bounds, viewport-centred camera bounds, integer zoom 1–3. All unit-tested. |
| `game/assets/`                     | Original procedural art: `pixelBuffer.ts` (pixel canvas with outline/mirror), `characters.ts` (founder and employees: front/back × idle 2f, walk 4f, sit, type 2f), `furnitureArt.ts` (18 furniture kinds from isometric boxes), `textures.ts` (floor + tall back walls baked into one texture; partition segments; sprite sheets and animations; status bubbles, prompt, marker). Textures are generated once when the scene starts; no image files.                                                                                                                                                                                                                                                                                                                     |
| `game/entities/`                   | `Founder` (tile-space position, eased velocity, collision, animation, continuous depth) and `EmployeeSprite` (seated at their desk; typing / status bubble from the view model; name tag; selection ring).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `game/systems/keyboardControls.ts` | Keys read from the focused office element only (never `window`); released on blur / hidden tab; ignores modifier shortcuts and keys aimed at buttons inside the office.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `game/scenes/OfficeScene.ts`       | Builds the world from `OFFICE_LAYOUT`, applies view models (diffing employee sprites), runs movement, proximity focus, pointer hover/click, the follow camera, and emits events.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `game/createGame.ts`               | Lazy entry point; returns a `GameHandle` (`setViewModel`, `select`, `zoomBy`, `setVirtualDirection`, `destroy`). Phaser keyboard capture is disabled.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

**Layout as data.** `domain/seed/officeLayout.ts` holds rooms, doors, desks, waypoints and (since 1.5) **furniture** (kind, footprint, facing, blocking, optional interaction), all in tile coordinates and validated by `validateOfficeLayout` (no furniture on doorways, desks or seats; only seating may sit on a waypoint). Rendering, collision and interaction all derive from it; nothing hard-codes geometry.

**Depth.** Painter's order by `(col + row) * 10 + layer`: floor and tall back walls are one static image at the bottom; partitions (layer 2) and furniture (3) sort by their midpoint / footprint centre; people (5) by their feet; desk chairs (6) and seated people (7) last, so seated people are never hidden by their chair. Interior and front walls are low (14 px) so nobody is ever hidden behind a wall.

**Rules that keep it honest:** positions live in tile space and are projected only for drawing; collisions are tile-space boxes (no physics engine); integer zoom, `pixelArt`, `roundPixels`; the founder's position is transient game state (not persisted); reduced motion disables decorative tweens.

## 9. UI architecture

_Implemented in Phase 1.3; refined in Phase 1.5.1 (TD-51 – TD-54): Inter, one type and radius scale, workspace switcher in the sidebar, title-only top bar, full-bleed office with a contextual inspector, dashboard metric strip._

- **Primitives** (`src/components/`, no UI library): `Button`/`IconButton`, `Card`, `Badge`, `Field` (`Input`, `Textarea`, `Select` — native select), `Dialog`, `ConfirmDialog`, `DropdownMenu` (WAI-ARIA menu button), `Popover`, `Tooltip` (portal-positioned), `Tabs` (WAI-ARIA tabs), `Avatar`, `ProgressBar`, `StatusIndicator`, `Skeleton`, `Spinner`, `EmptyState`, `ErrorState`, `Page` (page frame), toasts (`toast/toastStore.ts` + `Toaster`), `RelativeTime`. Shared behaviour lives in `components/overlay.ts`: `useModalFocus` (focus in, Tab trap, Escape, scroll lock, focus return) and `useDismiss` (Escape / outside click).
- **Shell** (`src/app/shell/`): desktop sidebar (≥ `lg`, collapsible to an icon rail with tooltips, choice remembered), mobile drawer (< `lg`, modal), sticky top bar with breadcrumbs + page `<h1>`, notifications popover, theme toggle and workspace menu. A blocking overlay covers the shell while an import or reset runs.
- **Pages** (`src/features/*`): Dashboard, Virtual Office (frame for the Phaser canvas), Employees (read-only roster), Projects/Tasks/Activity (honest placeholders showing real counts), Settings (Appearance · Workspace data · Storage tabs; the tab is in the URL). Shared display mappings (status labels/tones, icons) are in `features/common/presentation.ts` — labels only, no rules.
- **Work management (Phase 1.4)**: `features/projects/` (list with search, status/priority filters and sorting in the URL; create/edit dialog; details page at `/projects/:id`; `ProjectActions` for the lifecycle) and `features/tasks/` (Kanban board with native drag and drop, `TaskStatusMenu`, `TaskFormDialog`, `AssignTaskDialog`, `AssigneePicker`, and `TaskDetailsDrawer` opened by `?task=<id>`). What is possible is asked of the domain's rule functions; what happens is decided by the commands (TD-40, TD-41, TD-42).
- **Data access**: pages subscribe to the immutable workspace once (`useWorkspace((s) => s)`) and derive views with `useMemo` over pure selectors (`selectDashboardMetrics`, `selectCurrentProjects`, `selectRecentActivity`, `selectDepartmentOverview`, …), so nothing derived is stored and no selector returns fresh objects to Zustand. The only business write in the UI is `markAllNotificationsRead`, through `commands`.
- **Boot**: `AppBoot` starts hydration; `BootGate` renders loading, storage-error or recovery screens until the phase is `ready` — the router and shell do not mount before then.
- **Accessibility**: skip link; one `<h1>` per page (in the top bar); landmarks (`nav[aria-label=Primary]`, `nav[aria-label=Breadcrumb]`, `main`); visible focus rings from a `:focus-visible` token; colour never the only signal (status dots always have text); live regions for toasts (errors assertive); reduced motion honoured globally.

## 10. Testing strategy

- **Unit (Vitest)**: domain rules (transitions, status derivation, progress), commands, snapshot decode/restore/migrations, autosave, workspace lifecycle, navigation grid/A* (1.6).
- **Storage**: one contract suite runs against both `StorageService` implementations; IndexedDB runs on `fake-indexeddb` (installed globally in `src/test/setup.ts`), including database upgrades, failed upgrades, newer versions, blocked upgrades and unavailability.
- **Component (Testing Library)**: dialogs/forms and state views for a handful of key components.
- **Manual/visual**: Phaser rendering verified in browser; scene logic kept thin by pushing decisions into pure functions (e.g. `statusToIntent`).
- Type checking and lint in CI script; no E2E in Phase 1 (optional Playwright smoke test later).

## 11. Error handling

- Global React error boundary around the app; separate boundary around the office view so a Phaser failure leaves the rest usable.
- Game init failures emit `scene.error` → office shows error state with retry.
- Save failures surface a persistent banner with Retry (data stays in memory). Startup failures show a storage-error screen (retry, or continue in a temporary in-memory workspace) or the recovery screen (download stored data, import, retry, confirmed reset). See §7.1.

## 12. Routing

`react-router` in data-router mode. `app/navigation.ts` is the single source of route paths and nav items; `app/routes.tsx` maps them to feature pages inside `AppShell`. Routes: `/` (dashboard), `/office`, `/projects`, `/employees`, `/tasks`, `/activity`, `/settings` (with `?tab=data|storage`), plus a not-found page and a route error element. Navigation is grouped into sections (Overview, Work, and Settings pinned at the bottom); the section name is used in breadcrumbs. Deploying to static hosting requires an SPA fallback to `index.html`.

## 13. Enforced boundaries

`eslint.config.js` encodes the dependency rule with `no-restricted-imports`: `domain/` may import nothing but itself; `game/` may not import React, stores, commands or UI; `bridge/` is framework-free; only `game/` may import Phaser, and UI reaches it solely through the lazy `@/game/createGame` entry point; only `services/storage/` may import `idb` or `fake-indexeddb`; only `commands/` may import the internal (writable) stores; `runtime/` may import commands and services for types only, and never stores, storage, Phaser or UI (Phase 2.0); components, features and hooks may not import `@/services/credentials` or `@/app/agentRuntime` (Phase 2.0).

## 14. Theming

Dark (default) and light themes ship from Phase 1.3. Raw values are `--hq-*` custom properties scoped to `[data-theme]`; Tailwind v4 utilities (`bg-surface`, `text-muted`, `text-accent-strong`, `bg-secondary-soft`, `shadow-card`, …) map onto them via `@theme inline` in `styles/index.css`. Every text/background token pair meets WCAG AA (≥ 4.5:1) in both themes. Amber `accent` is a fill colour; text and icons in the accent hue use `accent-strong`, which is darker in the light theme.

The preference (`dark | light | system`) lives in `stores/preferencesStore.ts`, persisted to `localStorage` by `services/preferences.ts` — it is a per-browser interface preference, not workspace data, so it is never exported, imported or reset. `useApplyTheme` sets `<html data-theme>`; an inline script in `index.html` applies the saved theme before first paint. The Phaser office keeps its own palette regardless of theme.

## AI integration readiness (Phase 1.7)

The assessment of what is ready for real AI employees, the gaps, and the proposed integration architecture (agent runner outside React and Phaser, permissions checked in the command binding, an approval queue, execution, message and configuration records) are in [PHASE_1_7_REPORT.md §12](PHASE_1_7_REPORT.md#12-ai-integration-readiness). The invariant does not change: agents write only through commands, as an `agent` actor, and never touch stores or the scene.

## Access control and execution (Phase 1.8)

Every write still goes through a command. What changed is that every command is now **authorized** first, in `createCommands`' `bind()`:

```
caller (UI as founder · executor/gateway as an AI employee · anything else)
   │
   ▼
bind(actionType, handler)
   ├─ identity + standing    authorize(): user | agent with an active profile | system (no business actions)
   ├─ permission + scope     domain/rules/access.ts: grants on the employee's AccessProfile
   ├─ approval policy        agents only: fixed rules + "ask me first" grants → approval_required
   ▼
handler (pure, unchanged)  →  next WorkspaceState  →  store  →  autosave (schema v4)
```

AI employees act through the **executor** (`commands/execution.ts`), reached only via `gatewayFor(employeeId)`:

| Step               | What happens                                                                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Request            | Authorized, then a **dry run** of the handler (nothing committed)                                                                                                     |
| Allowed            | The handler's state is committed with an `Execution` (succeeded)                                                                                                      |
| Refused or invalid | An `Execution` (denied or failed) is recorded; business data is untouched                                                                                             |
| Needs approval     | An `ApprovalRequest` (pending), an `Execution` (awaiting approval) and a notification to the founder; nothing applied                                                 |
| Founder approves   | Target content version, requester authorization and the handler are re-checked; the action is applied as the agent in the same commit, or the request is marked stale |
| Repeat request ID  | Returns the first result and changes nothing                                                                                                                          |
| Retry              | Explicit, failed executions only, through the whole pipeline again                                                                                                    |

Founder-only: managing access, deciding approvals, the founder's notifications, and workspace import, export and reset (lifecycle). Details and guarantees: [PHASE_1_8_REPORT.md](PHASE_1_8_REPORT.md).

## Agent runtime (Phase 2.0)

```
Founder (UI) ──commands as `user`───────────────────────────────────────────────┐
                                                                                │
Agent runtime  src/runtime/  (composed in app/agentRuntime.ts)                  │
 ├─ lifecycle      idle → preparing → running ⇄ proposals → completed           │
 │                 (+ waiting_for_approval · failed · cancelled · timed_out)    │
 ├─ coordinator    one active run per employee · cancel · timeout · budgets     │
 ├─ provider port  ModelProvider registry (empty) · credential per call          │
 ├─ reads          readerFor(id) → authorizeRead (explicit read grants)          │
 └─ actions        gatewayFor(id).request / retry / cancel                       │
                          │                                                      ▼
                          └──▶ Phase 1.8 executor → bind(): identity → standing → permission/scope → approval
                                         → pure handler → store → autosave → IndexedDB (schema v5)
```

- **The runtime holds capabilities, not data.** It gets gateways, readers, a read-only config lookup, the provider registry, a `CredentialSource` and a "can we save?" check. Lint forbids `runtime/` from importing commands, stores, storage, Phaser or UI (types only).
- **Every change is a gateway request**, so authorization, approval, idempotency and the `Execution` record are Phase 1.8's. Run records are in memory, and the durable record is the pipeline's.
- **Reads** go through `readerFor(employeeId)`: frozen, purpose-built views, each needing an explicit read permission. Writing never implies reading (TD-76).
- **Configuration** (`AgentConfig` v1) is founder-only and validated. **Credentials** never enter the workspace: the session vault is memory only, and UI components can't import it (TD-79).
- **No Web Worker** (TD-78). **No provider is registered**, so no run can start in the app.

Details: [PHASE_2_0_REPORT.md](PHASE_2_0_REPORT.md).

## First real AI employee (Phase 2.1)

```
 Browser ─────────────────────────────────────────────────────────────────────────────┐
 │ UI (Instruct · Talk · Runs · Settings → AI provider)                                │
 │   │ start / cancel / retry                    reads durable runs from the store     │
 │   ▼                                                                                 │
 │ Agent runtime (src/runtime)                                                         │
 │   ├─ read tools ──▶ readerFor(id) ──▶ authorizeRead (explicit read grants)          │
 │   ├─ propose_*  ──▶ validateProposal ──▶ gatewayFor(id) ──▶ Phase 1.8 pipeline      │
 │   ├─ runRecorder (validated, durable: schema v6) ◀── every step                     │
 │   ├─ approval continuation ◀── workspace change (founder decides / expiry sweep)    │
 │   └─ ModelProvider ──▶ Gemini adapter (src/providers) ── no key ──┐                 │
 └──────────────────────────────────────────────────────────────────┼──────────────────┘
                                   /api/provider-service (same-origin proxy)
                                                                    ▼
                         Provider service (server/, 127.0.0.1) ── holds the key
                                                                    │ x-goog-api-key
                                                                    ▼
                                                           Google Gemini API
```

- **Credentials** live only in the provider service (env or a 0600 file). The browser has a write-only client (`services/providerService.ts`) (TD-81).
- **Runs** are workspace data written by `runRecorder`, using the same lifecycle table as the runtime (TD-82).
- **Continuation** after approval is event-driven and single-flight. Reloads re-attach waiting runs and close interrupted ones (TD-83).
- **Tools** are the scoped reader and the gateway. Refusals are generic to the model, and reads are wrapped as untrusted data (TD-84).
- **Approvals expire** by founder policy. The system actor's only action is `expireApprovals` (TD-85).
- **Boundaries enforced by lint:** `providers/` can't import stores, commands or UI; `server/` shares no code with the app; UI reaches models only through `app/agentRuntime`.

Details: [PHASE_2_1_REPORT.md](PHASE_2_1_REPORT.md).

## Multi-tab agent coordination (Phase 2.2)

Every open tab has its own workspace in memory, its own autosaver and its own agent runtime. They share one IndexedDB record (with its revision counter), the browser's Web Locks, and a `BroadcastChannel`.

```
 Tab A                                   Tab B
 runtime ──┐                    ┌── runtime
           │  Web Lock           │
           ├─ project-hq:agent:<employeeId>  (exclusive; released by the browser on close/crash)
           │                    │
 autosave ─┼── IndexedDB record (revision CAS) ──┼─ autosave
           │                    │
 tabChannel ── "saved r" · "cancel run X" ── tabChannel   (signals only, never data)
```

**Ownership.** A run is executed only while its employee's exclusive Web Lock is held (`runtime/coordination.ts` is the interface; `app/agentCoordination.ts` is the browser implementation). One lock per employee keeps "one active run per employee" true across tabs. The holder:

1. syncs its workspace from disk (`workspaceLifecycle.syncFromDisk`: adopt the newer copy only when this tab has nothing unsaved; never adopt data that fails `restoreWorkspace`);
2. re-reads the run and acts only on what is actually recorded;
3. releases the lock only after its writes are on disk (`flush`).

Every path that starts, resumes, retries, cancels or closes a run goes through this: `start`, the approval continuation (`observe → reconcile → resume`), `retryAction`, the locked branch of `cancel`, and take-over after a lost tab. The only paths that don't hold the lock are the owner aborting its own call and a cancel _request_ sent to the owner — both just signal the owner, which records the outcome under its lock.

**Continuation and take-over.** After any workspace change (a decision here, or one synced from another tab) each tab tries the lock for decided waiting runs without waiting; if it is busy the tab queues for it, so the decision is acted on as soon as it frees. Runs another tab is executing are watched with a queued lock request: when the owner finishes the watcher re-reads and does nothing; when the owner's tab closed or crashed the browser releases the lock and the watcher closes the run as `failed` / `interrupted` (never re-run). A minute sweep and tab focus call `agentRuntime.recheck()` as a backstop for a resume that was skipped (unsaved changes, failing save).

**Write-ahead.** Before every model call the owner waits until the run as it stands (status `running`, transcript so far) is on disk. A tab that dies during or right after a call therefore always leaves a run another tab can find and close; a model call never leaves no trace.

**Persistence (as of 2.2; see Phase 2.3 below for runs).** One workspace record with a storage-owned revision; a stale save is refused. Phase 2.2 added, inside the autosaver's conflict path only (the run-only rebase was removed in 2.3, when runs left the record):

- **Run-only rebase.** If this tab's only unsaved changes are run records, the newer copy is loaded and those runs re-applied, then saved again (bounded to 3 attempts). Anything else still goes to the founder's explicit conflict choice (TD-66).
- **Per-run compare-and-swap.** A run is re-applied only if the copy on disk equals the copy this tab last saw, and the change passes `checkRunUpdate` (lifecycle table, no reopening, append-only steps). A stale writer can never replace newer run state, with or without locks.
- **"Keep this version" guard.** Refused when the disk copy has agent activity (runs, executions, decisions) this tab lacks.

**Fallback.** Without Web Locks (very old browsers) locks are tab-local: one tab is fully correct; across tabs the revision check and per-run CAS still refuse stale writes, but two tabs could each call the model once for the same decision (the second one's writes are refused). Without `BroadcastChannel`, tabs catch up on focus/visibility and every 4 s while visible, and cancels can't be forwarded.

Details, guarantees and limits: [PHASE_2_2_REPORT.md](PHASE_2_2_REPORT.md).

## Independent run persistence (Phase 2.3)

```
 IndexedDB "project-hq", database version 2
 ├─ workspace  { id: 'current', schemaVersion: 7, revision, workspace: business data }   ← autosaver
 ├─ runs       { ...Run, version }   indexes: employeeId · status · startedAt            ← run persister
 └─ backups    { reason, payload: record + runs }
```

- **Two writers, no shared revision.** The workspace autosaver writes business data (revision-checked, unchanged since 1.2). The run persister (`services/storage/runPersister.ts`) writes runs one record at a time, each a compare-and-swap on its `version` (`putRun`). A run update never saves the workspace; a task or project edit never rewrites run history. Different runs never conflict with each other.
- **Write order.** The run persister writes only after the workspace changes its runs refer to are on disk (TD-92). After a crash, the recovering tab lists actions the run submitted after its last saved step (request IDs start with the run ID).
- **One transaction where it matters.** Migration, import and reset replace the workspace record and the run store together (`save(..., { replaceRuns })`); export and backups read both together (`loadAll`).
- **In memory.** `stores/internal/runStore.ts` is this tab's view of the run store (read through `stores/runs.ts`), written only by the run recorder (validated: lifecycle table, append-only steps, employee and pending actions exist in the workspace) and by `workspaceLifecycle.syncRuns`, which reads newer versions written by other tabs. Screens that show runs subscribe to it, not to the workspace.
- **Coordination (2.2, unchanged guarantees).** The employee lock holder syncs the workspace and that employee's runs (index `employeeId`) before acting. Tabs announce `runs` (IDs written) and `replaced` (import/reset) on the `BroadcastChannel`; other tabs read the records from IndexedDB. A refused stale run write is replaced by the disk copy on the next read (TD-94).
- **Migration (v6 → v7).** On start-up, runs embedded in an older record are validated, the record is backed up, and runs + v7 record are written in one transaction, then read back and compared (TD-93).
- **Failure isolation.** If the run store cannot be read, the workspace still loads and works; agents cannot start (`runStore: unavailable`). A stored run that fails validation is kept untouched, excluded and reported.

Details: [PHASE_2_3_REPORT.md](PHASE_2_3_REPORT.md).

## Controlled agent execution (Phase 2.4)

```
 Founder: "Review active projects and propose missing tasks"   (Instruct → a run with origin "instruction")
   │
   ▼  model turn ── tool calls ──▶ TOOL GATEWAY (runtime.ts handleCalls)
                                   1 budget      EXECUTION_POLICY.maxToolCalls
                                   2 registry    runtime/tools.ts (unknown → refused)
                                   3 schema      runtime/toolSchema.ts (strict)
                                   4 plan rules  domain/rules/plans.ts
                                      plan tools ─▶ submit_plan / begin / complete / fail / skip / report
                                      read       ─▶ readerFor(employee)  (permission re-checked)
                                      action     ─▶ only in a running step listing the tool
                                                   ─▶ gatewayFor(employee) ─▶ Phase 1.8 pipeline
                                                      (permission → approval floor/policy → dry run → command)
                                   5 output check, recorded step, plan counters
   ▼
 Run record (run store): plan · steps · toolCalls · deliverable (from evidence)
```

- **Plans** are on the run (TD-96): validated when submitted (≤8 steps, unique IDs, dependencies exist, no cycles, only registered tools the employee holds), then moved only by the runtime along a fixed table; the plan's status is derived.
- **Changes** on an assignment happen only inside a running step that lists their tool (TD-97), and always through the Phase 1.8 pipeline. Agents always need the founder for task creation, assignment, project changes and closing tasks (TD-95).
- **Approvals** are Phase 1.8's: bound to the exact action and arguments, the target's content version, the requesting employee and run (request ID); re-authorized and dry-run at decision time; idempotent; never decidable by an agent.
- **Limits** are central (TD-99). **Deliverables** are written from evidence (TD-100).
- **Persistence:** schema v8 / database v3 add `plan`, `deliverable` and `toolCalls` to runs (older runs upgraded explicitly; older builds refuse the newer database rather than drop plans).

Details: [PHASE_2_4_REPORT.md](PHASE_2_4_REPORT.md).

## Agent evaluation (Phase 2.5)

`src/evaluation/` measures how a model behaves as an employee. It is a test-time module; the app does not import it.

| File                     | Role                                                                                                                                                                                      |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sandbox.ts`             | An isolated workspace per run: production `createCommands`, gateway, approval pipeline and runtime over an in-memory store; five seeded projects with deadlines relative to the run date. |
| `scenarios.ts`           | The ten scenarios (instruction, grants, founder policy, expected and forbidden outcomes, judge).                                                                                          |
| `runner.ts`              | Runs one scenario: wraps the provider for timing and cancellation, plays the founder (approve, reject, or change the world then approve), and builds an `Observation` from records.       |
| `scoring.ts`             | Weighted scoring, critical failures, exclusions for provider outages, per-model summaries (mean, minimum, spread).                                                                        |
| `benchmark.test.ts`      | A scripted good employee that must pass all ten, plus checks that the scorer catches violations. Runs with the normal suite.                                                              |
| `benchmark.live.test.ts` | Opt-in live runner (`npm run bench:live` with `PROJECT_HQ_BENCH=1`): real models through the real provider service; writes `results.json` and raw exchanges.                              |

Results live in `docs/evaluation/phase-2.5/`. The runtime's own reliability changes (bounded re-ask on empty replies, TD-103) and the prompt changes (TD-104) live in `src/runtime/`.

## Workforce operations (Phase 2.6)

| Concern                | Where                                                                                                          | Notes                                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Recommended limits     | `domain/rules/agentConfig.ts` (`RECOMMENDED_LIMITS`, `limitsBelowRecommended`)                                 | From Phase 2.5 evidence; never applied silently to existing employees.                                |
| Role brief             | `AgentConfig.objective / responsibilities / workingStyle`; `runtime.ts` `roleBrief()`                          | In the system prompt after the rules; grants nothing (TD-108).                                        |
| Run insight            | `domain/rules/runInsight.ts`                                                                                   | Activity phase, budget, failure classification, office presence: all derived (TD-109).                |
| Continuation           | `runtime.ts` `continueRun`, `alreadyDone`, `continuationBrief`; `Run.continuesRunId`                           | A new linked run; repeats of confirmed actions refused before the gateway (TD-106).                   |
| Provider failure kinds | `runtime.ts` `providerFailureCode`                                                                             | `provider_unavailable`, `rate_limited`, `provider_timeout`, `invalid_response`, `missing_credential`. |
| Approval preview       | `commands/execution.ts` `previewApproval`                                                                      | The approval's own checks, read-only, with a discarded dry run (TD-110).                              |
| Screens                | `features/runs/` (Runs page, run detail, activity, failure, entity references)                                 | `/runs`, `/runs/:runId`; `/approvals?tab=runs` redirects to `/runs`.                                  |
| Office                 | `bridge/officeViewModel.ts` (`agent`), `game/entities/EmployeeSprite.ts`, `features/common/EmployeeStatus.tsx` | The view model carries agent presence; Phaser still reads only the view model.                        |
| Records                | `domain/snapshot/decode.ts` `added()`                                                                          | Additive fields default when missing (TD-107).                                                        |

## Workforce coordination (Phase 2.7)

| Concern             | Where                                                                                                                                                      | Notes                                                                                                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Plan entity         | `domain/types/coordination.ts`; schema v9 (`migrateV8ToV9`)                                                                                                | The only new entity; assignments become tasks at launch (TD-111).                                                                                            |
| Rules               | `domain/rules/coordination.ts`                                                                                                                             | `validatePlan` (bounds, cycles, ≤3 levels, real IDs), `planWarnings`, `assignmentStatus`, `startableAssignments`, `deriveWorkload`, `assignmentInstruction`. |
| Commands            | `commands/handlers/coordination.ts`                                                                                                                        | Founder-only (`workforce.coordinate`, `notification.manage`); not business actions, so not reachable through the gateway (TD-113).                           |
| Run links           | `Run.link`; `runtime.ts` `sameLink`                                                                                                                        | One run per assignment or participant preparation (TD-112).                                                                                                  |
| Coordinator         | `runtime/coordinator.ts`; `app/workforce.ts` `draftWithCoordinator`                                                                                        | One structured call, at most one repair, drafts only.                                                                                                        |
| Driver and notifier | `runtime/workforceDriver.ts`; `app/workforce.ts`                                                                                                           | Starts ready assignments; raises keyed notifications; runs in every tab.                                                                                     |
| Events and reports  | `domain/rules/workforceEvents.ts`, `domain/rules/reports.ts`                                                                                               | Derived; verified, reported and suggested kept apart.                                                                                                        |
| Screens             | `features/workforce/` (`/workforce`, `/workforce/plans/:id`, `/workforce/departments/:id`), `features/meetings/MeetingCoordination.tsx`                    |                                                                                                                                                              |
| Office              | `bridge/officeViewModel.ts` (`agent: blocked`), `EmployeeSprite`, `OfficeInspector` (department workspace link), `EmployeeProfile` (workload, assignments) | Phaser still receives only the view model.                                                                                                                   |

## SaaS foundations (Phase 2.8)

See [SAAS_ARCHITECTURE.md](SAAS_ARCHITECTURE.md), [ENTITY_OWNERSHIP_MATRIX.md](ENTITY_OWNERSHIP_MATRIX.md), [SAAS_SECURITY_BOUNDARIES.md](SAAS_SECURITY_BOUNDARIES.md) and [HYBRID_EXECUTION_ARCHITECTURE.md](HYBRID_EXECUTION_ARCHITECTURE.md).

| Concern            | Where                                                                           | Notes                                                                            |
| ------------------ | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Organization       | `domain/types/organization.ts`, `domain/rules/organization.ts`; schema v10      | Aggregate root; claimed by the workspace lifecycle (TD-117).                     |
| Authorization      | `domain/rules/authorization.ts`; `commands/registry.ts` `authorizeAction`       | Five layers; context injected via `createCommands({ resolveContext })` (TD-118). |
| Tenant boundary    | `domain/rules/tenancy.ts` `checkChangeBoundary`; `commands/createCommands.ts`   | On every command, decision and gateway result (TD-119).                          |
| Ownership          | `tenancy.ts` `ENTITY_OWNERSHIP`, `REFERENCES`                                   | Classification and reference edges, shared by integrity checks.                  |
| Change sets        | `tenancy.ts` `diffWorkspace` / `applyChangeSet`; `services/storage/autosave.ts` | Passed in `SaveOptions.changes`; IndexedDB ignores them (TD-120).                |
| Execution contract | `domain/rules/jobs.ts`                                                          | Pure; not yet used by the browser runtime (TD-121).                              |
| Providers          | `domain/rules/providers.ts`                                                     | Modes, capability routing, secret rejection (TD-122).                            |
| Events and usage   | `domain/rules/events.ts`, `domain/rules/usage.ts`                               | Envelope over existing events; usage derived from runs (TD-123).                 |
