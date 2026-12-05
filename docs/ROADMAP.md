# Project HQ — Roadmap

## Phase 1 — Frontend foundation and simulated office (current)

Delivered in sub-phases. Each ends in a runnable, reviewable state.

### 1.0 Scaffold and tooling — ✅ complete

- Vite + React + TypeScript (strict), Tailwind CSS, ESLint, Prettier, Vitest.
- Folder structure per ARCHITECTURE.md; path aliases; CI-style `npm run check` (typecheck + lint + test).
- Routing, dark design tokens, lint-enforced layer boundaries, isometric maths + typed event bus, placeholder iso scene.
- **Exit**: blank shell runs, checks pass.

### 1.1 Domain and state — ✅ complete

See [PHASE_1_1_REPORT.md](PHASE_1_1_REPORT.md).

- Types, seed data (5 departments, 5 employees, office layout), rules (transitions, status derivation, progress).
- Zustand stores, commands, activity + notification generation.
- Unit tests for rules and commands.
- **Exit**: full workflow works headless in tests.

### 1.2 Persistence — ✅ complete

See [PHASE_1_2_REPORT.md](PHASE_1_2_REPORT.md).

- `StorageService` + IndexedDB implementation, schema versioning, single-flight autosave.
- Hydration with loading/error states; export / import / reset.
- **Exit**: reload restores workspace; corrupt data path tested.

### 1.3 Application shell and UI primitives — ✅ complete

See [PHASE_1_3_REPORT.md](PHASE_1_3_REPORT.md).

- Layout, top bar, panels/drawers, component library (Button, Dialog, Badge, EmptyState, ErrorState, Toast, …).
- First-run empty state, responsive behaviour.
- **Exit**: navigable shell with placeholder office region.

### 1.4 Projects and tasks UI — ✅ complete

See [PHASE_1_4_REPORT.md](PHASE_1_4_REPORT.md).

- Project create/edit/switch, progress.
- Task create/edit/assign dialog, board + list views, filters, status changes.
- **Exit**: complete data-management experience without the office.

### 1.4.1 Legacy workspace validation — ✅ complete

See [PHASE_1_4_1_REPORT.md](PHASE_1_4_1_REPORT.md). Saved and imported workspaces are checked against the current project rules; invalid data goes to recovery with an optional, confirmed repair.

### 1.5 Phaser isometric office — ✅ complete

See [PHASE_1_5_REPORT.md](PHASE_1_5_REPORT.md). Includes the playable founder (keyboard, camera, collision) and interaction foundations.

- Isometric 2.5D pixel-art office per the approved reference: diamond floors, thick walls, cutaway rooms.
- Layout data (rooms, walls, doors, furniture footprints, desks) in tile coordinates.
- Texture-provider seam with procedural pixel art; depth sorting; grid collisions; bounded integer-zoom camera.
- Store→Phaser view model, Phaser→React intents over the event bus; employee sprites, selection, tooltips.
- Phase 1 rooms: the five departments plus meeting and break rooms. Reception and Lounge follow once the pipeline is proven.
- **Exit**: office reflects store state; clicking employees opens profiles.

### 1.5.1 Premium UI/UX refinement — ✅ complete

See [PHASE_1_5_1_REPORT.md](PHASE_1_5_1_REPORT.md). Design tokens, Inter, redesigned shell, full-bleed office with a contextual inspector, metric strip.

### 1.5.2 Identity and consistency pass — ✅ complete

See [PHASE_1_5_2_REPORT.md](PHASE_1_5_2_REPORT.md). Pixel portraits drawn from the office characters (shared `src/art/`), one status language, page titles, team presence in the sidebar, workload-aware Employees page.

### 1.6 Interactive workforce management — ✅ complete

See [PHASE_1_6_REPORT.md](PHASE_1_6_REPORT.md). The office becomes a management surface: employee profiles with real actions (assign new or existing tasks, reassign, rename, talk, meet), employee renaming everywhere, task deadlines, a persistent meeting model and meeting-room planner, schema v2 with migration.

### Movement and animation (not yet scheduled)

Moved out of 1.6 when the phase was redefined. Unchanged scope:

- Navigation grid + A*, status→intent mapping, walking, working/blocked/notification animations, optional cosmetic idle wandering, reduced-motion handling.
- Presence (at desk, in a meeting) as explicit state, so invited employees can walk to the meeting room.
- **Exit**: assigning/moving tasks visibly changes the office; reload reproduces correct positions.

### 1.7 Experience polish, operational completeness and production readiness — ✅ complete

See [PHASE_1_7_REPORT.md](PHASE_1_7_REPORT.md). Audit-driven:

- **Meetings:** times, a lifecycle with start, clash rules, and presence in the office.
- **Tasks:** status, priority and deadline filters, quick views, overdue, and blocked reasons.
- **Dashboard:** actionable figures.
- **Activity and notifications:** activity filters and paging; notifications you can act on.
- **Reliability:** explicit save-conflict resolution with backups, and an unsaved-changes guard.
- **Accessibility:** contrast and keyboard review.
- **AI integration:** a readiness assessment.

