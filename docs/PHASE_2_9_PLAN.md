# Phase 2.9 plan: Cloud backend foundation (revision 2; design approved in principle, implementation NOT approved)

**Status:** revision 2, after the pre-implementation audit and environment preparation (2026-12-05). Nothing in it has been built. Revision 1 is kept verbatim in `PHASE_2_9_PLAN_v1_ORIGINAL.md`.

**Companion documents (revision 2):** `PHASE_2_9_AUDIT.md` (verified findings), `PHASE_2_9_WORKER_SECURITY_DESIGN.md` (lease model, API trust boundary, write-behind, test matrix), `PHASE_2_9_DATABASE_PRIVILEGE_MATRIX.md`, `PHASE_2_9_RESOURCE_MEASUREMENTS.md`, `PHASE_2_9_PREIMPLEMENTATION_REPORT.md`.

### Founder decision log

| Date       | Decision         | Record                                                                                                                                                                                                                                                       |
| ---------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-12-05 | P1               | Docker Desktop with WSL2 integration (installed: 4.101.0)                                                                                                                                                                                                    |
| 2026-12-05 | P2 + `@types/pg` | `supabase` (dev), `pg`, `jose` (server only), `@supabase/supabase-js` (browser auth only, publishable/anon key), `@types/pg` (dev); exact pins                                                                                                               |
| 2026-12-05 | D1–D7            | as in §F (D7 Vault: conditional on verification; local verification passed with stand-in roles)                                                                                                                                                              |
| 2026-12-05 | **W1**           | Workers propose; the trusted API executes every proposed action through the existing shared command/gateway layer. A worker never mutates workspace state; a proposal is not an approval (worker design §4)                                                  |
| 2026-12-05 | **W2**           | No direct browser-to-PostgREST access initially. Browser reads and writes go through the API; application tables and privileged functions are not exposed to browser roles. Direct browser reads may be reconsidered only through a separate security review |
| 2026-12-05 | **W3**           | Lease 60 s, heartbeat 20 s (initial defaults); database clock authoritative (worker design §3)                                                                                                                                                               |
| 2026-12-05 | P4               | **BYOK** is the initial live provider path for the cloud worker. Managed AI usage is excluded from live worker testing unless separately approved                                                                                                            |
| 2026-12-05 | WSL              | `.wslconfig` `[experimental] autoMemoryReclaim=dropCache` applied (measured effect: none detectable; see resource measurements)                                                                                                                              |
| 2026-12-05 | Tests            | Live-provider test: keep the new assertions; test cap = production default 24; separate per-test provider-call ceiling; opt-in only                                                                                                                          |
| 2026-12-05 | Git              | One preparation commit; no push                                                                                                                                                                                                                              |
| 2026-12-05 | G0               | Approved: implementation stage begins with G1 only (stop at the G1 gate with evidence)                                                                                                                                                                       |
| 2026-12-05 | G1 finding       | `deleteProject` clears `projectId` on meetings about the deleted project (meetings kept, unlinked); `meetings.projectId` stays a LIVE reference. Evidence: `PHASE_2_9_G1_REPORT.md` §3.1                                                                     |
| 2026-12-05 | G1               | **Approved** (evidence: `PHASE_2_9_G1_REPORT.md`); committed; G2 requires a separate approval                                                                                                                                                                |
| 2026-12-05 | G2               | **Approved** (evidence: `PHASE_2_9_G2_REPORT.md`); committed; G3 requires a separate approval                                                                                                                                                                |
| 2026-12-05 | G3 D1            | Approved with restrictions: `lease_owner` may see across organizations only queued jobs, expired leases (claim-time sweeper) and the one organization being claimed; nothing else                                                                            |
| 2026-12-05 | G3 D2            | Credential lookup **declined** for G3, deferred to G5; worker security case 8 deferred to G5                                                                                                                                                                 |
| 2026-12-05 | G3 D3            | Limits: 2 executing/org, 200 claims/org/day, 30 claims/executor/min, 3 attempts, 5-minute aging                                                                                                                                                              |
| 2026-12-05 | G3 aging         | Priority range **0..10** (not -10..10) so the overtaking bound is 50 minutes; absolute wait is capacity-dependent                                                                                                                                            |
| 2026-12-05 | G3 D4            | Case 16: worker half G3, API half G4; case 8: G5                                                                                                                                                                                                             |
| 2026-12-05 | G3               | Implemented and evidenced in `PHASE_2_9_G3_REPORT.md` (awaiting gate approval)                                                                                                                                                                               |

### Changes from revision 1

