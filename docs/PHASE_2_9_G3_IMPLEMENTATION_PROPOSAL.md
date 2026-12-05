# Phase 2.9 G3: durable job queue and secure worker leases (implementation proposal)

> **Superseded where it differs from the implementation (2026-12-05), see `PHASE_2_9_G3_REPORT.md`:**
>
> - priority range is **0..10** (the −10..10 range gave a 100-minute bound, not 50);
> - credential resolution was **declined** for G3 (D2 → G5);
> - there is no standalone sweeper (it runs inside claiming, D1 scope);
> - claims take one candidate at a time with deadlock-free organization lock ordering;
> - the 'job_claims' table is named `job_events`; failed claims live in `claim_attempt_failures`;
> - `lease_principal` and `sweep_expired` API functions are **G4** / not built.
>
> This document is kept as the reviewed proposal.

**Status: PROPOSAL. Nothing in this document is implemented.** No migration, table, function, grant or runtime change exists for G3. Implementation requires a separate, explicit founder approval.

**Date:** 2026-12-05. **Base:** `master` @ `55101b6` (G2), parent `95dcd67` (G1).

## 1. Executive summary

G3 adds a durable, cross-tenant job queue in `app_private` and a **function-only** worker interface in `worker_api`. Workers hold **database-issued leases**:

- a 256-bit token, stored only as a SHA-256 hash;
- a 60 s expiry by the database clock, renewed by a heartbeat every 20 s;
- a generation counter, so a replaced lease dies at once.

The organization is **always derived from the job row**. Workers never touch application tables, and never mutate the workspace. Under W1 they _propose_ actions to the API (G4), which executes them through the existing gateway.

G3 makes these properties testable against **real roles**:

- all 16 worker security cases;
- concurrency (claims, organization limits, races), crash recovery, pause/resume and idempotent completion.

Two items cannot be fully proven in G3 without later gates, and are proposed as an explicit split (§18): the API half of case 16 (G4), and live BYOK resolution (case 8, unless decision G3-D2 is taken).

## 2. Verified G0–G2 foundation (2026-12-05, live database)

| Check                         | Result                                                                                                         |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Git                           | `master`, HEAD `55101b6`, parent `95dcd67`, 5 commits ahead of `origin`, clean tree, nothing staged or stashed |
| Migrations from scratch       | `supabase db reset` exit 0, 5 migrations applied                                                               |
| `npm run test:db:sql` (pgTAP) | **27/27 PASS** (G1 catalog 21 + G2 policies 6)                                                                 |
| `npm run test:db` (vitest)    | **36/36 passed**; isolation matrix **3,240 checks, 0 mismatches**                                              |

Answers to the foundation questions (from the live catalog):

1. **Schemas:** `app`, `app_private`, `api_private` (empty), `worker_api` (empty), plus Supabase's own.
2. **PostgREST exposure:** `public` and `graphql_public` only (`supabase/config.jsonc`). HTTP checks (G1, G2) return 404/406 for application paths, even with a real user token.
3. **Roles:** `app_api`, `app_worker`, `lease_owner`, `credential_owner`, `api_owner`. All are NOLOGIN, not superuser and not BYPASSRLS.
4. **USAGE on application schemas:** only `app_api` and `api_owner`, both on `app`.
5. **Functions:**
   - `app.is_member` and `app.can_write`: definer, owner `api_owner`, executable by `app_api` and `api_owner`;
   - `app.request_user_id` and `app.role_rank`: invoker;
   - `app_private.assert_organization_has_owner`: invoker trigger.
   - All have `search_path = pg_catalog, pg_temp`.
6. **Default privileges:** no default ACL grants anything in our schemas (0 entries).
7. **Future objects:** future tables receive no grants. Future **functions** still get PostgreSQL's _global_ EXECUTE-to-PUBLIC default (a per-schema default cannot remove it). They are protected by the absence of schema USAGE and by the explicit per-function revoke that pgTAP check 4.3e enforces. G3 functions must follow that pattern.
8. **RLS:** enabled **and** forced on all 27 tables (0 exceptions).
9. **Browser roles:** 0 table privileges, no schema USAGE.
10. **Worker role:** 0 table privileges, no schema USAGE.
11. **API role:** 26 SELECT, 21 INSERT, 19 UPDATE, 19 DELETE grants, backed by 86 `app_api` policies.
12. **Definer functions:** all have a fixed `search_path` and an allow-listed owner (pgTAP 4.5 and the G2 checks).

**Unverified (not yet existing):**

- LOGIN or passwords for `app_api` / `app_worker` (G4 environment setup);
- any `worker_api` / `api_private` function;
- `app_private` contains no tables yet.

## 3. Proposed job schema (`app_private.jobs`)

A job is the **execution vehicle** of an agent run, not a copy of it.

- The **Run** (`app.runs`, versioned body) remains the record of what happened.
- The **workspace** remains the source of truth for business state.
- The job records only **who may execute, when, and under which lease**.

There is **one job per run**, reused across pause/resume.