### 1.8 AI safety, permissions and execution infrastructure — ✅ complete

See [PHASE_1_8_REPORT.md](PHASE_1_8_REPORT.md). The safety and execution layer, with no AI calls:

- **Permissions:** authorization in the command binding, per-employee access profiles (every profile starts disabled), and founder-only powers.
- **Approvals:** an approval policy and queue, stale-request detection.
- **Executions:** an execution registry with idempotency and explicit retries, identity-bound agent gateways.
- **Screens:** Approvals (with the execution log), employee access editing, and a Meetings page.
- **Data:** schema v4.

## Phase 2 — AI integration foundation

### 2.0 Agent runtime foundation — ✅ complete

See [PHASE_2_0_REPORT.md](PHASE_2_0_REPORT.md). No AI calls and no registered provider:

- **Runtime:** validated run lifecycle, one active run per employee, cancellation, timeouts, budgets, and retries through the Phase 1.8 pipeline.
- **Provider interface and proposals:** a provider-independent interface, with structural validation of action proposals.
- **Reads:** a scoped read API with explicit read permissions.
- **Configuration:** a versioned, founder-only `AgentConfig`; credentials are kept out of the workspace (session vault).
- **Data:** a `Message` model and command; schema v5.

### 2.1 First real AI employee — ✅ complete (verified on real Gemini)

See [PHASE_2_1_REPORT.md](PHASE_2_1_REPORT.md).

- **Provider:** Google Gemini behind `ModelProvider`, through a local provider service that holds the key.
- **Founder screens:**
  - a write-only key UI;
  - per-employee configuration;
  - Instruct and run history, with approval continuation;
  - a functional Talk.
- **Runs:** durable runs and usage (schema v6), with reload recovery.
- **Model tools:** read tools mapped one-to-one to `readerFor`.
- **Approvals:** expiry as a founder policy.

### 2.2 Reliable multi-tab agent runtime — ✅ complete (approved)

See [PHASE_2_2_REPORT.md](PHASE_2_2_REPORT.md).

- **Ownership:** one exclusive Web Lock per employee; every start, resume, retry, cancel and take-over runs under it. A lost tab's lock is released by the browser and another tab closes its run as `interrupted` (never replayed).
- **Persistence:** write-ahead before every model call; run-only conflict rebase with per-run compare-and-swap; "keep this version" refuses to undo agent history.
- **Coordination:** `BroadcastChannel` save announcements and forwarded cancels; decided runs queue for a busy lock; a minute sweep and tab focus re-check.
- **Exception agreed with the founder:** the OpenAI-compatible "model connections" provider written during this phase was kept (it is outside the reliability scope).

### 2.3 Independent agent run persistence — ✅ complete (approved)

See [PHASE_2_3_REPORT.md](PHASE_2_3_REPORT.md).

- **Run store:** runs moved out of the workspace record into their own IndexedDB object store (database v2), one record per run with a storage-owned version (compare-and-swap), indexed by employee, status and start time. Workspace schema v7.
- **Independence:** run updates never save the workspace; workspace saves never rewrite runs. A human edit no longer conflicts because an agent run changed.
- **Migration:** runs embedded in older records move into the run store in one transaction with the rewritten record, after a backup, verified by reading them back.
- **Export, import, backups:** both stores, read or replaced in one transaction; a file without run history is refused rather than wiping history.

### 2.4 Controlled agent execution and tool orchestration — ✅ implemented, scripted and browser-verified (pending founder review)

See [PHASE_2_4_REPORT.md](PHASE_2_4_REPORT.md).

- **Plans:** typed execution plans on the run, validated (size, dependencies, cycles, tools), moved by a small state machine; the status is derived.
- **Tool registry and gateway:** one typed registry; every call validated against its schema, checked against the plan, re-authorized, recorded.
- **Approval floor:** agents always need the founder to create or assign tasks, change projects or close tasks.
- **Limits:** central execution policy (plan size, tool calls, per-step failures) on top of per-employee turns, time, tokens and cost.
- **Deliverables:** written from execution evidence; the employee's words labelled as such.
- **Evaluation:** eight scripted scenarios with measured outcomes; a real-Chrome run of the milestone.

### 2.5 Real-model intelligence, reliability and agent evaluation — ✅ implemented (pending founder review)

See [PHASE_2_5_REPORT.md](PHASE_2_5_REPORT.md).

- **Benchmark:** ten standard scenarios through the real gateway, transparent weighted scoring, critical failures separate, repeated trials with minimum and spread, raw exchanges recorded (TD-101, TD-102).
- **Diagnosis:** the Qwen 2.5 3B failures separated into provider-format, prompt-design and model-reasoning causes; Ollama silently drops calls to nonexistent tools.
- **Fixes:** bounded re-ask on empty replies (TD-103), transcript-driven prompt and tool-description changes (TD-104).
- **Finish line reached:** `gemini-3.5-flash-lite` passed s1–s3 (100 / 98 / 96.7). It read the workspace, planned, requested approval, executed each approved task exactly once, and reported from evidence.