| Area             | Revision 1                                                            | Revision 2 (why)                                                                                                                                                                                  |
| ---------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime          | `createRuntime`                                                       | `createAgentRuntime` (`src/runtime/runtime.ts:303`); the other name never existed                                                                                                                 |
| Worker scope     | RLS on `current_setting('app.job_org')`                               | **Rejected.** Any role can `set_config`. Replaced by DB-issued, hashed, expiring lease tokens validated inside every worker function; the worker has no table privileges (worker design §1–3, §5) |
| Worker writes    | Server-side `createCommands` inside the worker writes the workspace   | Decision W1: the API re-executes each proposed action through the gateway; the worker never writes workspace rows (worker design §4)                                                              |
| Object placement | `app.is_member` etc. (schema unspecified, tables implied in `public`) | Nothing in `public`: Supabase default privileges grant `anon`/`authenticated` full DML + EXECUTE there (verified)                                                                                 |
| BYOK decryption  | Definer function checking `app.job_org`                               | `worker_api.resolve_credential(job, token, ref)` owned by a narrow `credential_owner`; Vault delegation verified on the local stack                                                               |
| Run persistence  | "repository-backed RunStore"                                          | Write-behind store flushed in `RunCoordination.persisted()` (the runtime's existing pre-model-call barrier), CAS per run, recovery sequence defined                                               |
| Approval pause   | "result paused"                                                       | Job status `paused`; `pause()` clears the lease hash; approval/rejection/expiry re-queues in the same transaction                                                                                 |
| References       | all live references → FKs                                             | live vs history classification table below; cycles need `DEFERRABLE` FKs; the `'user'` sentinel in messages needs its own column                                                                  |
| Config file      | `config.toml`                                                         | the CLI 3.5.0 generates `supabase/config.jsonc`                                                                                                                                                   |
| Gates            | RLS suite before API                                                  | Gates G0–G6 below, each with evidence                                                                                                                                                             |

**Source of truth:** the Phase 2.8 code and docs.

- Code: `domain/rules/{organization,authorization,tenancy,jobs,providers,events,usage}.ts`, `commands/createCommands.ts`.
- Docs: `SAAS_ARCHITECTURE.md`, `ENTITY_OWNERSHIP_MATRIX.md`, `SAAS_SECURITY_BOUNDARIES.md`, `HYBRID_EXECUTION_ARCHITECTURE.md`.

**Success criterion (the founder's):** a working Supabase connection is not success. Phase 2.9 succeeds only when authenticated, two-organization tests against the real database prove three things:

- one organization cannot read or write another's data;
- this holds through the API **and** directly against Postgres with a user's token;
- this holds for a cloud worker too.

## 0. What already exists and is reused unchanged (verified in code)

| Asset                 | Fact                                                                                                                                                                           | Reuse in 2.9                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Command layer         | Pure handlers; `createCommands({ store, clock, ids, resolveContext })`; layers 1–5; `checkChangeBoundary` on every write and every gateway result                              | Runs **on the server** for every cloud write                                                                      |
| Authorization context | `AuthorizationContext { principal, organizationId }`; `user` principal with `membership`                                                                                       | The server builds it from the verified JWT plus the membership row                                                |
| Change sets           | `diffWorkspace` / `applyChangeSet`; the autosaver passes `SaveOptions.changes`; replay proven                                                                                  | The server applies the change set of each command as row upserts and deletes                                      |
| Storage seam          | `StorageService` (IndexedDB, memory)                                                                                                                                           | IndexedDB stays for local mode and as a cache                                                                     |
| Runtime               | `createAgentRuntime` (rev. 2 correction) takes injected `gatewayFor`, `readerFor`, `providers`, `runs: RunStore`, `coordination: RunCoordination`, `clock`; no browser imports | The cloud worker runs the **same runtime**; `RunCoordination` is implemented with job leases instead of Web Locks |
| Job contract          | `claimJob`, `heartbeat`, `reclaimExpired`, `requestCancel`, `submitResult`, `checkExecutor` (pure, tested)                                                                     | Called inside DB transactions by the job endpoints                                                                |
| Provider service      | `server/` (Node, TypeScript run directly by `node`), write-only credentials, loopback, origin allow-list                                                                       | Grows into the API server (one process, modules), not microservices                                               |
| Providers             | `gemini.ts`, `openaiCompatible.ts` with an injectable `fetch`                                                                                                                  | Used by the worker; keys come from the secret store                                                               |

**Does not exist** (do not claim): authentication, users, memberships at runtime, any database, RLS, outbox, usage table, a job table, a worker, pairing.

## 1. Supabase project and environments

- **Three environments:**
  - `local`: Supabase CLI stack in Docker; used by all automated tests.
  - `staging` and `production`: hosted projects. Not created in 2.9 unless the founder approves.
- **Repository:** `supabase/` directory with `config.jsonc` (generated by CLI 3.5.0; trimmed: Studio, Realtime, Storage, Edge Runtime, Analytics disabled), `migrations/` (plain SQL, sequential) and `tests/` (pgTAP). Schema changes go only through migrations; dashboard edits are not allowed.
- **Keys** (verified on CLI 3.5.0: `supabase status -o env` issues `PUBLISHABLE_KEY` + `ANON_KEY` for browsers and `SECRET_KEY` + `SERVICE_ROLE_KEY` + `JWT_SECRET` that must never reach a browser; the hosted project's JWT signing scheme must be re-checked when it is created):
  - browser: the project URL and the **publishable or anon** key only;
  - server and worker: the **secret or service** key and the database URL, from environment variables never shipped to Vite (no `VITE_` prefix; a lint and build check fails if one appears in `dist/`).
- **Config validation:** the server refuses to start with missing or malformed configuration and prints which variable is wrong, never its value.

## 2. PostgreSQL schema (from ENTITY_OWNERSHIP_MATRIX)

- **Platform tables:**
  - `organizations(id text pk, name, slug unique, status, revision bigint, created_at)`; `revision` is the compare-and-set for the aggregate, like today's snapshot revision.
  - `profiles(user_id uuid pk references auth.users, display_name)`.
  - `memberships(organization_id, user_id, role, status, joined_at, pk(organization_id, user_id))`.
- **One table per workspace collection** (13): `departments`, `employees`, `projects`, `tasks`, `meetings`, `activity`, `notifications`, `access_profiles`, `approvals`, `executions`, `agent_configs`, `messages`, `plans`. Plus `organization_settings`, `runs`, `jobs`, `usage_records`, `event_outbox`, `provider_configurations`, `credentials_meta`.
- **Row shape** (recommended, decision D1):
  - `organization_id text not null`, `id text not null`, primary key `(organization_id, id)`;
  - **real columns for every reference** in `REFERENCES`;
  - `body jsonb` for the rest of the entity (validated by the same TypeScript decoders);
  - `updated_at`.

  Reasons: composite foreign keys need real columns; jsonb avoids 13 hand-mapped schemas drifting from TypeScript types.

- **Live references:** composite foreign keys, e.g. `tasks(organization_id, project_id) → projects(organization_id, id)`. Postgres then **cannot** store a cross-organization link. Note: an all-columns composite foreign key with nullable `project_id` is satisfied when it is NULL, which is the intended behaviour. Every edge of the matrix gets one; arrays (`dependencies`, `participantIds`) become join tables (`task_dependencies`, `meeting_participants`) so they can have foreign keys too.
- **History references:** plain columns, no foreign key (they may go stale by design). Organization-checked at write time (layer 5).
- **Generated test:** a check compares `REFERENCES` in TypeScript with the foreign keys in the catalog (`pg_constraint`), so the two cannot drift. It **fails** if any live reference lacks its composite FK, and it **fails** if a history reference is not on the documented exception list below (so a new reference must be classified on purpose).
- **Revision 2: reference classification** (from `src/domain/rules/tenancy.ts` `REFERENCES`, verified):

  | Collection.field                                     | Kind                             | Class       | DB form                                                                                                                                                                                                             |
  | ---------------------------------------------------- | -------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | departments.leadId                                   | employee                         | live        | composite FK, nullable                                                                                                                                                                                              |
  | employees.departmentId                               | department                       | live        | composite FK                                                                                                                                                                                                        |
  | employees.currentTaskId                              | task                             | live        | composite FK, nullable, **DEFERRABLE** (cycle with tasks.assigneeId); delete semantics must match the handlers (`ON DELETE SET NULL (current_task_id)`, PG ≥ 15) — verified against handler tests at implementation |
  | tasks.projectId / departmentId / assigneeId          | project / department / employee  | live        | composite FKs                                                                                                                                                                                                       |
  | tasks.dependencies[]                                 | task                             | live        | join table `task_dependencies` with two composite FKs                                                                                                                                                               |
  | meetings.participantIds[]                            | employee                         | live        | join table `meeting_participants`                                                                                                                                                                                   |
  | meetings.projectId                                   | project                          | live        | composite FK, nullable                                                                                                                                                                                              |
  | meetings.followUpTaskIds[]                           | task                             | **history** | array in body, no FK (exception)                                                                                                                                                                                    |
  | activity.projectId / taskId / employeeId / meetingId | various                          | **history** | plain columns, no FK (exception)                                                                                                                                                                                    |
  | notifications.relatedEntityId                        | any                              | **history** | plain column, no FK (exception)                                                                                                                                                                                     |
  | accessProfiles.employeeId, agentConfigs.employeeId   | employee                         | live        | composite FK (also the PK)                                                                                                                                                                                          |
  | approvals.requesterId                                | employee                         | live        | composite FK                                                                                                                                                                                                        |
  | approvals.executionId ↔ executions.approvalId        | execution / approval             | live        | composite FKs, **DEFERRABLE INITIALLY DEFERRED** (mutual cycle)                                                                                                                                                     |
  | executions.actorId                                   | employee                         | live        | composite FK                                                                                                                                                                                                        |
  | messages.from / to                                   | employee or the literal `'user'` | live        | `from_employee_id` / `to_employee_id` nullable composite FKs + `from_user boolean`/`to_user boolean` with a check that exactly one is set                                                                           |
  | plans.projectId                                      | project                          | **history** | plain column (exception)                                                                                                                                                                                            |
  | plans.assignments[].employeeId / departmentId        | employee / department            | live        | join table `plan_assignments` with composite FKs                                                                                                                                                                    |
  | plans.assignments[].taskId                           | task                             | **history** | column in `plan_assignments`, no FK (exception)                                                                                                                                                                     |

  Every live reference's deletion behaviour must equal what the command handlers do today (a handler that deletes a project with tasks must either cascade the same way or be refused by the FK, never fail at commit). This is checked per FK at implementation with the existing handler tests run against Postgres.

- **Deletion:** `organizations` uses `on delete restrict`. Purge is an explicit server job (designed lifecycle).
- **Revision 2: retention classes.** Foreign keys are added only where integrity is live. A record that must outlive what it mentions never gets one.

  | Class                             | Records                                                                                                  | Integrity                                                                                                                                                                                                      | Deletion / retention behaviour                                                                                                                             |
  | --------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Live structure                    | departments, employees, projects, tasks, meetings, access profiles, agent configs, plans (+ join tables) | composite FKs                                                                                                                                                                                                  | deleted by commands; deletion behaviour of each FK must equal today's handlers (cascade, refuse or null)                                                   |
  | Immutable execution evidence      | executions, approvals (decided), run records and their deliverables, `command_log`                       | live FKs only on **creation** relationships that the domain never deletes (`executions.actorId`, `approvals.requesterId`, mutual approval↔execution, `runs.employee_id`); results and targets stored as values | never updated after their terminal state, except approval decision fields once; not deleted by workspace commands; removed only by organization purge      |
  | Audit records                     | `event_outbox`, `job_claims`, membership/credential audit rows, `usage_records`                          | org FK only; references by value                                                                                                                                                                               | append-only; retained until organization purge (retention window decided before production)                                                                |
  | Notification and activity history | activity, notifications, meeting follow-ups, plan task links, plan project                               | **no FK** (history exceptions above)                                                                                                                                                                           | survive deletion of the entity they mention; UI shows "deleted"; write-time check only (layer 5)                                                           |
  | Employees                         | AI employees are referenced by evidence                                                                  | live FK                                                                                                                                                                                                        | employees are never hard-deleted by current commands (verify at G1); if that changes, evidence FKs must become `ON DELETE NO ACTION` with archival instead |

  The catalog test (privilege matrix §4.8) fails if a live reference lacks its FK, or if a history reference is not on this exception list.

## 3. Supabase Auth and identity

- Supabase Auth for sign-in. The method (email magic link and/or Google OAuth) is decision D2. No custom password storage.
- The server verifies the access token on **every** request (JWT signature and expiry, against the project's keys), gets `user_id`, and **never** accepts a user ID or organization ID as proof of anything.
- **The active organization:**
  - the client may _request_ an organization (route `/orgs/:orgId/...`);
  - the server loads `memberships where user_id = <jwt.sub> and organization_id = :orgId and status = 'active'`;
  - no row means 404, so another organization's existence is not revealed;
  - the found membership becomes `principal: { kind: 'user', userId, membership }` in `AuthorizationContext`. This is exactly what `authorizeRequest` already checks.
- **Local mode** keeps `local_operator`. It is never available in cloud mode: the server has no code path that builds it.

## 4. Membership and authorization

- **Roles** stay as in Phase 2.8 (`LEAST_ROLE_FOR`, in the domain layer). The server runs the domain check, so action-level authorization has a single implementation.
- **Membership management** gets its own server commands, not workspace commands. They run in the same transaction as their audit event.
  - create organization: the creator becomes owner;
  - invite (by email; invitation token stored hashed, expiring);
  - accept; change role (admin; owner changes owner only); suspend; remove.
- **Invariants,** enforced by database constraints or triggers plus tests:
  - at least one active owner per organization;
  - an admin cannot promote to owner;
  - removing yourself as the last owner is refused.

## 5. Row Level Security (the part that must be strict)

**Principle:** RLS is the _independent_ second enforcement of tenant isolation. It must hold even if the API server has a bug. Fine-grained roles per action stay in the domain layer. RLS enforces **membership and organization**, and coarse read/write by role.

- `alter table … enable row level security` and `force row level security` on **every** table. A CI test queries `pg_class` and `pg_policies` and fails on any table without both, and on any `using (true)` policy outside an explicit allow-list (none planned).
- Helper functions:
  - `app.is_member(org text, min_role text) returns boolean`;
  - `security definer`, `stable`, `set search_path = ''`, owned by a narrow non-BYPASSRLS role;
  - reads `memberships` for `auth.uid()` (the `sub` claim);
  - `revoke execute` from `public`; grant only to `authenticated` and `app_api` (revision 2: our objects live in schemas `app`, `app_private`, `api_private`, `worker_api`, never `public`, because Supabase's default privileges there grant `anon`/`authenticated` EXECUTE and full DML on every new object; verified 2026-12-05).
- **No browser table access (W2):** `anon` and `authenticated` get no USAGE on application schemas and no privileges on any application object; none of our schemas is in PostgREST's `api.schemas`.
- **Read and write policies are for `app_api`:** read `using (app.is_member(organization_id, <least read role>))` for the verified `sub`; tighter where the matrix says so (`access_profiles`, `agent_configs` and `provider_configurations` require admin; `approvals`, `executions` and `runs` require manager).
- **Write policies for the `authenticated` role: none.** Browsers cannot write tables directly, even with a valid token. All writes go through the API server (§6), so the domain rules cannot be bypassed with PostgREST calls. This is decision D3; recommended.
- **The API server does not use the service key for user requests.** It opens a transaction and runs:

  ```
  set local role app_api;
  select set_config('request.jwt.claims', <verified claims>, true)
  ```

  `app_api` has write policies of the form `with check (app.is_member(organization_id, 'member'))`. As a result, RLS still applies to the server's own writes, as defence in depth against a server bug writing to the wrong organization.

- **Workers (revision 2; the `app.job_org` design is rejected):**
  - role `app_worker`: LOGIN, no BYPASSRLS, **no table privileges**, EXECUTE only on `worker_api.*`;
  - every worker function validates `(job_id, token, lease_generation)` against the stored SHA-256 hash, the current generation, the job and cancellation state and `lease_expires_at > clock_timestamp()`, and derives the organization from the job row;
  - the worker proposes actions; only the API executes them (W1);
  - full design, SQL sketch and the 16-case test matrix: `PHASE_2_9_WORKER_SECURITY_DESIGN.md`.
- **API trust boundary (revision 2):** RLS on `app_api` writes protects against API **bugs** (wrong org, missing membership), not against a **compromised** API process, which can set any `sub`. Documented as a trust boundary (worker design §8), not claimed as RLS protection.
- **Service key:** used only by migrations and by tests that set up fixtures. A test asserts that the API and worker code paths never read it.
- **Tests (pgTAP plus TypeScript):**
  - organizations A and B with real users and JWTs;
  - for **every table**: `anon` and `authenticated` cannot select, insert, update or delete anything, via PostgREST (W2: nothing exposed) or direct SQL; as `app_api` with A's verified `sub`, B's rows are unreachable;
  - B's member cannot reach A's data through the API;
  - a suspended member gets nothing;
  - a viewer cannot write through the API;
  - an `app_worker` session cannot read anything without a valid lease, and with A's lease only A (the 16 worker cases).

## 6. Server-side API boundary

- **One Node service** (extending `server/`; a modular monolith with modules `auth`, `orgs`, `workspace`, `runs`, `jobs`, `providers`, `events`). No microservices.
- **Endpoints (first cut):**
  - `GET /orgs` (my memberships);
  - `POST /orgs`;
  - `GET /orgs/:org/workspace` (full aggregate, RLS-filtered read; can later be split);
  - `POST /orgs/:org/commands`: `{ type, input, expectedRevision, idempotencyKey }`;
  - `GET /orgs/:org/runs`, `POST /orgs/:org/runs` (start; enqueues a job);
  - `POST /orgs/:org/runs/:id/cancel`;
  - approval decisions as commands;
  - membership and invitation endpoints;
  - executor endpoints `/executors/claim|heartbeat|result` (§10).
- **The command path:**
  1. Verify the JWT and load the membership (§3), building the context.
  2. `BEGIN`; set role and claims.
  3. Load the organization's workspace rows, lock `organizations.revision` with `FOR UPDATE`, and check `expectedRevision` (otherwise a 409 conflict, the same semantics tabs have today).
  4. Run `createCommands` with `resolveContext = () => context`, over a store holding that state. Layers 1–5 run unchanged.
  5. `diffWorkspace(before, after)` produces the change set; write it as upserts and deletes; outbox rows and the activity row go in the same transaction; increment the revision.
  6. `COMMIT`; return `{ value, revision }`.

  The idempotency key is stored in a `command_log(organization_id, key, result)`, so a retried request returns the first result.

- **Cost note:** loading the whole aggregate per command is fine at current workspace sizes (tens to low thousands of rows). Measure it; partial loading is a later optimisation behind the same interface.
- **Input validation** uses the existing decoders. Request size limits. CORS allow-list. Rate limits per user and per organization (in-process token bucket first).

## 7. Organization-scoped repository

- `OrganizationRepository` (server only) is constructed **with** a verified context. It cannot be built without one.
  - `loadWorkspace(): WorkspaceState`
  - `applyChanges(changeSet, expectedRevision)`
  - `runs.get/put(expectedVersion)`
  - `jobs.*`
- Every query is parameterised by the context's organization. There is no method that takes an organization ID argument, so a caller cannot pass the wrong one.
- On the client, a `CloudStorageService` that uploads change sets is **rejected**: it would make the browser a writer whose computed state the server must trust. In cloud mode the client sends **commands**, not snapshots or change sets. **Decision D4, recommended:** in cloud mode the client's command layer becomes a thin remote proxy (same `commands` API surface for the UI), and the server's result is applied locally. `StorageService` remains for local mode and the read cache. This avoids the browser being a writer whose snapshots the server must trust.

## 8. Cloud persistence vs IndexedDB

- **Cloud mode:**
  - Postgres is the only source of truth;
  - IndexedDB is a **read cache**, keyed by `(user_id, organization_id)`, marked with the server revision, discarded on sign-out or organization switch;
  - **no offline writes in 2.9** (decision D5): the UI shows "offline, read-only";
  - nothing written to IndexedDB is ever uploaded as authoritative.
- **Local mode:** unchanged (IndexedDB authoritative, tab locks, local operator). The app chooses the mode at start. A workspace is either local or cloud, never both.
- **Test:** in cloud mode, tampering with the IndexedDB cache changes nothing on the server, and the next fetch overwrites it.

## 9. Migrating a local workspace

1. Sign in, choose "Move this workspace to the cloud", and pick or create the target organization.
2. The client builds the existing export (`createExport`, schema v10 plus runs) and POSTs it.
3. **The server:**
   - validates with `restoreWorkspace` (the same all-or-nothing rules);
   - **ignores** the file's organization identity (`keepOrganization` semantics);
   - inserts all rows in one transaction into an organization that must be empty (otherwise refuse; no merge in 2.9);
   - inserts runs with their versions;
   - derives `usage_records`.
4. Credentials are never uploaded. The founder re-enters BYOK keys server-side or picks managed.
5. The local copy is kept (renamed "archived local workspace") until the founder deletes it; export stays available.

**Tests:** round trip (export → upload → `GET workspace` deep-equals, organization replaced); a file with a forged organization ID; a corrupt file; upload into a non-empty organization refused; idempotent re-upload with the same key.

## 10. Durable runs and jobs

> **Revision 2:** superseded where it conflicts with `PHASE_2_9_WORKER_SECURITY_DESIGN.md` §3 and §6: only the token **hash** is stored; a `lease_generation` counter; status `paused`; transitions only through `worker_api`/`api_private` functions (no direct UPDATEs by any login role).

- **`runs`:** `(organization_id, id)`, `employee_id` (composite FK), `version` (CAS as today), `status`, `link`, `body jsonb` (transcript, steps, deliverables).
- **`jobs`:**
  - columns per `ExecutionJob`;
  - unique `(organization_id, idempotency_key)`;
  - `lease_token`, `lease_expires_at`;
  - the `jobs.ts` transitions enforced in SQL by conditional updates:
    - claim: `UPDATE … SET … WHERE id = $1 AND status = 'queued' RETURNING`;
    - heartbeat and result: `… WHERE lease_token = $2 AND lease_expires_at > now()`.

  The TypeScript functions decide; the SQL conditions make the decision atomic under concurrency.

- **Claiming:** `FOR UPDATE SKIP LOCKED` to pick the next job for an executor's capabilities.
- **Sweeper:** periodic `reclaimExpired` (in the API process at first).
- **Approval pause:** a run waiting for approval releases its lease (result "paused", added to `jobs.ts` with tests); approval re-enqueues a continuation. No lease is held while a person decides.

## 11. Cloud worker

> **Revision 2:** the runtime is `createAgentRuntime`. The worker's gateway runs speculatively on its `load_context` snapshot; actions are confirmed by the API (decision W1) inside `RunCoordination.persisted()`; run records use a write-behind store. See worker design §4, §6.

- **Same repository, separate entry point** (`server/worker.ts`). Runs `createRuntime` with:
  - `gatewayFor` / `readerFor` from a **server-side `createCommands`** over the org-scoped repository, with `principal: employee`; every proposal goes through layers 1–5, the approval floor and the tenant boundary, exactly as in the browser;
  - `runs`: a repository-backed `RunStore` (versioned);
  - `coordination`: `RunCoordination` implemented by the job lease (`tryExclusive` = "I hold this job's lease"; one active job per employee via a partial unique index);
  - `providers`: managed or BYOK adapters, with keys resolved per call (§12).
- Capabilities `provider:managed`, `provider:byok`, `tools:workspace`. It **never** takes `provider:local` jobs.
- **Limits:** per-organization concurrency caps; the existing hard limits (iterations, duration) unchanged.
- **Local execution stays possible:**
  - local-only mode as today;
  - in cloud mode, a **local agent** (paired device: one-time code shown in the app; device credential bound to one organization, stored hashed) polls `/executors/claim` for `provider:local` jobs and runs the same runtime against the API.

  The local agent is the last step of 2.9 or the first of 2.10 (decision D6).

## 12. Managed AI and BYOK credentials

- **Initial live path: BYOK** (founder decision P4). **Managed AI is excluded from initial live worker testing** unless separately approved; no shared managed-provider spending.
- **Managed (designed, not in initial tests):** the key lives in the worker's environment or secret manager. Organizations never see it.
- **BYOK:**
  - the key is POSTed once over TLS to `/orgs/:org/credentials` (admin only);
  - stored in **Supabase Vault** (or an equivalent; decision D7);
  - the table `credentials_meta(organization_id, credential_ref, provider_kind, last4, created_by, created_at)` holds metadata only;
  - `provider_configurations` holds `credential_ref` (validated by `validateProviderConfiguration`).
- **Decryption (revision 2):** only through `worker_api.resolve_credential(job, token, generation, ref)`, owned by `credential_owner` (not BYPASSRLS), executable by `app_worker` alone; the org comes from the validated lease, never a setting. Secrets are passed only as bound parameters (a literal in a failing statement reaches the Postgres log; verified). The API role cannot decrypt. No endpoint returns a key; the "write-only" property from Phase 2.1 carries over.
- **Log scrubbing:** a logger redaction for the key patterns in `providers.ts`, plus a test feeding a fake key through every error path.
- **Rotation, revocation and secret rules:** worker design §10 (bound parameters only; never interpolated; never logged; never in model input or output).

## 13. Audit events and usage records

- **`activity`:** written by commands, as today, in the same transaction.
- **`event_outbox`:**
  - one row per `envelopeActivity` / `envelopeWorkforceEvent`, unique `idempotency_key`;
  - delivered later (realtime channel per organization, authorised by membership, and webhooks in a later phase);
  - membership and role changes and credential changes also emit audit envelopes.
- **`usage_records`:** written when a job result is accepted (same transaction), unique `idempotency_key`; cost only as reported. No prices or billing.

## 14. Errors, recovery, observability

- **Domain errors** keep their codes; HTTP mapping: `not_authorized` → 403 (404 for non-membership), `tenant_boundary` → 422, revision conflict → 409, validation → 400.
- **Structured JSON logs** with `request_id`, `organization_id`, `user_id` or `executor_id`, `correlation_id`. Never bodies with secrets (scrubber).
- **Health:** `/health` (process) and `/ready` (database reachable, migrations at the expected version).
- **Recovery:**
  - job sweeper;
  - idempotent commands and results;
  - a worker crash leads to lease expiry and requeue (or failure after max attempts);
  - the browser re-fetches on 409.
- **Metrics** (log-derived at first): command latency, conflicts, job queue depth, lease expiries, provider errors.

## 15. Integration and security testing

1. **pgTAP RLS suite:** every table × {select, insert, update, delete} × {own org, other org, non-member, suspended, viewer}. Plus the RLS-enabled and forced catalog check, and the foreign-key-vs-`REFERENCES` drift check.
2. **API tests against the local Supabase:**
   - two organizations with real sign-ins;
   - forged `:org` route;
   - forged organization IDs in the body;
   - expired or invalid JWT;
   - role matrix (one action per least role);
   - command idempotency and revision conflicts;
   - cross-organization reference through the API (layer 5) **and** through direct SQL (composite FK).
3. **Worker tests:**
   - job claim for another organization refused;
   - lapsed lease;
   - duplicate result;
   - cancel;
   - a gateway proposal referencing another organization refused;
   - BYOK decryption from the wrong organization refused.
4. **Secret tests:** no key in API responses, logs, `dist/`, IndexedDB or exports.
5. **Migration tests** (§9).
6. **Regression:** the whole existing unit suite and the browser suites still pass in **local mode**.
7. **Not claimed until these pass:** "tenant isolation", in any document.
8. **Revision 2 additions:** the 16 worker cases; the catalog checks of the privilege matrix §4; the `local_operator` regression test (worker design §8); a secret-log test that drives a fake key through every server error path and greps the Postgres container log and the server log.

## D0. Implementation gates (revision 2)

**Rules for every gate:**

- a gate passes only on **attached evidence** (test output with exact passed, failed, skipped and timed-out counts; commands; commit hash);
- documentation saying it should pass never counts;
- a failing, skipped or timed-out required test means the gate is **not passed**;
- every gate ends with **explicit founder approval** before the next one starts. No production tenant-isolation claim is made before G2, G3 and G4 pass with real multi-organization tests.

### G0. Implementation approval

- **Purpose:** authorize the implementation stage.
- **Prerequisites:** this revision; worker design; privilege matrix; preparation report; preparation commit.
- **Required implementation:** none.
- **Security properties:** n/a.
- **Automated tests:** existing suite green at the preparation commit.
- **Manual verification:** the founder reviews the design documents.
- **Evidence:** the preparation report; commit hash.
- **Failure conditions:** any unresolved critical finding in the report.
- **Founder approval:** required, explicitly, for the implementation stage.

### G1. Schema, roles and catalog

- **Purpose:** the database objects exist with the designed privileges.
- **Prerequisites:** G0.
- **Required implementation:** migrations for platform and workspace tables in `app`/`app_private`, join tables, composite FKs (deferrable cycles), roles, schemas, revokes, default privileges, `supabase/config.jsonc` with no application schema exposed.
- **Security properties:** nothing in `public`; RLS enabled and forced everywhere; no browser-role privileges; definer functions with fixed `search_path` and allow-listed owners.
- **Automated tests:** migrations apply on a fresh stack (`supabase db reset`); all catalog checks (privilege matrix §4.1–4.9); FK-vs-`REFERENCES` drift check with the history exception list; handler deletion tests against Postgres.
- **Manual verification:** review of every migration's grants.
- **Evidence:** pgTAP output (counts); `supabase db reset` log.
- **Failure conditions:** any catalog check failing; any object in `public`; any `USING (true)`; any role with BYPASSRLS besides the stock privileged ones.
- **Founder approval:** required.

### G2. RLS and data isolation (before any API code)

- **Purpose:** prove database-enforced isolation.
- **Prerequisites:** G1.
- **Required implementation:** RLS policies, `app.is_member`, membership owner invariants (triggers/constraints).
- **Security properties:** org A's members cannot read or write B through `app_api`; browser roles reach nothing; suspended and removed members get nothing; role floors per table; owner invariants hold.
- **Automated tests:** every table × {select, insert, update, delete} × {non-member, suspended, viewer, member, manager, admin, owner, `anon`, `authenticated`, `app_api` with A/B subjects, `app_worker`}, with **two real organizations and real JWTs** from the local GoTrue; PostgREST HTTP checks that no application data is reachable.
- **Manual verification:** spot-check with `psql` as each role.
- **Evidence:** suite output with counts per table.
- **Failure conditions:** any cross-org row visible or writable; any browser-role access; any timeout.
- **Founder approval:** required. **No API code before G2.**

### G3. Worker lease security (before any worker code)

- **Purpose:** prove the lease model.
- **Prerequisites:** G2.
- **Required implementation:** `app_private.jobs`/`executors`/`job_claims`; `validate_lease`; the `worker_api` functions; `api_private` job functions.
- **Security properties:** worker design §1 (all 12), W3 requirements.
- **Automated tests:** the 16 cases of worker design §5 as pgTAP and Node tests against **real roles** (concurrency case with two connections); each case reported individually.
- **Manual verification:** review of every definer function against the checklist (worker design §2).
- **Evidence:** per-case results with real roles; `npm run supabase:probes` remains green.
- **Failure conditions:** any of the 16 not passing; any `worker_api` function without lease validation; any worker table privilege.
- **Founder approval:** required. **No worker code before G3.**

### G4. API, identity and the shared command layer

- **Purpose:** the trusted API executes commands and worker proposals safely.
- **Prerequisites:** G3.
- **Required implementation:** config loader (fail-safe, names but never prints values); JWT verification with `jose` (signature, `exp`, `iss`, `aud`); `createServerCommands` with mandatory resolver; reviewed server import allow-list (worker design §9); command endpoint with revision CAS and `command_log` idempotency; executor action endpoint (W1 steps 1–7); `/health`, `/ready`; JSON logs with request ids and redaction.
- **Security properties:** no `local_operator` in cloud; worker-supplied actor, org, permission and approval claims ignored; approval floor enforced; confirmed results only after commit.
- **Automated tests:** the factory contract test (worker design §8); `cloudIdentity.test.ts`; `sharedBoundary.test.ts` extended with the server roots; forged org route and body ids; expired, invalid and wrong-audience JWTs; role matrix; idempotency and conflicts; worker case 16 through the API; secret-log test over every error path.
- **Manual verification:** review of the lint boundary change.
- **Evidence:** test counts; lint config diff.
- **Failure conditions:** any path reaching a handler without a verified identity; any fallback to `localContext`; any worker proposal executed without the gateway.
- **Founder approval:** required.

### G5. Worker, write-behind persistence and BYOK

- **Purpose:** the worker runs real jobs safely.
- **Prerequisites:** G4.
- **Required implementation:** `server/worker.ts` composing `createAgentRuntime`; lease coordination; durable write-behind journal and salvage (worker design §6); `resolve_credential`; BYOK write and rotation endpoints.
- **Security properties:** no release while unflushed; no stale overwrite; no duplicate mutation after crash; worker-only decryption; no secret in logs, responses, exports or model I/O.
- **Automated tests:** crash-and-salvage tests (kill the worker between append and flush; after a flush before release; during a pause); lease-loss tests; approval pause and resume; cross-org credential refusal; secret-scan of the Postgres container log, server logs and run records after a fake-key run.
- **Manual verification:** inspect the journal and DB after induced crashes.
- **Evidence:** test counts; log scan output.
- **Failure conditions:** any duplicate mutation, lost acknowledged write, stale overwrite or secret occurrence.
- **Founder approval:** required.

### G6. Acceptance

- **Purpose:** end-to-end acceptance in the founder's development environment.
- **Prerequisites:** G5.
- **Required implementation:** cloud client mode (sign-in, org picker, remote command proxy, read cache, offline read-only); local-to-cloud migration.
- **Security properties:** local mode unchanged; cache tampering has no server effect; credentials never uploaded by migration.
- **Automated tests:** full unit suite; browser suites in local mode; cloud-mode browser tests; migration tests; **one real BYOK cloud-worker run** (founder's key; managed AI excluded).
- **Manual verification:** two organizations, two users, side by side.
- **Evidence:** exact counts per suite; the live run log with secrets redacted.
- **Failure conditions:** any regression; any timed-out required suite; any isolation failure.
- **Founder approval:** required before any tenant-isolation claim in any document.

## D. Sequence and dependencies

1. **Prerequisites** (founder): approve packages, Docker and the Supabase CLI, and decisions D1–D7.
2. `supabase/` scaffolding with the local stack, the config validator and the secret-leak build check. _(depends on 1)_
3. Schema migrations: platform tables, the 13 collections plus join tables, composite FKs, RLS on everything with `app.is_member`; pgTAP suite and catalog checks. **Gate: RLS suite green before any API code.** _(2)_
4. Auth: JWT verification, `/orgs`, organization creation and owner membership; context building; the local-operator path absent in cloud mode. _(3)_
5. `OrganizationRepository` and the command endpoint, with revision CAS, the idempotency log, change-set writes, outbox and activity in the transaction. API security tests. _(4)_
6. Cloud mode in the client: sign-in, organization picker, remote command proxy, IndexedDB read cache, offline read-only. Local mode untouched; browser suites in local mode. _(5)_
7. Workspace upload (migration). _(5)_
8. Runs and jobs tables, job endpoints, sweeper; `jobs.ts` "paused" extension. _(5)_
9. Cloud worker: runtime with the server gateway, lease-backed `RunCoordination`, managed provider. _(8)_
10. BYOK: Vault, credential endpoints, worker-only decryption. _(9)_
11. Usage records and the audit outbox on job results and membership changes. _(8, 9)_
12. Local agent pairing (or deferred to 2.10). _(8)_
13. Report: an acceptance table backed by the security suites' evidence.

Critical path: 3 → 4 → 5 → 8 → 9. Steps 6, 7 and 10–12 can proceed in parallel after their dependencies.

## E. Risks

| Risk                                                                                                         | Likelihood      | Impact   | Mitigation                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------ | --------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An RLS policy gap on one table                                                                               | Medium          | Critical | Catalog check (every table RLS-enabled and forced), per-table pgTAP matrix, no client write policies                                                                                                      |
| The server's service key used on a user path (bypasses RLS)                                                  | Medium          | Critical | Role switching per transaction; a test that the API and worker never load the service key                                                                                                                 |
| jsonb bodies drift from TypeScript types                                                                     | Medium          | Medium   | Same decoders on read and write; round-trip tests                                                                                                                                                         |
| Full-aggregate load per command too slow                                                                     | Low now         | Medium   | Measure; partial loading behind the repository later                                                                                                                                                      |
| Two writers (IndexedDB vs Postgres) in cloud mode                                                            | Medium          | High     | Cloud mode sends commands only; cache never uploaded (D4, D5)                                                                                                                                             |
| Docker memory on this machine (revision 2: measured)                                                         | Low             | Medium   | Stack ≈ 0.2 GB containers + ≈ 1 GB VM; page cache after image pulls held ≈ 4.3 GB until dropped. Recommended `.wslconfig` `autoMemoryReclaim=dropCache` (founder decision). Hosted dev project not needed |
| A narrow definer/owner role created in `public` is callable by `anon`/`authenticated` (revision 2: verified) | High if ignored | Critical | Nothing in `public`; catalog check 3–5                                                                                                                                                                    |
| Worker credential stolen                                                                                     | Low             | High     | Bounded per worker design §7; not eliminated                                                                                                                                                              |
| Supabase key or SDK changes vs memory                                                                        | Medium          | Low      | Verify against current docs at setup; pin versions                                                                                                                                                        |
| Worker runaway costs (managed provider)                                                                      | Medium          | High     | Per-organization concurrency and daily run caps; existing hard limits                                                                                                                                     |
| Scope creep (billing, SSO)                                                                                   | High            | Medium   | Out of scope; designed only                                                                                                                                                                               |

## F. Decisions and prerequisites needing founder approval

- **P1.** ~~Install the Supabase CLI and Docker Desktop~~ — **done 2026-12-05** (Docker Desktop 4.101.0, CLI 3.5.0).
- **P2.** New npm packages (**approved and installed 2026-12-05**, exact pins: `supabase` 3.5.0 dev; `pg` 8.23.1, `jose` 6.2.19, `@supabase/supabase-js` 2.120.0; `@types/pg` 8.23.1 dev):
  - `@supabase/supabase-js` (client auth);
  - a Postgres driver for the server (`pg` or `postgres`);
  - a JWT library (`jose`) if the SDK's verification is not used.
- **P3.** Create a Supabase account and projects (who owns them; region; free tier for dev).
- **P4.** **Decided:** BYOK for the initial live cloud-worker test; managed AI excluded from live worker testing unless separately approved.
- **D1.** Row shape: reference columns plus jsonb body (recommended) vs fully normalised columns.
- **D2.** Sign-in methods: email magic link and/or Google.
- **D3.** No direct client writes; all writes via the API (recommended).
- **D4.** Cloud mode client sends commands, not snapshots (recommended).
- **D5.** No offline writes in cloud mode in 2.9 (recommended).
- **D6.** Local agent pairing in 2.9 or 2.10.
- **D7.** Secret store: Supabase Vault — **approved conditionally; local verification passed** for worker-only decryption (worker design §10); hosted-project behaviour still to verify.
- **W1–W3:** **decided** 2026-12-05 (decision log above; worker design §0).
- **Git:** one preparation commit approved; push not approved.