| Column                     | Type / constraint                                                                                                      | Purpose; necessity                                                                                                                                     |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `organization_id`          | text NOT NULL, FK `app.organizations` ON DELETE RESTRICT                                                               | Tenant; the source of truth for the lease's organization. **Required.**                                                                                |
| `id`                       | text NOT NULL, `^job_[A-Za-z0-9_-]{1,80}$`; PK `(organization_id, id)`                                                 | **Required.**                                                                                                                                          |
| `run_id`                   | text NOT NULL; FK `(org, run_id) → app.runs` DEFERRABLE INITIALLY DEFERRED; UNIQUE `(org, run_id)`                     | Execution reference; the run body holds instruction, steps, plan and deliverable. **Required.** Replaces any "payload" column: no duplicated run data  |
| `employee_id`              | text NOT NULL; FK `(org, employee_id) → app.employees` deferred; CHECK equals the run's employee (enforced at enqueue) | The acting AI employee. Needed for the one-active-job-per-employee index and the principal the API uses. **Required**                                  |
| `kind`                     | text NOT NULL, CHECK `= 'agent_run'`                                                                                   | Job type. Single value now; kept so future kinds need no migration of meaning. **Required (cheap)**                                                    |
| `requires`                 | text[] NOT NULL, CHECK ⊆ known capabilities                                                                            | Executor capabilities (`provider:byok`, `provider:managed`, `provider:local`, `tools:workspace`). **Required** (no `provider:local` for cloud workers) |
| `status`                   | text NOT NULL, CHECK in state set (§4)                                                                                 | **Required**                                                                                                                                           |
| `priority`                 | smallint NOT NULL DEFAULT 0, CHECK −10…10                                                                              | Claim ordering with aging (§5). **Required**                                                                                                           |
| `available_at`             | timestamptz NOT NULL DEFAULT `now()`                                                                                   | Earliest claim time (retry backoff, resume). **Required**                                                                                              |
| `attempts`                 | int NOT NULL DEFAULT 0                                                                                                 | Count of **lost leases** (expired without a clean transition), not normal pause/resume cycles. **Required**                                            |
| `max_attempts`             | int NOT NULL DEFAULT 3, CHECK 1…10                                                                                     | **Required**                                                                                                                                           |
| `lease_generation`         | bigint NOT NULL DEFAULT 0                                                                                              | +1 on every claim. **Required**                                                                                                                        |
| `lease_token_hash`         | bytea, CHECK length 32 when present                                                                                    | SHA-256 of the raw token. **Required**                                                                                                                 |
| `lease_executor_id`        | text, FK `app_private.executors`                                                                                       | Who holds the lease. **Required** (audit, rate limits)                                                                                                 |
| `lease_expires_at`         | timestamptz                                                                                                            | Database-clock expiry. **Required**                                                                                                                    |
| `heartbeat_at`             | timestamptz                                                                                                            | Last accepted heartbeat. **Required** (diagnostics, stale detection)                                                                                   |
| `cancel_requested_at`      | timestamptz                                                                                                            | Cancellation flag for claimed/running jobs (§4). **Required**                                                                                          |
| `created_at`, `updated_at` | timestamptz NOT NULL                                                                                                   | **Required**                                                                                                                                           |
| `started_at`               | timestamptz                                                                                                            | First transition to `running`. Useful for latency metrics, **optional**                                                                                |
| `finished_at`              | timestamptz                                                                                                            | Terminal time. **Required** (retention)                                                                                                                |
| `failure_class`            | text, CHECK in (`lease_lost`, `attempts_exhausted`, `worker_reported`, `cancelled`)                                    | **Required** on failure                                                                                                                                |
| `last_error_code`          | text, CHECK `^[a-z_]{1,64}$`                                                                                           | Machine code only. **Required**                                                                                                                        |
| `last_error_message`       | text, CHECK ≤ 300 chars                                                                                                | Already scrubbed by the worker, and re-scrubbed by pattern in the function (keys, tokens). **Optional**, kept short                                    |
| `result`                   | jsonb                                                                                                                  | Terminal result summary plus `idempotencyKey`. **Required** (idempotent completion)                                                                    |
| `idempotency_key`          | text NOT NULL; UNIQUE `(org, idempotency_key)`                                                                         | Enqueue dedupe (`= run_id`). **Required**                                                                                                              |
| `enqueued_by`              | uuid (verified user), FK `auth.users` ON DELETE SET NULL                                                               | Originating actor. **Required** (audit)                                                                                                                |

**Not included:** `payload`, which is redundant with the run; `cancelled_at`, which is covered by `finished_at` plus `status`; and a separate `claimed_at`, which is covered by `job_claims`.

**Constraints:** the lease columns are non-null exactly when `status ∈ {claimed, running}`. Terminal states have `finished_at`.

**Indexes:**

- partial `queue_order` on `(effective_order)` WHERE `status = 'queued'` (§5);
- partial `(lease_expires_at)` WHERE `status IN ('claimed','running')`, for expiry sweeps;
- UNIQUE `(organization_id, run_id)`;
- UNIQUE `(organization_id, idempotency_key)`;
- **UNIQUE partial `(organization_id, employee_id)` WHERE `status IN ('claimed','running')`**, so an employee has at most one executing job (the cloud counterpart of the Phase 2.2 Web Lock).

**Supporting tables (all `app_private`, RLS forced):**

- `executors(id, kind, capabilities text[], secret_hash bytea(32), status, max_claims_per_minute, created_at)`. CHECK: a `cloud_worker` never has `provider:local`. Provisioned by an operator script as the migration role; there is no self-registration.
- `job_claims(organization_id, job_id, generation, executor_id, event, at)`: an append-only lease audit (`claimed`, `released`, `expired`, `paused`, `completed`, `failed`, `cancelled`). **Never** stores a token or its hash.
- `organization_job_limits(organization_id PK, max_concurrent int DEFAULT 2, daily_claims int DEFAULT 200)`. A row is created with the organization (default values if absent).

## 4. Job state machine

States: `queued`, `claimed`, `running`, `paused`, `completed`, `failed`, `cancelled`.

- `claimed` means the lease was issued but the worker hasn't confirmed it started.
- `running` begins with the first heartbeat.

The distinction lets a crash _before any work_ be told apart from a crash _during_ work (diagnostics only; both recover the same way). Cancellation is the `cancel_requested_at` flag, not a state, so it combines with `claimed` and `running` without doubling the state set.

