# Phase 2.9 plan, revision 1 (ORIGINAL, SUPERSEDED — kept verbatim for comparison; see PHASE_2_9_PLAN.md)

**Status:** a proposal awaiting founder approval. Nothing in it has been built.

**Source of truth:** the Phase 2.8 code and docs.

- Code: `domain/rules/{organization,authorization,tenancy,jobs,providers,events,usage}.ts`, `commands/createCommands.ts`.
- Docs: `SAAS_ARCHITECTURE.md`, `ENTITY_OWNERSHIP_MATRIX.md`, `SAAS_SECURITY_BOUNDARIES.md`, `HYBRID_EXECUTION_ARCHITECTURE.md`.

**Success criterion (the founder's):** a working Supabase connection is not success. Phase 2.9 succeeds only when authenticated, two-organization tests against the real database prove three things:

- one organization cannot read or write another's data;
- this holds through the API **and** directly against Postgres with a user's token;
- this holds for a cloud worker too.

## 0. What already exists and is reused unchanged (verified in code)

| Asset                 | Fact                                                                                                                                                  | Reuse in 2.9                                                                                                      |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Command layer         | Pure handlers; `createCommands({ store, clock, ids, resolveContext })`; layers 1–5; `checkChangeBoundary` on every write and every gateway result     | Runs **on the server** for every cloud write                                                                      |
| Authorization context | `AuthorizationContext { principal, organizationId }`; `user` principal with `membership`                                                              | The server builds it from the verified JWT plus the membership row                                                |
| Change sets           | `diffWorkspace` / `applyChangeSet`; the autosaver passes `SaveOptions.changes`; replay proven                                                         | The server applies the change set of each command as row upserts and deletes                                      |
| Storage seam          | `StorageService` (IndexedDB, memory)                                                                                                                  | IndexedDB stays for local mode and as a cache                                                                     |
| Runtime               | `createRuntime` takes injected `gatewayFor`, `readerFor`, `providers`, `runs: RunStore`, `coordination: RunCoordination`, `clock`; no browser imports | The cloud worker runs the **same runtime**; `RunCoordination` is implemented with job leases instead of Web Locks |
| Job contract          | `claimJob`, `heartbeat`, `reclaimExpired`, `requestCancel`, `submitResult`, `checkExecutor` (pure, tested)                                            | Called inside DB transactions by the job endpoints                                                                |
| Provider service      | `server/` (Node, TypeScript run directly by `node`), write-only credentials, loopback, origin allow-list                                              | Grows into the API server (one process, modules), not microservices                                               |
| Providers             | `gemini.ts`, `openaiCompatible.ts` with an injectable `fetch`                                                                                         | Used by the worker; keys come from the secret store                                                               |

**Does not exist** (do not claim): authentication, users, memberships at runtime, any database, RLS, outbox, usage table, a job table, a worker, pairing.

## 1. Supabase project and environments

- **Three environments:**
  - `local`: Supabase CLI stack in Docker; used by all automated tests.
  - `staging` and `production`: hosted projects. Not created in 2.9 unless the founder approves.
- **Repository:** `supabase/` directory with `config.toml`, `migrations/` (plain SQL, sequential) and `tests/` (pgTAP). Schema changes go only through migrations; dashboard edits are not allowed.
- **Keys** (use the key names the current Supabase CLI and dashboard issue; check at setup, as the key scheme has changed recently):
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
- **Generated test:** a check compares `REFERENCES` in TypeScript with the foreign keys in the catalog (`information_schema`), so the two cannot drift.
- **Deletion:** `organizations` uses `on delete restrict`. Purge is an explicit server job (designed lifecycle).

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
  - `security definer`, `stable`, `set search_path = ''`;
  - reads `memberships` for `auth.uid()`;
  - `revoke execute` from `public`; grant only to `authenticated`.
- **Read policies:** `using (app.is_member(organization_id, 'viewer'))`. Tighter where the matrix says so: `access_profiles`, `agent_configs` and `provider_configurations` require admin; `approvals`, `executions` and `runs` require manager.
- **Write policies for the `authenticated` role: none.** Browsers cannot write tables directly, even with a valid token. All writes go through the API server (§6), so the domain rules cannot be bypassed with PostgREST calls. This is decision D3; recommended.
- **The API server does not use the service key for user requests.** It opens a transaction and runs:

  ```
  set local role app_api;
  select set_config('request.jwt.claims', <verified claims>, true)
  ```

  `app_api` has write policies of the form `with check (app.is_member(organization_id, 'member'))`. As a result, RLS still applies to the server's own writes, as defence in depth against a server bug writing to the wrong organization.

- **Workers:**
  - role `app_worker`, with no membership;
  - policies check `organization_id = current_setting('app.job_org')`, set only after the job claim succeeds inside the same transaction;
  - a worker can touch exactly one organization per transaction.
- **Service key:** used only by migrations and by tests that set up fixtures. A test asserts that the API and worker code paths never read it.
- **Tests (pgTAP plus TypeScript):**
  - organizations A and B with real users and JWTs;
  - for **every table**: A cannot select, insert, update or delete B's rows, via PostgREST and via direct SQL as `authenticated`;
  - B's member cannot reach A's data through the API;
  - a suspended member gets nothing;
  - a viewer cannot write through the API;
  - an `app_worker` transaction for org A cannot read B.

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

- **Managed:** the key lives in the worker's environment or secret manager. Organizations never see it.
- **BYOK:**
  - the key is POSTed once over TLS to `/orgs/:org/credentials` (admin only);
  - stored in **Supabase Vault** (or an equivalent; decision D7);
  - the table `credentials_meta(organization_id, credential_ref, provider_kind, last4, created_by, created_at)` holds metadata only;
  - `provider_configurations` holds `credential_ref` (validated by `validateProviderConfiguration`).
- **Decryption:** only through a `security definer` function executable by `app_worker` alone, which checks `credential_ref` belongs to `current_setting('app.job_org')`. The API role cannot decrypt. No endpoint returns a key; the "write-only" property from Phase 2.1 carries over.
- **Log scrubbing:** a logger redaction for the key patterns in `providers.ts`, plus a test feeding a fake key through every error path.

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

| Risk                                                                             | Likelihood | Impact   | Mitigation                                                                                           |
| -------------------------------------------------------------------------------- | ---------- | -------- | ---------------------------------------------------------------------------------------------------- |
| An RLS policy gap on one table                                                   | Medium     | Critical | Catalog check (every table RLS-enabled and forced), per-table pgTAP matrix, no client write policies |
| The server's service key used on a user path (bypasses RLS)                      | Medium     | Critical | Role switching per transaction; a test that the API and worker never load the service key            |
| jsonb bodies drift from TypeScript types                                         | Medium     | Medium   | Same decoders on read and write; round-trip tests                                                    |
| Full-aggregate load per command too slow                                         | Low now    | Medium   | Measure; partial loading behind the repository later                                                 |
| Two writers (IndexedDB vs Postgres) in cloud mode                                | Medium     | High     | Cloud mode sends commands only; cache never uploaded (D4, D5)                                        |
| Docker unavailable or heavy on this machine (4 GB VRAM laptop; Docker needs RAM) | Medium     | Medium   | Fall back to a hosted **dev** project for tests (founder approval; still two-org tests)              |
| Supabase key or SDK changes vs memory                                            | Medium     | Low      | Verify against current docs at setup; pin versions                                                   |
| Worker runaway costs (managed provider)                                          | Medium     | High     | Per-organization concurrency and daily run caps; existing hard limits                                |
| Scope creep (billing, SSO)                                                       | High       | Medium   | Out of scope; designed only                                                                          |

## F. Decisions and prerequisites needing founder approval

- **P1.** Install the Supabase CLI and Docker Desktop (or approve a hosted dev project instead).
- **P2.** New npm packages:
  - `@supabase/supabase-js` (client auth);
  - a Postgres driver for the server (`pg` or `postgres`);
  - a JWT library (`jose`) if the SDK's verification is not used.
- **P3.** Create a Supabase account and projects (who owns them; region; free tier for dev).
- **P4.** Where the managed provider key comes from, and whether managed mode is in 2.9 at all, or BYOK and local only.
- **D1.** Row shape: reference columns plus jsonb body (recommended) vs fully normalised columns.
- **D2.** Sign-in methods: email magic link and/or Google.
- **D3.** No direct client writes; all writes via the API (recommended).
- **D4.** Cloud mode client sends commands, not snapshots (recommended).
- **D5.** No offline writes in cloud mode in 2.9 (recommended).
- **D6.** Local agent pairing in 2.9 or 2.10.
- **D7.** Secret store: Supabase Vault (recommended for 2.9) vs an external KMS.
- **Still open from earlier phases:** the Git checkpoint (in progress), push approval.
