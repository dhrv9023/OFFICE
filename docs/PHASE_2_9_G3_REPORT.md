# Phase 2.9 gate G3: durable jobs and secure worker leases (evidence report)

**Date:** 2026-12-05. **Authorized by:** the founder's G3 implementation authorization (decisions D1–D4), plus the aging decision taken during implementation (§1.2).

**Not built (by instruction):**

- credential lookup, Vault integration and case 8 (**G5**);
- API authentication, API logins, membership management, admin-screen filtering, and the API half of case 16 (**G4**);
- cloud persistence, usage metering, slug migration.

**G3 is not proof of production tenant isolation or production scalability.** G4 and G5 remain separate approval gates.

## 1. Executive summary

- **Jobs model:** a durable, database-enforced job queue in `app_private`, one job per agent run, with a 7-state machine enforced by a trigger and table constraints.
- **Worker access:** function-only, through 8 `worker_api` functions owned by the NOLOGIN `lease_owner`.
- **Leases:**
  - database-generated 256-bit tokens, stored only as SHA-256 hashes;
  - a 60 s lease renewed by heartbeat, checked against the database clock;
  - a generation counter, so a replaced lease dies at once;
  - one fixed `P0401` error for every lease failure.
- **API side:** 3 `api_private` functions for the trusted state transitions (enqueue, cancel, resume after approval).
- **Organization:** always derived from the job row.

**Evidence, on a fresh stack:**

| Suite                         | Result                                               |
| ----------------------------- | ---------------------------------------------------- |
| pgTAP                         | **47/47** (G1 21 + G2 6 + G3 20)                     |
| DB tests                      | **68/68** (G1 13 + G2 23 + G3 27 + G3 concurrency 5) |
| G2 isolation matrix           | **3,240 checks, 0 mismatches**                       |
| Migration and rollback checks | **8/8**                                              |
| Migration transaction probe   | **5/5**                                              |
| Performance                   | **3/3**                                              |

### 1.1 Founder decisions recorded

| ID  | Decision                                                      | Implementation                                                                                                                                                                                                                                                                     |
| --- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Internal cross-organization claim visibility, strictly scoped | `lease_owner` (NOLOGIN, not BYPASSRLS, assumable only by the migration role) sees across organizations **only** queued jobs, expired leases (sweeper) and the active jobs of the one organization being claimed. Otherwise it sees only the job whose token hash it presented (§7) |
| D2  | Credential lookup **declined** for G3                         | No resolver, no Vault access, no credential tables. Case 8: **DEFERRED TO G5 — CREDENTIAL RESOLUTION NOT IN G3 SCOPE**                                                                                                                                                             |
| D3  | Initial limits                                                | 2 executing per org; 200 successful claims per org per UTC day; 30 successful claims per executor per rolling 60 s; 3 attempts; aging 5 min per priority step (§5)                                                                                                                 |
| D4  | Test split                                                    | case 16: worker half G3, API half G4; case 8: G5                                                                                                                                                                                                                                   |

### 1.2 Issues found and resolved during implementation

1. **Aging bound** (reported before implementing, founder decided): with priorities −10…10 the overtaking bound is 100 minutes, not 50. **Decision: priority range 0…10**, bound 50 minutes. Aging bounds _overtaking_, not absolute wait (§5).
2. **"Duplicate action proposal" test:** under W1 there is deliberately **no database channel** for proposals (they go to the API). It belongs to the API half of case 16 (**G4**). It was not faked in G3.
3. **Sweeper RLS bug** (found by the crash-recovery test): PostgreSQL also checks an updated row against the role's SELECT policy, so a job swept to `failed` failed internally. Fixed by scoping the sweeper's write to the swept job's organization (the same narrow D1 predicate), not by widening visibility.
4. **Claim throughput defect** (found by C3): locking a batch of 10 candidates let one claimer starve concurrent claimers of the same organization (1 of 2 slots used). Fixed: one candidate at a time.
5. **Deadlock** (found by C1, C3, C4, R6 after fix 4): a claimer holding a skipped organization's lock could block on another's. Fixed with a lock-ordering rule: block on an organization lock only while holding none; afterwards use `SKIP LOCKED`.
6. **Missing vs locked limits row** (found by the limits test after fix 5): the two are now distinguished.
7. **Audit purge:** the append-only audit tables allow `DELETE` **only** to the migration/admin role (organization purge and test cleanup). Everyone else, including the definer functions, is refused.