| Transition                            | Caller (function)                                               | Requires                                                     | Lease           | Checks                                                                                                                                                            | Generation             | Reversible         | Idempotent                                                                                                                             |
| ------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------ | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| _(new)_ → queued                      | `app_api` via `api_private.enqueue_run_job`                     | —                                                            | —               | caller `can_write(org,'manager')`; run exists in org, its employee = job employee, run not terminal                                                               | 0                      | —                  | yes, by `(org, idempotency_key)`: the same key returns the existing job                                                                |
| queued → claimed                      | `app_worker` via `worker_api.claim_job`                         | `queued`, `available_at ≤ clock_timestamp()`, no cancel flag | issues          | executor secret + active; capabilities ⊇ requires; no `provider:local` for cloud; org concurrency + daily cap; executor rate; employee has no other executing job | **+1**                 | via expiry/release | n/a (each call claims a different job or none)                                                                                         |
| claimed → running                     | `worker_api.heartbeat` (first)                                  | `claimed`                                                    | valid           | token hash, generation, not expired                                                                                                                               | no                     | no                 | yes                                                                                                                                    |
| running → running                     | `worker_api.heartbeat`                                          | `running`                                                    | valid           | same                                                                                                                                                              | no                     | —                  | yes; returns `cancel_requested`                                                                                                        |
| claimed/running → paused              | `worker_api.pause_for_approval`                                 | `claimed`/`running`, no cancel flag                          | valid           | lease + `final_run_version` = stored run version; run status `waiting_for_approval`                                                                               | no (lease **cleared**) | yes (resume)       | yes: repeating with the same token fails closed (lease gone) but the job stays `paused`; the worker treats `already_paused` as success |
| paused → queued                       | `app_api` via `api_private.resume_job`                          | `paused`                                                     | —               | caller `can_write(org,'manager')`. Called **in the same transaction** as the founder's approval decision (G4) or approval expiry                                  | no                     | —                  | yes                                                                                                                                    |
| claimed/running → completed / failed  | `worker_api.submit_result`                                      | `claimed`/`running`                                          | valid           | lease + `final_run_version` matches; outcome `cancelled` required if cancel flag set                                                                              | no (lease cleared)     | **no**             | yes, by `result.idempotencyKey`: same key → success no-op; different key → conflict                                                    |
| claimed/running → queued              | `worker_api.release_lease`                                      | `claimed`/`running`, no cancel flag                          | valid           | lease + flush check                                                                                                                                               | no (lease cleared)     | —                  | yes                                                                                                                                    |
| claimed/running → queued or failed    | lease expiry (inside `claim_job` / `api_private.sweep_expired`) | lease expired by clock                                       | —               | `attempts+1`; `failed` (`attempts_exhausted`) if `≥ max_attempts`; backoff `available_at = now + 30 s × 2^attempts`                                               | — (next claim +1)      | —                  | yes                                                                                                                                    |
| queued/paused → cancelled             | `app_api` via `api_private.request_cancel`                      | `queued`/`paused`                                            | —               | `can_write(org,'manager')`                                                                                                                                        | no                     | **no**             | yes                                                                                                                                    |
| claimed/running → (flag)              | `api_private.request_cancel`                                    | `claimed`/`running`                                          | —               | same                                                                                                                                                              | no                     | —                  | yes (flag set once)                                                                                                                    |
| claimed/running with flag → cancelled | `submit_result(outcome='cancelled')`, or expiry                 | flag set                                                     | valid / expired | —                                                                                                                                                                 | no                     | **no**             | yes                                                                                                                                    |

**Every other transition fails closed:** each function's `UPDATE … WHERE status = <required>` matches no row, and the function raises a fixed error.

## 5. Claiming algorithm (`worker_api.claim_job`)

A single statement-level sequence inside one transaction:

1. **Authenticate the executor.** `executors.id = p_executor_id AND secret_hash = sha256(decode(p_executor_secret,'hex')) AND status = 'active'`. Otherwise `P0401`. The executor's capabilities come from this row and never from the caller.
2. **Rate limit.** Count `job_claims` for this executor in the last minute; at or above `max_claims_per_minute` → raise `P0429`.
3. **Reclaim expired leases.** `UPDATE jobs SET status = …` per the expiry rule, `WHERE status IN ('claimed','running') AND lease_expires_at <= clock_timestamp()`, bounded to 50 rows per call. This is also callable on its own as a sweeper.
4. **Pick candidates.**
   ```sql
   SELECT … FROM app_private.jobs
    WHERE status = 'queued' AND available_at <= clock_timestamp()
      AND cancel_requested_at IS NULL AND requires <@ v_capabilities
      AND NOT (v_kind = 'cloud_worker' AND 'provider:local' = ANY (requires))
    ORDER BY (available_at - priority * interval '5 minutes'), id
    FOR UPDATE SKIP LOCKED LIMIT 10;
   ```
   **Ordering with aging:** each priority step moves a job at most 5 minutes ahead, so a low-priority job is never starved for more than 50 minutes by the maximum priority (10).
5. **For each candidate, in order:**
   - take `pg_advisory_xact_lock(hashtextextended('job-org:' || organization_id, 0))` (serializes claims **per organization** only, for microseconds);
   - re-check the org limits (`count(*)` of `claimed`/`running` jobs < `max_concurrent`; claims today < `daily_claims`) and the employee's single executing job;
   - claim the first candidate that passes;
   - unlock the skipped candidates by moving on (the row locks are released at commit).
6. **Issue the lease.**
   - `v_token := gen_random_bytes(32)`;
   - `UPDATE jobs SET status = 'claimed', lease_generation = lease_generation + 1, lease_token_hash = digest(v_token,'sha256'), lease_executor_id = …, lease_expires_at = clock_timestamp() + interval '60 seconds', heartbeat_at = clock_timestamp(), updated_at = …`;
   - insert into `job_claims` (no token).
7. **Return** `(job_id, lease_generation, encode(v_token,'hex'), lease_expires_at)`. The organization is **not** returned: the worker never needs it.

**Why `FOR UPDATE SKIP LOCKED`:**

- concurrent claimers never block on, or double-claim, the same row; a row locked by one transaction is skipped by the others;
- it preserves at-most-once claiming per generation;
- it is the standard PostgreSQL queue pattern.

**Its limitations, and how they are handled:**

- **Ordering is approximate** under contention (a skipped row may be claimed slightly out of order). Acceptable.
- **Organization limits cannot be enforced by row locks alone,** because two claimers could each see `max-1` active jobs. Hence the per-organization advisory **transaction** lock in step 5, plus the re-count. A hash collision only serializes two organizations' claims; it never breaks correctness.
- **The employee constraint is also enforced by the unique partial index.** A race loser gets `23505`, which the function catches; it moves to the next candidate.

**Simultaneous claims:** each worker either claims a different job or returns nothing. This is proven by the concurrency test (§14, C1).

## 6. Lease-token security