### 2.6 Operational reliability and workforce management — ✅ implemented (pending founder review)

See [PHASE_2_6_REPORT.md](PHASE_2_6_REPORT.md).

- **Budgets:** evidence-based recommended limits for new employees; existing limits shown against the recommendation, changed only by the founder; turns, tool calls, tokens and time shown live.
- **Observability:** a Runs page (active now plus filterable history) and a run detail page. Phases come from the record; what the employee said is kept apart from what the system executed.
- **Failures and retry:** provider failures recorded by kind, classified with advice, and continued as a linked run that cannot repeat confirmed actions.
- **Employees:** objective, responsibilities and working style sent with every run; none of it grants anything.
- **Approvals:** a read-only preview of whether approving would apply, the target as it is now, and the evidence gathered.
- **Office:** sprites and rosters show running and waiting AI work and suspended access, derived from runs.

### 2.7 Workforce coordination and business operations — ✅ implemented (pending founder review)

See [PHASE_2_7_REPORT.md](PHASE_2_7_REPORT.md).

- **Objectives and delegation:** the founder defines an objective, drafts assignments by hand or with a bounded coordinator, reviews problems, warnings and readiness, and launches. Each assignment becomes a task and runs through the existing runtime in dependency order, at most once.
- **Workforce, departments, workload:** a Workforce page and department workspaces from real state; workload derived with its reasons; capacity warnings.
- **Meetings:** written preparation by participants, founder-recorded decisions, a derived summary, follow-up tasks on request.
- **Notifications:** real events, once per key, across tabs; dismissal; opt-in desktop alerts.
- **Reports:** a consolidated report per objective separating verified facts, employee-reported findings and AI recommendations.

### 2.8 SaaS architecture preparation and tenant-aware foundations — ✅ implemented (pending founder review)

See [PHASE_2_8_REPORT.md](PHASE_2_8_REPORT.md) and [SAAS_ARCHITECTURE.md](SAAS_ARCHITECTURE.md).

- **Organization domain:** the workspace is an organization aggregate with a real identity (schema v10); roles and least role per action; membership designed.
- **Authorization:** five layers on every command and AI request; the tenant boundary checked on every write's change set.
- **Persistence:** row-level change sets from the autosaver, proven sufficient by replay; IndexedDB unchanged.
- **Hybrid execution:** one tested job contract (leases, heartbeats, cancellation, idempotent results) for cloud and local executors.
- **Providers, events, usage:** managed / BYOK / local configuration without secrets; tenant-safe event envelope; usage records without invented prices.
- **Docs:** ownership matrix, security boundaries and threat model, hybrid execution, migration strategy.

### 2.9 Next (recommended): Supabase and backend foundation

**Status (2026-12-05): preparation complete, implementation not approved.**

- Local Supabase stack, approved packages, worker and API security design (W1–W3) and gates G0–G6 are in place: see `docs/PHASE_2_9_PREIMPLEMENTATION_REPORT.md` and `docs/PHASE_2_9_PLAN.md` (revision 2).
- No schema, auth, API or worker exists yet.

- Authentication (Supabase Auth), organizations and memberships tables, invitations.
- Postgres schema from the ownership matrix: `organization_id` everywhere, composite foreign keys, RLS on every table.
- A `StorageService` that applies change sets; first upload of a local workspace.
- Server endpoints for the job contract; a cloud worker; local-agent pairing.
- Secret manager for BYOK. Still pending from 2.7: more Gemini scenarios. Open from 2.8: profile the intermittent stall in the 2.7 browser suite (see the Phase 2.8 report §20).

### Later in Phase 2

- Real `AgentService` implementations behind provider registry (bring-your-own API key, stored locally or via small proxy).
- Task execution lifecycle (queued → running → streaming → artifact → review), cancellation, retries, cost/usage tracking.
- Artifacts model (documents, code, designs) with viewers.
- Agent personas / system prompts per role; per-employee configuration.
- Employee-to-employee handoffs and dependencies between tasks.

## Phase 3 — Collaboration and orchestration

- Manager agent decomposes project briefs into tasks and assigns them (human approval gate).
- Inter-department workflows (Design → Frontend → QA), review loops, blocking and escalation.
- Meetings (visualised in the meeting room) producing decisions/summaries.
- Project timeline, Gantt-style view, reporting.

## Phase 4 — Department expansion

- Product Management, DevOps, Security, Marketing, Research.
- Department registry becomes data-driven; office layout editor; hiring/firing/customising employees.
- Tool access per department (repo, browser, CI, docs) with permission model.

## Phase 5 — Platform

- Optional backend: accounts, cloud sync, shared workspaces, multi-user.
- Plugin/extension API for custom departments and tools.
- Marketplace of employee templates; import/export of teams.
- Observability, audit log, safety and approval policies.

## Cross-cutting backlog

- Multi-tab consistency — done for agent runs and saves (Phases 2.2 and 2.3).
- Custom sprite sheets and tilesets replacing procedural textures (art pass towards the reference); Reception and Lounge rooms; sound design.
- Internationalisation.
- E2E tests (Playwright).
- Theming (dark mode first).