Fixes 3–6 were each re-verified by the full suite (3 consecutive clean runs of the G3 behavioural tests after fix 6).

## 2. Git state

- Start: `master` @ `55101b6` (G2), parent `95dcd67` (G1), 5 commits ahead of origin, clean tree.
- G3 is one commit on top of `55101b6`; its hash is in the founder report (a file cannot contain the hash of its own commit). No push.

## 3. Schema and migrations

| File                                                                                                 | Content                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `supabase/migrations/20261205140000_g3_jobs_tables.sql`                                              | `executors`, `organization_job_limits`, `jobs`, `job_events` (append-only audit), `claim_attempt_failures` (append-only), constraints, indexes, the transition trigger, RLS enabled and forced, revokes                                                             |
| `supabase/migrations/20261205140100_g3_lease_functions.sql`                                          | lease helpers, D1-scoped policies, `lease_owner` read policies on workspace tables (scoped to the validated lease organization), `api_owner` policies, 8 worker functions, 3 API functions, ownership (CREATE granted only around the change, then revoked), grants |
| `supabase/rollback/g3_rollback.sql`                                                                  | manual, operator-only rollback; refuses while any job data exists                                                                                                                                                                                                   |
| `supabase/tests/g3_jobs.test.sql`                                                                    | 20 pgTAP catalog checks                                                                                                                                                                                                                                             |
| `supabase/tests/g2_policies.test.sql`                                                                | **G2 test changed** (one assertion): the policy-role allow-list now includes `lease_owner` (G3's function owner). Intent unchanged: no policy ever targets PUBLIC, browser roles, `service_role` or the worker. G3's own checks constrain `lease_owner` separately  |
| `tests/db/jobHelpers.ts`, `g3.jobs.test.ts`, `g3.concurrency.test.ts`, `perf/g3.performance.perf.ts` | behavioural, concurrency and performance tests                                                                                                                                                                                                                      |
| `scripts/supabase/migration-transaction-probe.mjs`, `g3-migration-checks.mjs`                        | migration behaviour evidence                                                                                                                                                                                                                                        |
| `vitest.db.perf.config.ts`; `package.json` scripts `test:db:perf`, `test:db:migrations`              | wiring                                                                                                                                                                                                                                                              |

**G0–G2 migrations are unchanged.** No G2 policy or grant was altered; G3 only adds.

**Job columns:**

- identity: organization, id (globally unique), run (one job per run), employee, kind `agent_run`, requires;
- scheduling: status, priority 0–10, `available_at`, `queue_key` (trigger-maintained), attempts (lost leases), `max_attempts`;
- lease: generation, token **hash**, executor, expiry, heartbeat;
- duplicate detection: closed-lease hash, generation and reason;
- cancellation flag;
- `enqueued_by` (audit UUID, no FK so the audit outlives the user);
- idempotency key;
- result: key, SHA-256 hash and a scrubbed summary;
- failure class and last error code/message (scrubbed, ≤ 300 characters);
- timestamps.

**Constraints:**

- lease present ⇔ claimed or running;
- finished ⇔ terminal;
- cancellation flag only while executing (or cancelled);
- failure class ⇔ failed;
- closed-lease triple consistent;
- result key ⇔ result hash.

**Indexes:**

- partial `jobs_queue (queue_key, id) WHERE queued`;
- partial `jobs_expiring`;
- unique partial `jobs_one_executing_per_employee`;
- unique `(id)`, `(organization_id, run_id)`, `(organization_id, idempotency_key)`;
- event indexes for quota counts.

## 4. State machine (enforced by `app_private.enforce_job_transition`)

Valid transitions:

| From    | To                                            |
| ------- | --------------------------------------------- |
| queued  | claimed, cancelled                            |
| claimed | running, queued, completed, failed, cancelled |
| running | paused, queued, completed, failed, cancelled  |
| paused  | queued, cancelled                             |

Same-state updates are allowed only for non-terminal states. **Terminal rows never change.** Identity columns are immutable. The generation increases by exactly 1 on queued→claimed and never otherwise. Attempts never decrease. Invalid transitions raise `P0409`; this is proven by direct SQL as the migration role (test "invalid transitions fail closed").

| Transition                                   | Caller                                                                                                                                                          | Lease                                                            | Idempotent                                              |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------- |
| enqueue → queued                             | `app_api` via `enqueue_run_job` (manager of the org)                                                                                                            | —                                                                | same request → same job; different parameters → `P0409` |
| queued → claimed                             | `app_worker` via `claim_job`                                                                                                                                    | issues                                                           | —                                                       |
| claimed → running                            | first `heartbeat`                                                                                                                                               | valid                                                            | yes                                                     |
| running → paused                             | `pause_for_approval`                                                                                                                                            | valid; run flushed and `waiting_for_approval`; no cancel flag    | duplicate → `paused`                                    |
| paused → queued                              | `app_api` via `resume_job` (manager; refused while the run's approval is pending **as listed in the run body**; see closure audit: that list is worker-written) | —                                                                | yes                                                     |
| claimed/running → completed/failed/cancelled | `submit_result`                                                                                                                                                 | valid; run flushed; run status consistent; flag ⇒ only cancelled | same key + payload → same answer; different → `P0409`   |
| claimed/running → queued                     | `release_lease` (no penalty), or expiry (attempt+1, backoff)                                                                                                    | valid / expired                                                  | duplicate release → `queued`                            |
| any non-terminal → cancelled                 | `request_cancel` (queued/paused: immediately; executing: flag; executing with an expired lease: immediately)                                                    | —                                                                | yes; a completion that won the race stays completed     |

## 5. Claim algorithm (`worker_api.claim_job`)

1. **Executor authentication.** Executor id and secret are checked against the stored SHA-256 hash and `status = active`. On failure, a row goes to `claim_attempt_failures` and the result is `rejected`. Failures are **counted separately** from successful claims.
2. **Executor rate.** Successful claims (`job_events.claimed`) in the last 60 s, database clock. At the limit: `rate_limited` (also recorded as a failure). Heartbeats and failed lease validations never count.
3. **Sweep** expired leases (≤ 50 rows): back to `queued` with backoff **30 s × 2^(lost leases − 1)**; `failed` (`attempts_exhausted`) at `max_attempts`; `cancelled` if a cancel was requested. Each row is written under that job's organization scope.
4. **Pick one candidate:** `queued`, `available_at ≤ clock_timestamp()`, no cancel flag, capabilities ⊇ requires, never `provider:local` for a cloud worker. Order: `queue_key = available_at − 5 min × priority`, then id. `FOR UPDATE SKIP LOCKED LIMIT 1`.
5. **Lock the organization's limits row** (creating it with defaults if absent). Lock-ordering rule: block only while holding no other organization lock, else `SKIP LOCKED`.
6. **Re-count under that lock:**
   - claims today (UTC);
   - executing jobs (after sweeping that organization);
   - the employee's executing job.
     A failing candidate is skipped (its organization or the job) and the next one examined, up to 20 rounds.
7. **Issue the lease:** `gen_random_bytes(32)`; store `digest(token, 'sha256')`; generation + 1; expiry `clock_timestamp() + 60 s`; a `claimed` event. Return `(claimed, job, generation, token hex, expires_at)`, the token exactly **once**. The organization is not returned.

**Quota semantics (documented):**

- every successful claim counts, including reclaims after expiry and claims after a resume;
- heartbeats, failed claims and failed lease validations do not count;
- limits live in `organization_job_limits` and `executors`, and only the migration/admin role can change them (no API yet; G4+ may add an admin function).

**Priority aging, proven bound.** For a job J at `(t_J, p_J)`, a job K can be claimed first only if `t_K − 5·p_K < t_J − 5·p_J`, i.e. `t_K < t_J + 5·(p_K − p_J)` minutes. With priority **0…10**, that is ≤ `t_J + 50` minutes.

- **Tested deterministically:** J at priority 0, and 100 jobs K_i at priority 10 arriving at `T + i` minutes. Every K_i with i < 50 was claimed before J and every K_i with i > 50 after (i = 50 ties).
- **Limitations:** this bounds _overtaking_. The absolute wait depends on worker capacity and organization limits. A retried job's `available_at` moves forward (backoff), so retries restart their aging.

## 6. Lease tokens

- Generated by `extensions.gen_random_bytes(32)` (pgcrypto, OpenSSL CSPRNG), **256 bits**, inside `claim_job`.
- Transported as 64 hex characters.
- Stored only as `extensions.digest(token_bytes, 'sha256')`.
- **Validation** (`app_private.validate_lease`, every protected call): format `^[0-9a-f]{64}$`; job id; hash; **generation**; allowed state; cancellation rule per function; `lease_expires_at > clock_timestamp()`; and the row is locked `FOR UPDATE`.
- **One fixed error,** `P0401 lease_invalid` (no detail), for an unknown job, wrong token, wrong generation, expiry or wrong state.
- Any other internal exception becomes `P0500 job_operation_failed`, so raw database errors never reach the worker.
- Rotation: a claim replaces the hash and increments the generation, so the old token fails immediately (cases 4, 12).
- **Never stored or logged:** tables hold hashes only (pgTAP: no non-bytea token column; audit tables have no token/hash column). The hygiene test finds no issued token in jobs, events or failures. The Postgres container log shows the statement text of failed lease calls, never the bound token.

## 7. D1 exception: implementation and evidence

| Requirement                                                                               | Evidence                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dedicated NOLOGIN role, not assumable by browser, API, worker or PostgREST roles          | pgTAP: `pg_has_role(..., 'MEMBER'/'SET')` false for `anon`, `authenticated`, `authenticator`, `service_role`, `app_api`, `app_worker`; only `postgres` is a member; NOLOGIN, not superuser, not BYPASSRLS |
| Only on the jobs table                                                                    | pgTAP: the queued-jobs predicate exists only on `app_private.jobs`; every `lease_owner` policy on workspace tables is scoped by `validated_lease_org()`, and is read-only except updating the leased run  |
| Not a general tenant-data policy                                                          | **D1 regression test:** as `lease_owner` with no lease context, 0 workspace rows in A and B, and no non-queued job visible. With A's valid lease hash: A's tasks only, 0 of B's                           |
| Every other worker function validates job, token, generation, state and expiry            | `validate_lease` used by all 7 non-claim functions; cases 1–4, 9–12                                                                                                                                       |
| No organization input as authorization                                                    | no worker function takes an organization; cases 5 and 14                                                                                                                                                  |
| Explicit ownership, `SECURITY DEFINER`, fixed `search_path`, explicit per-function revoke | pgTAP worker/API function checks; G1 check 4.3e (no function executable by PUBLIC/browser roles); case 15 (search-path shadowing has no effect)                                                           |

## 8. Role and privilege matrix (G3 additions)

| Role                                                                                                              | Gains                                                                                                                                                                                                                 | Still denied (tested)                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app_worker`                                                                                                      | USAGE `worker_api`; EXECUTE on the 8 worker functions                                                                                                                                                                 | all tables (case 6: 108 attempts on 27 tables; case 7: job tables); `api_private`, `app.is_member`, internal helpers (case 13); Vault, `auth.users` (case 15) |
| `lease_owner` (NOLOGIN; Restricted, lease-mediated workspace access through approved SECURITY DEFINER functions.) | USAGE `app`, `app_private`, `extensions`; SELECT on 16 workspace tables (policy: lease organization only); UPDATE (version, status, body, updated_at) on `app.runs` (leased run only); job tables per the D1 policies | **no INSERT/DELETE on any workspace table, no UPDATE except the leased run** (pgTAP, privilege level)                                                         |
| `api_owner`                                                                                                       | USAGE `app_private`; SELECT/INSERT/UPDATE `jobs`, INSERT `job_events` (policies: verified member, manager to write); SELECT `app.runs`, `app.approvals` (member)                                                      | DELETE on jobs; executors; Vault                                                                                                                              |
| `app_api`                                                                                                         | USAGE `api_private`; EXECUTE on the 3 API functions                                                                                                                                                                   | `worker_api.*` (case 13); every `app_private` table (case 7)                                                                                                  |
| `anon`, `authenticated`, `service_role`                                                                           | nothing                                                                                                                                                                                                               | everything above (cases 7, 13; pgTAP)                                                                                                                         |

## 9. Worker function interface

All are `SECURITY DEFINER`, owner `lease_owner`, `search_path = pg_catalog, pg_temp`, EXECUTE `app_worker` only, and never take an organization input.

| Function                                                                                          | Validates                                               | Mutation                                 | Idempotency / failure                                      |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------- |
| `claim_job(executor_id, executor_secret)`                                                         | executor; limits                                        | claim + audit                            | returns `claimed` / `no_job` / `rate_limited` / `rejected` |
| `heartbeat(job, token, gen)`                                                                      | lease (claimed/running; flag allowed)                   | +60 s; first → running                   | repeatable; returns `cancel_requested`                     |
| `lease_status(job, token, gen)`                                                                   | same                                                    | none                                     | cancel-aware status check without renewal                  |
| `load_context(job, token, gen)`                                                                   | lease (running, no flag)                                | none                                     | the lease org's workspace aggregate, revision and run      |
| `record_run(job, token, gen, run, expected_version)`                                              | lease (running; flag allowed); run id, employee, status | run version CAS on the job's run only    | same version + body → no-op; else `P0409`                  |
| `pause_for_approval(job, token, gen, final_version)`                                              | lease (running, no flag); flushed; run waiting          | → paused, lease cleared                  | duplicate → `paused`                                       |
| `submit_result(job, token, gen, outcome, key, final_version, summary, error_code, error_message)` | lease; flag ⇒ cancelled; flushed; run status consistent | terminal, lease cleared, scrubbed result | key + payload hash                                         |
| `release_lease(job, token, gen, final_version)`                                                   | lease; flushed                                          | → queued (or cancelled if flagged)       | duplicate → same status                                    |

API: `enqueue_run_job`, `request_cancel`, `resume_job` (owner `api_owner`, EXECUTE `app_api`, authorized with `app.can_write(org, 'manager')` against the verified subject).

## 10. Heartbeat and expiry

- Lease 60 s, heartbeat 20 s (worker side), expiry judged by `clock_timestamp()`.
- A heartbeat never revives an expired lease (case 3) and never extends a replaced lease (case 12, expiry unchanged).
- Cancelled jobs are rejected (case 9).
- The sweeper runs **only inside `claim_job`** (D1: cross-organization work is part of claiming), with `SKIP LOCKED`, so concurrent invocation is safe. The R6 race found no violation in 10 rounds.

## 11. Cancellation and recovery (tests)

Every case below passes:

- before claim → cancelled; claim then finds nothing;
- right after claim → flag; heartbeat delivers it; pause refused;
- during execution → only `cancelled` accepted (case 9);
- during result submission (R7: 10 rounds, both orderings, 5 each) → never completed after a cancel request;
- after lease expiry → cancelled immediately;
- flag, then the worker dies → the sweeper **cancels** (does not retry);
- racing a finished completion → stays completed.

**Retries:** 3 lost leases → `failed`/`attempts_exhausted`, with backoff 30 s then 60 s (asserted). Attempt history is in `job_events` (`expired`, `retry_scheduled`, `failed`).

## 12. Approval pause and resume

The flow is: run flushed with `waiting_for_approval` → `pause_for_approval` (token dies) → resume.

- a viewer is refused (`P0403`);
- a manager is refused while **any pending approval in `app.approvals` was requested by the job's employee** (`P0409 approval_pending`). **Fixed (migration `20261205150000_g3_resume_approval_guard.sql`, see `PHASE_2_9_G3_APPROVAL_FIX_REPORT.md`):** the original guard read `pendingExecutionIds` from the worker-written run body, so a compromised worker could omit them and the resume succeeded (closure audit §11). The run body is no longer consulted; organization, run and employee come from the locked job row; an advisory lock shared with a trigger on `app.approvals` serializes resume with concurrent pending-approval writes;
- the worker cannot call resume (`42501`);
- after the decision → `queued`; a duplicate resume is fine; the old lease cannot resume itself (`P0401`);
- the next claim has generation + 1.

The approval itself lives only in `app.approvals` (the existing system), and the worker cannot write it. That table is now also the **only** source the resume guard uses (fix report). **G4** must call `resume_job` in the same transaction as the human decision, and must bind every worker proposal to the run id of the valid lease (fix report §9).

## 13. Idempotency (actual guarantee)

**Guarantee:** safe claiming under a valid lease (at most one valid lease per generation), durable recovery after failure (at least once), and idempotent effects. This is **not** exactly-once distributed execution.

| Operation                                        | Retry behaviour (tested)                                                                                                                |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Claim response lost                              | unrecoverable token; the lease expires in 60 s and is reclaimed with attempt + 1 (crash-after-claim test)                               |
| Heartbeat                                        | repeatable                                                                                                                              |
| `record_run` (response lost)                     | same version + body → same version; different body → `P0409`                                                                            |
| Pause, release                                   | duplicate → same status                                                                                                                 |
| Completion                                       | same key + same canonical payload → same answer, one `completed` event; same key + different payload → `P0409`; different key → `P0409` |
| Cancellation                                     | repeatable                                                                                                                              |
| Enqueue                                          | same request → same job; same run with different parameters → `P0409`                                                                   |
| Replacement worker retrying a finished operation | `P0401` (no access to the closed lease)                                                                                                 |

Workspace-mutation idempotency for worker **proposals** (`command_log`, employee actor, canonical hash) is **G4**.

## 14. The 16 worker security cases (actual roles: `app_worker`, `app_api` with verified claims, `anon`, `authenticated`, `service_role`)

All passing cases are tests in `tests/db/g3.jobs.test.ts`, named `[case N]`. Each runs in a rolled-back transaction with two real organizations.

| #   | Case                                 | Status                                                             | Evidence (initial state → operation → expected/actual → final state)                                                                                                                                                                         |
| --- | ------------------------------------ | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Fabricated token                     | **IMPLEMENTED AND PASSING**                                        | claimed job → all 7 lease functions with a random token, plus a malformed token → `P0401` each → job row byte-identical                                                                                                                      |
| 2   | Wrong job id                         | **IMPLEMENTED AND PASSING**                                        | 3 leases (A, A, B) → A1's token on A2 and on B1 → `P0401` → own job still works                                                                                                                                                              |
| 3   | Expired lease                        | **IMPLEMENTED AND PASSING**                                        | running → expiry → heartbeat/context/record/submit `P0401` → sweep: queued, attempts 1, backoff 28–30 s                                                                                                                                      |
| 4   | Replaced lease                       | **IMPLEMENTED AND PASSING**                                        | E1 g → expiry → E2 g+1 → E1's token with g and g+1 `P0401` → E2 works                                                                                                                                                                        |
| 5   | Altered organization setting         | **IMPLEMENTED AND PASSING**                                        | `app.job_org`, `app_private.claim_org`, forged presented hash and B's JWT claims all set → `load_context` → A's data only                                                                                                                    |
| 6   | Direct application-table access      | **IMPLEMENTED AND PASSING**                                        | 27 tables × 4 operations as `app_worker` → 108 × `42501`                                                                                                                                                                                     |
| 7   | Direct jobs-table modification       | **IMPLEMENTED AND PASSING**                                        | 5 roles × 5 job tables × 3 operations, plus a forged completion → `42501` → job still queued                                                                                                                                                 |
| 8   | Cross-organization credential access | **DEFERRED TO G5 — CREDENTIAL RESOLUTION NOT IN G3 SCOPE**         | not tested; no credential function exists (pgTAP: exactly 8 worker functions)                                                                                                                                                                |
| 9   | Cancelled job                        | **IMPLEMENTED AND PASSING**                                        | flag → heartbeat delivers → context refused → completed `P0409` → cancelled ok → then `P0401`                                                                                                                                                |
| 10  | Released lease                       | **IMPLEMENTED AND PASSING**                                        | release / pause → same token `P0401` → job queued / paused, lease cleared                                                                                                                                                                    |
| 11  | Invalid lease generation             | **IMPLEMENTED AND PASSING**                                        | g−1, g+1 → `P0401`; g → ok                                                                                                                                                                                                                   |
| 12  | Stale heartbeat                      | **IMPLEMENTED AND PASSING**                                        | replaced lease → old heartbeat `P0401` → replacement's expiry unchanged                                                                                                                                                                      |
| 13  | Unauthorized function execution      | **IMPLEMENTED AND PASSING**                                        | `anon`, `authenticated`, `app_api`, `service_role` → worker functions `42501`; `app_worker` → API functions, `is_member`, internal helpers `42501`                                                                                           |
| 14  | Organization derived from the job    | **IMPLEMENTED AND PASSING**                                        | A and B hold the **same** run id for the same employee id → A's lease writes → only A's run changed (v2); B's stays v1                                                                                                                       |
| 15  | Arbitrary SQL                        | **IMPLEMENTED AND PASSING**                                        | `app.*`, `app_private.*`, `vault.*`, `auth.users` → `42501`; `pg_temp.digest` shadow → validation unaffected                                                                                                                                 |
| 16  | Bypass the API gateway               | **Worker half: IMPLEMENTED AND PASSING. API half: DEFERRED TO G4** | full lifecycle with a run body naming tasks and approvals → fingerprints of 10 workspace tables unchanged; injected task absent. Plus pgTAP: `lease_owner` holds no INSERT/DELETE on any workspace table and no UPDATE except the leased run |

## 15. Additional tests

| Test                                                                                                                                                                                                                                            | Sessions   | Result                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------------------------------------------- |
| C1: 8 workers, 200 jobs over 10 orgs                                                                                                                                                                                                            | 8 separate | **pass**: 200 claimed exactly once, 200 completed, ≤ 1 claim event per job |
| C3: org limit under 8 simultaneous claims                                                                                                                                                                                                       | 8          | **pass**: exactly 2 executing                                              |
| C4: one executing job per employee                                                                                                                                                                                                              | 8          | **pass**: exactly 1                                                        |
| R6: stale heartbeat vs reclaim at expiry (10 rounds)                                                                                                                                                                                            | 2          | **pass**: 0 violations                                                     |
| R7: cancel vs completion (10 rounds, both orderings)                                                                                                                                                                                            | 2          | **pass**: never completed after a cancel request                           |
| Pause/resume, crash recovery and attempts, idempotency, replacement worker, cancellation (5 timings), sweep with flag, invalid transitions, limits/quotas, capabilities, priority aging, secret hygiene (tables + container log), D1 regression | 1          | **pass** (12 tests)                                                        |
| Duplicate action proposal                                                                                                                                                                                                                       | —          | **G4** (no DB proposal channel by design, W1)                              |

## 16. Performance (local; Ryzen 5 8645HS, 16 GB, Docker/WSL2)

Setup: 10,000 queued jobs over 50 organizations; 8 worker sessions; organization limits at their D3 defaults (2 executing, 200 claims/day: **not binding** here, since 50 × 2 = 100 slots for 8 workers and 50 × 200 = 10,000 = the queue). **Executor rate: test-only override.** Each of the 8 benchmark executors was registered with `max_claims_per_minute = 600` (`tests/db/perf/g3.performance.perf.ts`, the schema CHECK maximum), **not** the D3 production default of **30** (migration `20261205140000`, `executors.max_claims_per_minute DEFAULT 30`).

| Measure                    | Result                                                                                                                                                                                                                                                                                                                                                                                                                                      | Target                                  | Verdict                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Claim latency (successful) | p50 8.18 ms, **p95 14.38 ms**, p99 17.67 ms                                                                                                                                                                                                                                                                                                                                                                                                 | p95 < 50 ms                             | met (local)                                                                                                      |
| Heartbeat latency          | p50 3.33 ms, **p95 4.39 ms**                                                                                                                                                                                                                                                                                                                                                                                                                | p95 < 10 ms                             | met (local)                                                                                                      |
| Org-limit violations       | **0** in 1,167 samples                                                                                                                                                                                                                                                                                                                                                                                                                      | 0                                       | met                                                                                                              |
| Forged leases accepted     | **0** of 480                                                                                                                                                                                                                                                                                                                                                                                                                                | 0                                       | met                                                                                                              |
| Query plans                | candidate query → `jobs_queue` index; lease lookup → `jobs_id_key`; no seq scan on `jobs`                                                                                                                                                                                                                                                                                                                                                   | index use                               | met (index scans; an _index-only_ scan is not possible because claiming reads columns outside the index)         |
| Throughput                 | 4,800 successful claims in the 25 s window = 8 executors × 600 (the **override**, per rolling 60 s), reached before the window ended; the other ~38,500 claim calls returned without a lease (rate-limited; outcomes not split). 192/s is the window average **including a throttled tail**: a lower bound on the unthrottled rate, not capacity. Under the D3 default (30/executor/min) 8 executors could claim at most 240 jobs/min (4/s) | > 500 claims/s (proposal sanity target) | **not demonstrated**: bounded by the test override; database capacity not measured                               |
| Expiry recovery            | 250 expired leases swept by 5 claims in 105 ms                                                                                                                                                                                                                                                                                                                                                                                              | (proposal: 1,000)                       | met for 250: the one-executing-per-employee rule caps this dataset at 50 orgs × 5 employees = 250 executing jobs |

Local numbers are not production evidence.

## 17. G2 regression

- pgTAP G1 21/21 and G2 6/6, with the one documented G2 allow-list change (§3).
- Vitest G1 13/13 and G2 23/23.
- Isolation matrix **3,240 checks, 0 mismatches**.
- Preparation probes 30/30.
- Unit suite 1,131 passed, 6 skipped (opt-in live).
- Typecheck, lint, format, build: exit 0.
- Browser: §17a.

### 17a. Browser regression

G3 changes no application source code (only migrations, database tests, scripts, configuration and docs).

- All-pages sweep (real headless Chrome, local mode) after G3: **96 screens, no horizontal overflow, 0 console errors, exit 0**.
- Phase suites not re-run (no application change since they last passed at G1): 1.8, 2.1, 2.2, 2.3, 2.4, 2.6, 2.7.
- Phases 1.7 and 2.0: pre-existing failures, unchanged; G3 introduced no new browser failure.

## 18. Known limitations

- **Expiry recovery needs claim traffic:** the sweeper runs only inside `claim_job` (D1 scope), and a rate-limited claim returns before sweeping. Expired leases are unusable regardless (every call checks the clock), but they stay `claimed`/`running` until a claim under its rate limit sweeps them.
- **Failed lease validations are not persisted** (the failing call rolls back). Only failed _claims_ are recorded.
- **D1 residual:** `lease_owner` can read queued-job metadata of every organization (ids, employee ids, priority). Never workspace data.
- **A lost claim response** costs one attempt (the lease must expire).
- **Retries restart aging** (`available_at` moves forward).
- **Wider-than-needed owner privileges (closure audit):** `lease_owner` holds table-wide UPDATE on `app_private.executors` (including `secret_hash`, `capabilities`, `max_claims_per_minute`) and `app_private.organization_job_limits`, where the code only needs a row lock. Only fixed definer code runs as `lease_owner` and no login role can assume it; this is hardening, not an exploitable path.
- **D1 is row-level, not column-level (closure audit):** for queued jobs, `lease_owner` can read every column across organizations (including `enqueued_by`, `run_id`, `employee_id`, the idempotency key), inside definer code only. `claim_job` returns only id, generation and token.
- **Stolen worker credential:** unchanged residual risk (worker design §7). A stolen worker login plus executor secret can claim queued jobs of any organization, bounded by the D3 limits.
- **Not demonstrated:** throughput capacity (§16); hosted behaviour; multi-node clock behaviour.
- **Test fixtures:** some tests use operator fixtures as the migration role (simulating elapsed time by moving `lease_expires_at`, freeing slots, raising rate limits for performance, disabling the transition trigger only to insert pre-expired jobs). The clock itself is never mocked.

## 19. Deferred work (separate gates)

- **G4:**
  - API half of case 16 (proposal → gateway, idempotent `command_log` for employee actors, duplicate-proposal test);
  - calling `resume_job` in the approval decision's transaction;
  - JWT verification and API logins;
  - membership functions;
  - admin-screen filtering;
  - a lease principal for the action endpoint.
- **G5:** credential resolution and Vault (case 8); the worker's write-behind journal and salvage.
- **G6:** server-side slugs.
- **Browser scripts:** phases 1.7 and 2.0 remain outdated and failing (pre-existing); they block **final regression approval**, not G3.

## 21. Closure audit (2026-12-05)

A read-first closure audit (`PHASE_2_9_G3_CLOSURE_AUDIT.md`) re-ran every G3 suite against commit `1356f20`. **Corrected in this report:**

- the throughput row and setup (§16): the "600/min" is a **test-only override**, and the D3 production default of 30/executor/min is unchanged in the migration;
- the additional-test count (§15: 12, not 13);
- the approval-resume guarantee (§4, §12): one **implementation defect** was found. `resume_job` reads the run's pending execution ids from the worker-written run body. It is not fixed under the audit; the proposed fix awaits separate authorization.

**Re-verified during the audit** (fresh local stack): pgTAP 47/47; DB tests 68/68; isolation matrix 3,240 / 0 mismatches; migration and rollback 8/8; transaction probe 5/5; probes 30/30; unit tests 1,131 passed, 6 skipped; typecheck, lint, format, build clean.

**Not re-run:** performance (3/3) and the browser sweep (96 screens); these are retained logs from the G3 run.

**Unchanged:**

- deferred to G4: API half of case 16, duplicate proposals, JWT and API logins, membership functions, admin filtering, resume in the decision transaction;
- deferred to G5: case 8, credentials, Vault, write journal;
- no production tenant-isolation or scalability claim.

## 22. Approval-evidence fix (2026-12-05)

The resume defect from §21 is fixed by a forward-only migration `20261205150000_g3_resume_approval_guard.sql`, with 12 regression tests (`tests/db/g3.resumeApproval.test.ts`). The role `lease_owner` provides **restricted, lease-mediated workspace access through approved SECURITY DEFINER functions.** It is not a login role and no worker has direct table access: `app_worker` reaches workspace rows only through the 8 `worker_api` functions, which validate the lease first. Details and full regression results: `PHASE_2_9_G3_APPROVAL_FIX_REPORT.md`.

## 20. Status

| Gate                                     | Status                                                                                                                                            |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| G3 Durable jobs and secure worker leases | **PASSED, pending founder approval**: all applicable G3 criteria have passing evidence; excluded items (case 8, case 16 API half) are not claimed |
| G4, G5, G6                               | **BLOCKED**: each needs separate founder approval                                                                                                 |