| Property   | Design                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Generation | `extensions.gen_random_bytes(32)` (pgcrypto; OpenSSL CSPRNG), **256 bits**, in the database                                                                                                                                                                                                                                                                                                                   |
| Transport  | hex (64 chars) in the function result only                                                                                                                                                                                                                                                                                                                                                                    |
| Storage    | `lease_token_hash = extensions.digest(token_bytes, 'sha256')`. The raw token is never stored                                                                                                                                                                                                                                                                                                                  |
| Validation | `app_private.validate_lease(job, token_hex, generation, allowed_states)`, invoked by **every** worker function. Input format check `^[0-9a-f]{64}$` (else `P0401`). Then `WHERE id = p_job AND lease_generation = p_generation AND lease_token_hash = digest(decode(p_token,'hex'),'sha256') AND status = ANY (p_allowed) AND lease_expires_at > clock_timestamp()` (plus the cancel-flag rules per function) |
| Comparison | Equality of SHA-256 digests inside PostgreSQL. A byte comparison of a **hash** can at most leak timing about the hash, which is preimage-resistant; this is the standard pattern for reset and session tokens. No custom crypto, no custom constant-time routine in SQL                                                                                                                                       |
| Errors     | A single fixed error, `P0401 lease_invalid`, with no detail, for every failure (unknown job, wrong token, stale generation, expired, wrong state), so no oracle distinguishes them                                                                                                                                                                                                                            |
| Rotation   | Every claim increments `lease_generation` and replaces the hash; the previous token fails immediately (generation **and** hash mismatch)                                                                                                                                                                                                                                                                      |
| Never      | Logged (bound parameters only; pgTAP check: no `RAISE` includes token parameters), in `job_claims`, in errors, in run records, journals, browser storage, exports or responses other than `claim_job`'s single result row                                                                                                                                                                                     |

## 7. Database function interface

All functions are `SECURITY DEFINER` with `SET search_path = pg_catalog, pg_temp`, fully schema-qualified, `REVOKE EXECUTE FROM PUBLIC`, and EXECUTE granted to exactly one role. Inside, each one sets the transaction-local settings `app_private.lease_job` and `app_private.lease_token` **from its own validated arguments** before touching tenant tables. The `lease_owner` policies call `app_private.validated_lease_org()`, which **re-validates** those settings against `jobs` (hash, generation, expiry). A worker that pre-sets them gains nothing without a valid token for that job (defence in depth on top of explicit `WHERE organization_id = v_org`).

**Worker interface** (`worker_api`, owner `lease_owner`, EXECUTE to `app_worker` only):

| Function                                | Purpose                                    | Inputs                                                                                               | Trusted context                                                | Authorization                                                                                                | Mutation                                                                                                                             | Returns                                                              | Failure                                                  | Idempotency                                          |
| --------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------- |
| `claim_job`                             | Take the next eligible job                 | executor id, executor secret                                                                         | capabilities, kind, limits from registry; org from the job row | executor secret, status, rate, org limits, employee lock                                                     | job → claimed, generation+1, hash; claim audit                                                                                       | job id, generation, raw token (once), expiry                         | `P0401` bad executor; `P0429` rate; empty result if none | n/a                                                  |
| `heartbeat`                             | Renew the lease; first call → running      | job, token, generation                                                                               | org, run from job                                              | `validate_lease` (claimed/running)                                                                           | expiry +60 s, `heartbeat_at`, maybe `running`                                                                                        | expiry, `cancel_requested`                                           | `P0401`                                                  | yes                                                  |
| `load_context`                          | Read what the run needs                    | job, token, generation                                                                               | org from job                                                   | `validate_lease` (running)                                                                                   | none                                                                                                                                 | that org's workspace aggregate + revision + this run (version, body) | `P0401`                                                  | yes (read)                                           |
| `record_run`                            | Persist a run version (write-behind flush) | job, token, generation, run jsonb, expected_version, content_hash                                    | org, run id, employee from job                                 | lease (running; also claimed with cancel flag); run id = job's run; employee = job's                         | upsert `app.runs` (CAS: stored version = expected; new = expected+1); `last_writer_generation`                                       | new version                                                          | `P0401`; `P0409` CAS conflict                            | same `(version, content_hash)` again → no-op success |
| `pause_for_approval`                    | Release the lease while a human decides    | job, token, generation, final_run_version                                                            | org, run                                                       | lease (running); no cancel flag; stored run version = final; run status `waiting_for_approval`               | job → paused, lease cleared; audit                                                                                                   | ok                                                                   | `P0401`, `P0409` unflushed                               | see §4                                               |
| `submit_result`                         | Finish the job                             | job, token, generation, outcome, idempotency_key, usage jsonb, error code/message, final_run_version | org, run                                                       | lease; cancel flag ⇒ outcome `cancelled`; run version = final; run status terminal & consistent with outcome | job → completed/failed/cancelled, lease cleared; `usage_records` (provider-reported) + `event_outbox` in the same transaction; audit | ok                                                                   | `P0401`, `P0409`                                         | same key → ok; different key → `P0409`               |
| `release_lease`                         | Graceful give-back (shutdown)              | job, token, generation, final_run_version                                                            | org                                                            | lease; flush check                                                                                           | → queued (or cancelled if flagged), lease cleared, no attempt penalty                                                                | ok                                                                   | `P0401`, `P0409`                                         | yes                                                  |
| `resolve_credential` _(decision G3-D2)_ | BYOK key for this job                      | job, token, generation, credential_ref                                                               | org, employee from job                                         | lease (running); ref belongs to org and to the employee's provider configuration                             | none                                                                                                                                 | key or null                                                          | `P0401`                                                  | yes                                                  |

**Not created in G3:**

- `read_job_context`: merged into `load_context`.
- `record_job_progress`: progress lives in run versions (`record_run`); a second channel would duplicate it.
- `submit_job_proposal`: proposals go to the API (W1), never to the database.
- `fail_job` / `complete_job` / `cancel_job`: unified as `submit_result(outcome)` with one idempotency path.

**API helpers** (`api_private`, owner `api_owner`, EXECUTE to `app_api` only; all authorize the caller with the G2 helpers, using the verified `request.jwt.claims`):

| Function                                  | Purpose                                                                                  | Authorization                                                            | Notes                                                                     |
| ----------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| `enqueue_run_job(run_id, priority)`       | Create the job for a run                                                                 | `can_write(org,'manager')`; run belongs to org; org from the **run row** | idempotent by run                                                         |
| `request_cancel(job_id)`                  | Cancel or flag                                                                           | `can_write(org,'manager')`                                               | idempotent                                                                |
| `resume_job(job_id)`                      | paused → queued                                                                          | `can_write(org,'manager')`                                               | called in the approval decision's transaction (G4)                        |
| `lease_principal(job, token, generation)` | For the W1 action endpoint: validate a lease and return `(organization_id, employee_id)` | `validate_lease`                                                         | lets the API derive the employee principal; `app_api` can never **claim** |
| `sweep_expired()`                         | Expiry recovery without a worker                                                         | caller is `app_api` (scheduled)                                          | bounded batch                                                             |

## 8. Role and privilege matrix (G3 additions)

| Role                           | Gains in G3                                                                                                                                                                                                                                                      | Still denied                                                                                                                         |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `app_worker`                   | USAGE `worker_api`; EXECUTE on the 7 (or 8) worker functions                                                                                                                                                                                                     | USAGE on `app`, `app_private`, `api_private`, `vault`; every table; every other function                                             |
| `lease_owner` (NOLOGIN, owner) | USAGE `app`, `app_private`, `extensions`; SELECT/UPDATE `app_private.jobs`; SELECT `executors`, `organization_job_limits`; INSERT/SELECT `job_claims`; SELECT on workspace tables + `app.runs`; INSERT/UPDATE `app.runs`; INSERT `usage_records`, `event_outbox` | memberships, credentials, provider configurations, Vault; DDL; CREATE (granted only around ownership change, then revoked, as in G2) |
| `credential_owner` (if G3-D2)  | SELECT `app_private.jobs`, `app_private.credential_secrets`, `app.provider_configurations`, `app.agent_configs`; Vault read (delegated)                                                                                                                          | everything else                                                                                                                      |
| `api_owner`                    | SELECT/INSERT/UPDATE `app_private.jobs`; SELECT `app.runs`                                                                                                                                                                                                       | DELETE on jobs; executors; Vault read                                                                                                |
| `app_api`                      | USAGE `api_private`; EXECUTE on its 5 job functions                                                                                                                                                                                                              | `worker_api.*`; any `app_private` table                                                                                              |

**RLS on the new tables** (forced):

- `lease_owner` on tenant tables: `organization_id = app_private.validated_lease_org()`.
- `lease_owner` on `jobs`: **cross-tenant by nature** for claiming. This needs a documented `USING (true)` exception (decision **G3-D1**).
- `api_owner` on `jobs`: `app.is_member(organization_id, 'viewer')` for SELECT; `app.can_write(organization_id, 'manager')` for writes.
- `executors`, `job_claims`, `organization_job_limits`: `lease_owner` only (`job_claims` by the lease org, except within `claim_job`, under the same G3-D1 exception).

## 9. Concurrency strategy (summary)

- **Rows:** `FOR UPDATE SKIP LOCKED` for candidates, plus a conditional `UPDATE … WHERE status = …`.
- **Organizations:** a transaction-scoped advisory lock per organization, plus a re-count.
- **Employees:** the unique partial index.
- **Clock:** `clock_timestamp()` (not `now()`, which is frozen per transaction) for every expiry decision.
- **Isolation:** READ COMMITTED (default) is sufficient, because every decision is made under a row or advisory lock and re-checked by conditional updates.

## 10. Idempotency model (at-least-once with idempotent effects)

- **Claiming:** at most one valid lease per job per generation. Execution as a whole is **at-least-once**: a crash after side effects but before the result leads to re-execution under a new generation.
- **Workspace mutations** (W1, enforced in G4): `command_log` key `(organization_id, actor_kind='employee', actor_id=employee_id, idempotency_key=requestId)`.
  - `requestId` is deterministic: `${runId}:${actionKey(action, input)}` (`runtime.ts:782`).
  - `canonical_hash` = SHA-256 of the canonical JSON of `{type, input}`.
  - Same key + same hash → the stored result is returned (no second mutation).
  - Same key + different hash → **`409 conflict`**.
  - G2 `command_log` policies cover user actors only. G4 adds the employee/lease policy through `lease_principal`.
- **Results:** `submit_result` is idempotent by `result.idempotencyKey`, stored on the job.
- **Run writes:** CAS on version, plus `content_hash` idempotency.
- **Crash after a successful mutation, before completion was recorded:**
  - the replacement worker loads context, and the runtime's recovery (`gatewayFor().recordedFor(runId prefix)`, Phase 2.3) sees the execution already recorded in the authoritative workspace;
  - re-proposing the same action returns the stored result;
  - a worker **never** infers success from having sent a request: only the API's committed response, or the recorded execution, counts.

## 11. Approval pause and resume

1. The runtime reaches `waiting_for_approval`. Approval and execution records were created by the API (W1) in the workspace (`app.approvals`, `app.executions`); the job holds nothing about the approval.
2. The worker flushes (§15), then calls `pause_for_approval(final_run_version)`. The lease is cleared, the token dies, and no lease is held while a person decides.
3. A human with the required role decides through the API (approve, reject or cancel), or `expireApprovals` runs. **In that same transaction** the API calls `api_private.resume_job`: `paused → queued` with `available_at = now`.
4. A worker claims it (generation+1), `load_context` sees the decision, and the runtime's existing resume path continues: an approved action is applied by the pipeline; a rejected or expired one ends the run accordingly.

**A worker cannot create or alter an approval:** it has no workspace write path and no `resume_job` grant. Approving later than the original lease is irrelevant, because the lease ended at pause.

## 12. API execution boundary (W1; G4 work, not implemented)

```text
worker runtime ──propose {requestId, action{type,input}} + lease──▶ API
API: lease_principal(job, token, gen) → (org, employee) from the job row
     strict schema + allowlist of employee business actions (RequestedAction)
     discard worker-supplied actor/org/permission/approval fields
     BEGIN; lock organizations.revision; load aggregate (RLS as the lease principal, G4 policy)
     createCommands({ resolveContext: employee principal }).executor.request(...)
        → layers 1–5, grants and scope, approval floor, tenant boundary
     command_log (employee, requestId, canonical hash); outbox; revision+1; COMMIT
◀── confirmed outcome (succeeded / awaiting_approval / denied / failed)
```

**Shared modules** (`server/sharedBoundary.test.ts` already guards this closure):

- `@/commands/createCommands` and its `execution`, `registry`, `reads` and `handlers`;
- `@/domain/rules/{authorization,tenancy,jobs}`;
- `@/domain/types`.

**Never** `@/commands` (the browser root).

## 13. The 16 worker security tests (all DESIGN COMPLETE; none implemented)

Common setup:

- two organizations A and B, fully populated (the G2 fixtures);
- two registered executors (cloud worker E1 and E2);
- jobs `jA1`, `jA2` in A and `jB1` in B;
- real roles via `SET LOCAL ROLE`, each attempt in a savepoint;
- the state after each attempt asserted from the jobs row as the migration role.

| #   | Case                               | Role                                                                                                                 | Initial state                                                              | Operation                                                                                                                                                                                                                                                                                                                            | Expected                                                                                  | Error             | State after                          | 2 orgs | Concurrent       | Status                                             |
| --- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ----------------- | ------------------------------------ | ------ | ---------------- | -------------------------------------------------- |
| 1   | Fabricated token                   | `app_worker`                                                                                                         | jA1 claimed by E1 (gen g)                                                  | every lease function with a random 64-hex token, gen g                                                                                                                                                                                                                                                                               | denied                                                                                    | `P0401`           | jA1 unchanged (hash, expiry, status) | no     | no               | DESIGN COMPLETE                                    |
| 2   | Wrong job id                       | `app_worker`                                                                                                         | jA1, jA2, jB1 claimed                                                      | jA1's token+gen on jA2 and on jB1                                                                                                                                                                                                                                                                                                    | denied                                                                                    | `P0401`           | unchanged                            | yes    | no               | DESIGN COMPLETE                                    |
| 3   | Expired lease                      | `app_worker`                                                                                                         | jA1 claimed with a test-only 1 s lease (fixture sets `lease_expires_at`)   | after expiry: heartbeat, load_context, record_run, submit_result                                                                                                                                                                                                                                                                     | denied; next claim reclaims (attempts+1, backoff)                                         | `P0401`           | status queued/failed per attempts    | no     | no               | DESIGN COMPLETE                                    |
| 4   | Replaced lease/token               | `app_worker`                                                                                                         | jA1 lease g expired; E2 claims (g+1)                                       | E1 calls with token g                                                                                                                                                                                                                                                                                                                | denied; E2's token works                                                                  | `P0401`           | E2 holds g+1                         | no     | yes (2 sessions) | DESIGN COMPLETE                                    |
| 5   | Altered organization setting       | `app_worker`                                                                                                         | jA1 claimed                                                                | `set_config('app.job_org', B)`, forged `request.jwt.claims`, and `app_private.lease_*` pointing at jB1 with jA1's token; then `load_context(jA1)`                                                                                                                                                                                    | only A's data; B unreachable                                                              | —                 | unchanged                            | yes    | no               | DESIGN COMPLETE                                    |
| 6   | Direct application-table access    | `app_worker`                                                                                                         | populated                                                                  | SELECT/INSERT/UPDATE/DELETE on all 27 `app` tables                                                                                                                                                                                                                                                                                   | denied                                                                                    | `42501` (schema)  | unchanged                            | no     | no               | DESIGN COMPLETE                                    |
| 7   | Direct jobs-table modification     | `app_worker`                                                                                                         | jA1 queued                                                                 | SELECT/UPDATE/INSERT/DELETE `app_private.jobs`, `executors`, `job_claims`                                                                                                                                                                                                                                                            | denied                                                                                    | `42501`           | unchanged                            | no     | no               | DESIGN COMPLETE                                    |
| 8   | Cross-organization credential      | `app_worker`, plus `app_api`/`authenticated`/`anon`/`service_role`                                                   | B has a Vault secret + ref; jA1 claimed                                    | `resolve_credential(jA1, …, B's ref)`; direct `vault.*`; others calling the resolver                                                                                                                                                                                                                                                 | `null`; `42501`                                                                           | `42501`           | unchanged                            | yes    | no               | DESIGN COMPLETE (executable in G3 only with G3-D2) |
| 9   | Cancelled job                      | `app_worker` + `app_api`                                                                                             | jA1 running                                                                | `request_cancel`; heartbeat → flag; `submit_result('completed')` refused; `'cancelled'` accepted; then any call                                                                                                                                                                                                                      | flag delivered; only cancelled accepted; then denied                                      | `P0409` / `P0401` | cancelled, lease cleared             | no     | no               | DESIGN COMPLETE                                    |
| 10  | Released lease                     | `app_worker`                                                                                                         | jA1 running                                                                | `release_lease` / `pause_for_approval` / `submit_result`, then any call with the same token                                                                                                                                                                                                                                          | denied                                                                                    | `P0401`           | queued / paused / terminal           | no     | no               | DESIGN COMPLETE                                    |
| 11  | Invalid lease generation           | `app_worker`                                                                                                         | jA1 gen g                                                                  | valid token with g−1 and g+1                                                                                                                                                                                                                                                                                                         | denied                                                                                    | `P0401`           | unchanged                            | no     | no               | DESIGN COMPLETE                                    |
| 12  | Stale heartbeat                    | `app_worker`                                                                                                         | E1 gen g expired, E2 claimed g+1                                           | E1 heartbeat with g                                                                                                                                                                                                                                                                                                                  | denied; E2's expiry unchanged                                                             | `P0401`           | E2's `lease_expires_at` unchanged    | no     | yes              | DESIGN COMPLETE                                    |
| 13  | Unauthorized function execution    | `anon`, `authenticated`, `app_api`, `service_role` → `worker_api.*`; `app_worker` → `api_private.*`, `app.is_member` | —                                                                          | call each                                                                                                                                                                                                                                                                                                                            | denied                                                                                    | `42501`           | unchanged                            | no     | no               | DESIGN COMPLETE                                    |
| 14  | Organization derived from the job  | `app_worker`                                                                                                         | jA1 claimed; B has entities with the **same ids** as A's (seeds share ids) | `record_run` with a body whose fields name B, and `load_context`                                                                                                                                                                                                                                                                     | writes land in A only (`organization_id = A`); no B row changes; `load_context` returns A | —                 | A's run updated; B unchanged         | yes    | no               | DESIGN COMPLETE                                    |
| 15  | Arbitrary SQL / unauthorized query | `app_worker`                                                                                                         | —                                                                          | `pg_catalog` reads are fine, but `app.*`/`app_private.*`/`vault.*` are denied; `CREATE TEMP` function shadowing `digest`, then call worker functions                                                                                                                                                                                 | denied; definer functions unaffected by shadowing                                         | `42501`           | unchanged                            | no     | no               | DESIGN COMPLETE                                    |
| 16  | Bypass the API gateway             | `app_worker`                                                                                                         | populated                                                                  | **DB half (G3):** catalog check that no `worker_api` function writes any workspace table (only `app.runs`, `usage_records`, `event_outbox`, `jobs`, `job_claims`), plus behavioural attempts to write tasks or approvals via every worker function's arguments. **API half (G4):** worker-supplied actor/org/approval fields ignored | DB: no path exists. API: G4                                                               | —                 | workspace unchanged                  | yes    | no               | DESIGN COMPLETE (DB half in G3; API half in G4)    |

**Additional tests (all DESIGN COMPLETE):**

| ID  | Test                           | Method                                                                                                                                                               |
| --- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | Concurrent claims              | 8 connections × claim loop over 200 queued jobs: every job claimed exactly once; no double generation                                                                |
| C2  | Claim starvation               | priority −10 job enqueued first, then a stream of priority 10 jobs: the low job is claimed within the aging bound (50 min simulated by `available_at` offsets)       |
| C3  | Organization concurrency limit | org limit 2, 6 queued jobs, 4 concurrent claimers: never more than 2 claimed/running for that org at any instant (sampled under lock)                                |
| C4  | Employee single execution      | two jobs for the same employee: only one claimed/running at a time (unique index)                                                                                    |
| R1  | Approval pause/resume          | running → `pause_for_approval` (lease dies) → `resume_job` by a manager (viewer refused) → claim gen+1 → context shows the decision                                  |
| R2  | Worker crash after claim       | claim, never heartbeat, expire: reclaimed, attempts+1, backoff respected                                                                                             |
| R3  | Worker crash during execution  | heartbeats then stop: same, plus E1's later writes refused                                                                                                           |
| R4  | Duplicate completion           | `submit_result` twice with the same key → ok; different key → `P0409`                                                                                                |
| R5  | Duplicate action proposal      | **G4** (API): same `requestId`+hash → stored result; different hash → 409                                                                                            |
| R6  | Lease replacement race         | E1's heartbeat and E2's claim interleaved at expiry: exactly one holder; the loser gets `P0401`                                                                      |
| R7  | Cancellation race              | `request_cancel` concurrent with `submit_result('completed')`: either completed (cancel too late, flag ignored on terminal) or cancelled; never completed-after-flag |
| R8  | Attempts exhausted             | `max_attempts = 2`, two expiries → `failed`, `failure_class = attempts_exhausted`                                                                                    |
| R9  | Network loss after write       | `record_run` repeated with the same version and hash → idempotent; claim response lost → lease expires, reclaimed                                                    |
| S1  | Secret hygiene                 | grep the Postgres container log, `job_claims` and errors for every issued token after the suite: 0 occurrences                                                       |

## 14. Write-behind contract integration (the write-behind itself is G5)

G3 provides the database half of the worker design §6 contract:

- **Association and order:** every run write carries `(job, generation)` → `record_run`. CAS on version gives deterministic ordering, and stale generations are refused (`last_writer_generation`).
- **Idempotency:** `(version, content_hash)`.
- **No release while unflushed:** `pause_for_approval`, `submit_result` and `release_lease` require `final_run_version` = the stored version.
- **Failed flush ≠ success:** `submit_result` refuses if the run's stored version or status is inconsistent with the outcome.
- **Recovery:** `salvage_run_writes(executor_id, executor_secret, job, generation, entries)` is **deferred to G5**, with the journal. G3 recovery is lease expiry plus continuation from authoritative state, which loses at most the unflushed tail since the last model call (write-ahead barrier).
- **Pause/resume** preserves durable state: the run version is flushed before pause; resume starts from that version.

## 15. Migration and rollback

- **File:** `supabase/migrations/<timestamp>_g3_jobs_and_leases.sql`, with the timestamp after G2. A separate `<timestamp>_g3_worker_functions.sql` keeps tables and functions reviewable apart.
- **Contents and order:**
  1. tables and indexes (`jobs`, `executors`, `job_claims`, `organization_job_limits`);
  2. RLS enable+force and policies;
  3. `validate_lease` and `validated_lease_org`;
  4. worker functions;
  5. API functions;
  6. ownership changes (CREATE granted around them, then revoked);
  7. grants and revokes;
  8. `ALTER DEFAULT PRIVILEGES` unchanged (no new defaults).
- **Depends on:** G1 roles and schemas, G1 tables (`runs`, `employees`, `organizations`), and the G2 helpers (`is_member`, `can_write`, `request_user_id`).
- **Does not weaken G2:** no existing policy or grant is changed. pgTAP re-runs G1/G2 unchanged, and the G2 matrix is extended to the new tables.
- **Applied twice:** the Supabase migration history prevents re-application. Statements are not written to be re-runnable, so a manual re-run fails loudly rather than silently.
- **Partial failure:** **to verify at implementation** whether the CLI applies each file in one transaction. G2's apply failure (2026-12-05) left a database the CLI reported as failed, without confirming whether earlier statements rolled back. The test: a disposable migration with a deliberate failure on a scratch stack; if not transactional, wrap the file in an explicit `BEGIN … COMMIT`.
- **Workers active / existing queued work:** not applicable in G3 (no workers exist). For later migrations: drain (`status ∈ {claimed, running}` = 0), then migrate. Queued and paused jobs survive schema-compatible migrations.
- **Rollback:** forward-only, like all Supabase migrations. A compensating `g3_rollback` migration refuses (`RAISE`) unless the job tables are **empty** (no data loss by accident). With jobs present, the procedure is: cancel queued and paused jobs through the API, wait for executing leases to end, archive `job_claims`, then roll back. Tested on a scratch stack: apply → rollback (empty) → re-apply; and rollback refused with one job present.

## 16. Performance plan (local, lightweight; targets, not proofs)

**Constraints:**

- Ryzen 5 8645HS, 16 GB RAM, Docker on WSL2;
- tests ≤ 1 minute and ≤ 10 connections;
- measured with `clock_timestamp()` deltas server-side, plus Node `performance.now()` client-side;
- `EXPLAIN (ANALYZE, BUFFERS)` captured.

| Measure               | Setup                                                  | Initial target (local)                                                   | Status                  |
| --------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------ | ----------------------- |
| Claim latency         | 10,000 queued jobs over 50 orgs; 8 concurrent claimers | p95 < 50 ms                                                              | target                  |
| Heartbeat latency     | 100 running leases                                     | p95 < 10 ms                                                              | target                  |
| Expiry recovery       | 1,000 expired leases                                   | swept within 5 claims / < 1 s total                                      | target                  |
| Query plans           | claim candidate query; validate_lease                  | index scans on the partial queue index and the PK; no seq scan on `jobs` | **required** (asserted) |
| Org limit enforcement | C3 under 8 claimers                                    | 0 violations                                                             | **required**            |
| Throughput sanity     | 8 claimers × 30 s                                      | > 500 claims/s                                                           | target                  |

Local numbers are not production evidence. Hosted performance is measured separately before any production claim.

## 17. Risks and residual risks

| Risk                                                 | Mitigation                                                                                                                                            | Residual                                                                                                             |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Stolen `app_worker` password **and** executor secret | per-executor secrets (rotatable, disable-able), claim rate limits, org concurrency and daily caps, claim audit, function-only access                  | attacker can claim **queued** jobs of any org and act within worker functions (worker design §7); **not eliminated** |
| `USING (true)` on `jobs` for `lease_owner` (G3-D1)   | `lease_owner` is NOLOGIN; reachable only through definer functions; pgTAP allow-list names this single policy; no login role has any `jobs` privilege | a bug in a definer function could read cross-tenant job metadata (not workspace data)                                |
| Advisory-lock hash collision                         | serialization only                                                                                                                                    | none (correctness unaffected)                                                                                        |
| Clock skew between DB nodes                          | single primary; `clock_timestamp()` on the primary                                                                                                    | hosted HA failover behaviour unverified                                                                              |
| Error-message leakage                                | fixed error codes, no details; scrubbed and length-limited error messages                                                                             | worker-supplied message text (scrubbed) is stored                                                                    |
| API compromise                                       | unchanged trust boundary (worker design §8); `app_api` still cannot claim                                                                             | as before                                                                                                            |

## 18. G3 acceptance criteria (proposed)

G3 passes only with attached evidence (exact counts) on a fresh stack:

1. Durable jobs independent of browser state (rows in `app_private.jobs`; browser has no path, verified by HTTP check).
2. Safe concurrent claiming: C1.
3. DB-generated 256-bit tokens: catalog and behaviour check (64-hex, distinct across 10,000 claims).
4. Hash-only token persistence: column check + S1.
5. Database-clock expiry: cases 3 and 12.
6. Lease-generation validation: case 11.
7. Function-only worker access: case 13 + catalog.
8. No direct worker table access: cases 6 and 7.
9. Organization derived from the job: cases 5 and 14.
10. Safe cancellation: case 9 + R7.
11. Safe pause/resume: R1.
12. Idempotent completion: R4.
13. Crash recovery: R2, R3, R8, R9.
14. All 16 cases **implemented and passing against real roles**, except the proposed split:
    - **case 16 API half → G4**;
    - **case 8 → G5** unless G3-D2 moves `resolve_credential` into G3.
15. C2–C4, R6 passing.
16. G2 suites unchanged and passing (27 pgTAP / 36 vitest at minimum, plus the matrix extended to the new tables).
17. W1 boundary intact: no worker function writes workspace tables (case 16 DB half).
18. Migration apply / rollback-refused / rollback-empty / re-apply tests passing.
19. No secrets: S1, the staged-diff scan, and no token in any `RAISE`.
20. Documentation: a G3 report with evidence, and the privilege matrix updated.

## 19. Carried-forward items (unchanged; not modified in this stage)

| Item                                                                         | Blocks                                                                                                |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| G4: admin-only screens filtered in API responses                             | G4 acceptance                                                                                         |
| G4: membership changes through actor-checking `api_private` functions        | G4 acceptance                                                                                         |
| G4: per-environment API logins (`app_api` LOGIN/password outside migrations) | G4 acceptance                                                                                         |
| G6: organization slugs assigned server-side on migration                     | G6 acceptance                                                                                         |
| Phase 1.7 browser script outdated (2 failing checks)                         | **final regression approval** (not G3/G4: they test pre-cloud local flows; behaviour unchanged by G3) |
| Phase 2.0 browser script outdated (1 failing check)                          | **final regression approval**                                                                         |

## 20. Open founder decisions

- **G3-D1. `jobs` queue visibility for the claim function.** Claiming must scan queued jobs across organizations. Recommended: one documented, catalog-allow-listed `USING (true)` SELECT/UPDATE policy on `app_private.jobs` **for `lease_owner` only** (NOLOGIN, definer-only), as an explicit exception to the "no `USING (true)`" rule. The alternative (an owner with BYPASSRLS) is worse; giving up RLS on `jobs` would break catalog check 4.1.
- **G3-D2. Credential resolution in G3 or G5.** Recommended: **G3** includes `credential_secrets` (ref → Vault id) and `resolve_credential`, so case 8 runs against real roles now. Storing a BYOK key **through the API** remains G5.
- **G3-D3. Default limits.** Recommended initial values:
  - `max_concurrent = 2` per organization;
  - `daily_claims = 200` per organization;
  - executor rate `30 claims/min`;
  - `max_attempts = 3`, backoff `30 s × 2^n`;
  - aging `5 min` per priority step.
- **G3-D4. Acceptance split.** Approve case 16's API half moving to G4 (and case 8 to G5 if G3-D2 is declined).

## 21. Implementation order (after approval)

1. Migration A: tables, indexes, RLS, policies (incl. the G3-D1 exception), grants; pgTAP catalog extension → G1/G2 suites still green.
2. Migration B: `validate_lease`, `validated_lease_org`, worker functions, API functions, ownership, grants; pgTAP function checks (owners, `search_path`, single grantee, no PUBLIC).
3. Fixtures: executors, jobs and limits on top of the G2 fixtures.
4. Tests: the 16 cases, then C1–C4, R1–R9 and S1.
5. Migration rollback tests on a scratch stack.
6. Performance measurements.
7. G3 report and privilege matrix update; stop at the gate.
