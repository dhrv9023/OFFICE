# Phase 2.9: worker and API security design

**Status:** design **approved in principle** by the founder on 2026-12-05 (decisions W1, W2, W3 below). **Nothing in this document is implemented.** The SQL is a sketch for review, not a migration. Every security property below is a _requirement_ until the gate tests in §5 run against the real application schema and pass.

**Rejected design:** RLS that trusts `current_setting('app.job_org')` (plan v1 §5). Any role can call `set_config()`, so a worker could name any organization. A custom session setting is never a source of organization identity.

---

## 0. Founder decisions (2026-12-05)

| ID     | Decision                                                                                                                                                                                                                                                                                                        |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **W1** | **Workers propose; the trusted API executes.** A worker never mutates workspace state. The API re-runs every proposed action through the existing shared command/gateway layer. A worker proposal is not an approval.                                                                                           |
| **W2** | **No direct browser-to-PostgREST access** in the initial cloud implementation. Browser reads and writes go through the trusted API only. Application tables and privileged functions are not exposed to browser roles. Direct browser reads may be reconsidered later, only through a separate security review. |
| **W3** | **Leases: 60 s duration, 20 s heartbeat** (initial defaults). The database clock is authoritative.                                                                                                                                                                                                              |

## 1. Security model (requirements)

1. The worker's database identity receives **no direct application-table access**.
2. It receives **only explicitly granted functions** (`worker_api.*`).
3. Lease tokens carry **≥ 256 bits** of CSPRNG randomness, generated **in the database** (`extensions.gen_random_bytes(32)`).
4. The database stores **only a SHA-256 hash** of the token.
5. The raw token is returned **once**, to the claiming worker. It is never logged, never written to run records, journals, browser storage or exports.
6. **Every protected operation independently validates:** job id, token hash, current **lease generation**, job state, cancellation state, and expiry against `clock_timestamp()`.
7. The **organization is derived from the job row**, never from worker input or a session setting.
8. The worker **cannot modify `jobs`** directly.
9. It cannot read another organization's data or credentials.
10. Credential resolution is lease-checked and restricted to the job's organization and its employee's provider configuration.
11. The worker **cannot decrypt** credentials directly (no Vault privileges).
12. The worker **cannot run arbitrary SQL** or arbitrary organization-scoped queries: no table privileges, and no generic "query" function.

## 2. Schemas, roles and placement

**Invariant (critical, verified finding):** no application table, view, sequence or function lives in `public`. On the local stack, Supabase's default privileges grant `anon`, `authenticated` and `service_role` full DML (`arwdDxtm`) on new `public` tables and EXECUTE on new `public` functions. A function created there stayed callable by `authenticated` **after** `REVOKE … FROM PUBLIC` (probe P4). Migrations must therefore:

- create objects only in `app`, `app_private`, `worker_api` and `api_private`;
- `REVOKE ALL` on these schemas and their objects from `PUBLIC`, `anon`, `authenticated` and `service_role`;
- run `ALTER DEFAULT PRIVILEGES` (for the migration role) in each schema, revoking table, sequence and function privileges from `PUBLIC`, `anon`, `authenticated` and `service_role`;
- never add these schemas to PostgREST's `api.schemas` (W2).

A catalog test checks all of this (privilege matrix §4).

| Schema        | Holds                                                                                                                                    | PostgREST-exposed | USAGE                  |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ---------------------- |
| `app`         | tenant tables (workspace collections, join tables, runs, settings, memberships, profiles, usage, outbox, command_log, provider metadata) | **no** (W2)       | `app_api`, owner roles |
| `app_private` | `jobs`, `executors`, `job_claims` (audit), `credential_secrets` (ref → Vault id), internal helpers                                       | no                | owner roles only       |
| `worker_api`  | the worker's functions (§3)                                                                                                              | no                | `app_worker`           |
| `api_private` | the API's helper functions                                                                                                               | no                | `app_api`              |

| Role                                                           | LOGIN | BYPASSRLS | Purpose                                                                                              |
| -------------------------------------------------------------- | ----- | --------- | ---------------------------------------------------------------------------------------------------- |
| `app_api`                                                      | yes   | no        | the API process, after JWT verification                                                              |
| `app_worker`                                                   | yes   | no        | the cloud worker process: EXECUTE on `worker_api.*` only                                             |
| `lease_owner`                                                  | no    | no        | owns the lease and run functions; narrow table grants; RLS applies                                   |
| `credential_owner`                                             | no    | no        | owns **only** `worker_api.resolve_credential`; the only non-privileged role delegated Vault read     |
| `api_owner`                                                    | no    | no        | owns `api_private.*`; may call `vault.create_secret` (write-only BYOK), never read decrypted secrets |
| `postgres` (migration/admin), `service_role`, `supabase_admin` | —     | **yes**   | migrations and test fixtures only; never configured in API or worker processes                       |

**Function review checklist** (every function, at implementation): `SECURITY DEFINER` only where the caller must not hold the underlying privilege, otherwise `SECURITY INVOKER`; owner from the allow-list above (never `postgres` or `supabase_admin`); `SET search_path = pg_catalog, pg_temp` with schema-qualified references; `REVOKE EXECUTE … FROM PUBLIC` and from `anon`, `authenticated` and `service_role`; EXECUTE granted to exactly one caller role; not reachable through any exposed schema; inputs cannot widen the organization (the org always comes from a validated job or a membership row).

## 3. Lease protocol (sketch for review)

```sql
create table app_private.jobs (
  organization_id   text not null references app.organizations(id) on delete restrict,
  id                text not null,
  kind              text not null check (kind = 'agent_run'),
  run_id            text not null,
  employee_id       text not null,
  requires          text[] not null,
  idempotency_key   text not null,
  status            text not null check (status in
                      ('queued','leased','cancel_requested','paused','completed','failed','cancelled')),
  attempts          int  not null default 0,
  max_attempts      int  not null default 3,
  lease_generation  bigint not null default 0,  -- +1 on every claim
  lease_token_hash  bytea,                      -- sha256(raw token); null unless leased
  lease_executor_id text,
  lease_expires_at  timestamptz,
  heartbeat_at      timestamptz,
  result            jsonb,
  primary key (organization_id, id),
  unique (organization_id, idempotency_key),
  foreign key (organization_id, run_id)      references app.runs(organization_id, id),
  foreign key (organization_id, employee_id) references app.employees(organization_id, id),
  check ((status in ('leased','cancel_requested')) = (lease_token_hash is not null))
);
create unique index one_active_job_per_employee on app_private.jobs (organization_id, employee_id)
  where status in ('leased','cancel_requested');

-- The single judge of a lease. One fixed error for every failure, so a caller
-- cannot tell "no such job" from "wrong token" from "stale generation".
create function app_private.validate_lease(
  p_job text, p_token text, p_generation bigint, p_allowed text[]
) returns table (organization_id text, run_id text, employee_id text, status text)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  return query
    select j.organization_id, j.run_id, j.employee_id, j.status
      from app_private.jobs j
     where j.id = p_job
       and j.lease_token_hash = extensions.digest(p_token, 'sha256')
       and j.lease_generation = p_generation
       and j.status = any (p_allowed)
       and j.lease_expires_at > clock_timestamp();
  if not found then
    raise exception using errcode = 'P0401', message = 'lease_invalid';
  end if;
end $$;
```

| Function (`worker_api`, owner `lease_owner` unless stated)                       | Allowed states           | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claim_job(executor_id, executor_secret)`                                        | issues the lease         | Verifies the executor secret hash and status. Capabilities come **from the registry**. Enforces the claim rate per executor, concurrency per org and the daily cap per org. Reclaims expired leases. `FOR UPDATE SKIP LOCKED` on one `queued` job with `requires <@ capabilities` and no `provider:local` (for `cloud_worker`). Generates the token, stores its hash, `lease_generation + 1`, expiry `clock_timestamp() + 60 s`. Writes a `job_claims` audit row (no token). Returns `(job_id, generation, token, expires_at)`. **The organization is not returned** (the worker never needs it). |
| `heartbeat(job, token, generation)`                                              | leased, cancel_requested | Extends the expiry to `clock_timestamp() + 60 s`. Returns `{expires_at, cancel_requested}`. A stale generation or replaced token → `P0401`.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `load_context(job, token, generation)`                                           | leased                   | That org's workspace aggregate, its revision and this job's run record. Read-only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `record_run(job, token, generation, run jsonb, expected_version, content_hash)`  | leased, cancel_requested | Writes **only** `run_id = job.run_id` in the job's org. CAS: stored version must equal `expected_version`. Idempotent: the same `(version, content_hash)` again is a no-op. Stores `last_writer_generation`; refuses a generation lower than the stored one.                                                                                                                                                                                                                                                                                                                                      |
| `pause(job, token, generation, final_run_version)`                               | leased                   | Refused unless the stored run version equals `final_run_version` (nothing unflushed that the worker claims to have written). Then `status = 'paused'` and the hash is cleared, so the token dies.                                                                                                                                                                                                                                                                                                                                                                                                 |
| `submit_result(job, token, generation, result, final_run_version)`               | leased, cancel_requested | Same flush check. Idempotent by `result.idempotencyKey`. `cancel_requested` can only end `cancelled`. Writes provider-reported `usage_records` and outbox rows in the same transaction. Clears the hash.                                                                                                                                                                                                                                                                                                                                                                                          |
| `release(job, token, generation, final_run_version)`                             | leased, cancel_requested | Graceful give-back without a result (back to `queued`, or `cancelled` if a cancel was requested). Same flush check.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `salvage_run_writes(executor_id, executor_secret, job, generation, entries)`     | see §6                   | Crash recovery without the raw token.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `resolve_credential(job, token, generation, ref)` (**owner `credential_owner`**) | leased                   | Decrypted BYOK key, only if `ref` belongs to the job's org **and** is the provider configuration of the job's employee. Otherwise `null`. Bound parameters only.                                                                                                                                                                                                                                                                                                                                                                                                                                  |

**W3 requirements:**

- Expiry is evaluated only with `clock_timestamp()` (never `now()`, which is frozen per transaction, and never caller time).
- Heartbeats require the current token **and** generation; a stale worker cannot renew a replaced lease.
- A new claim replaces the hash and increments the generation, so the previous token is invalid immediately.
- `pause`, `submit_result` and `release` refuse while the worker's write-behind queue for that generation is not flushed (§6, enforced in the DB by the `final_run_version` check).
- The worker stops calling the provider once **40 s** pass without a successful heartbeat (two missed beats). It sets `canPersist = false`, so the runtime fails the run rather than acting on a lease it may have lost. The DB enforces expiry regardless.
- Recovery after a missed lease never duplicates a workspace mutation: actions are idempotent by `(organization_id, job_id, request_id)` in `command_log` (§4), and run writes are idempotent by version and content hash.

## 4. W1: the API execution path for worker proposals

`POST /executor/jobs/:jobId/actions`, body `{ requestId, action: { type, input }, reason? }`, headers: lease token, generation, executor id.

The API must, in this order:

1. **Strict schema and allowlist.** `action.type` must be one of the business actions an AI employee may request through the gateway (the existing `RequestedAction` union). Founder-only commands (approvals, access profiles, agent configuration, plans, settings, memberships) are refused. `input` is validated with the existing decoders. Unknown fields are refused, and size limits apply.
2. **Identity from verified context.** `api_private.lease_principal(job, token, generation)` validates the lease in the DB and returns `(organization_id, employee_id)` from the job row. The principal is `{ kind: 'employee', employeeId }`, and the organization comes from that row.
3. **Ignore worker claims.** Any actor, organization, permission, role or approval field the worker supplies is discarded. There is no field through which a worker can assert an approval.
4. **Re-check everything** by running the existing `executor.request` (shared command layer) on authoritative state, inside one transaction with the organization revision locked. This re-checks identity and standing of the employee, permissions and scope (grants), tenant boundary (layer 5), ownership and references, and the approval floor.
5. **Approval.** If the action requires approval, the API records a pending approval and returns `awaiting_approval`. Only a human with the required role, deciding through the API's normal authenticated command path, can approve.
6. **Idempotency and audit.** `command_log(organization_id, job_id, request_id, canonical_hash, result)`. The same request again returns the stored result, and a different body under the same `request_id` is a conflict. Activity and outbox rows go in the same transaction.
7. **Confirmed result only.** The API responds after `COMMIT`. A response is never sent for an uncommitted outcome.

**Not possible for a worker:** calling a database mutation function for workspace rows (none is granted), using a privileged role (none is configured), or skipping the gateway (the only write path is this endpoint).

## 5. Worker security test matrix (16 cases)

Status vocabulary (fixed): IMPLEMENTED AND PASSING · IMPLEMENTED AND FAILING · NOT YET EXECUTABLE — APPLICATION SCHEMA NOT IMPLEMENTED · NOT IMPLEMENTED.

**No case is "implemented and passing".** The final roles, functions and tables do not exist. Where a stand-in demonstration exists, it is cited as _preliminary evidence_: `scripts/supabase/preparation-probes.mjs` (`npm run supabase:probes`), stand-in roles, schemas and tables in one rolled-back transaction, 30/30 checks passing on 2026-12-05. It shows the mechanism works in PostgreSQL 17 with Supabase's roles. It does **not** prove the final role configuration.

| #   | Case                                 | Threat                                                          | Planned setup (real roles)                                                                                                              | Expected                                                                  | Status                                                  | Preliminary evidence (stand-in)                  | Remaining limitation                                                                               |
| --- | ------------------------------------ | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| 1   | Fabricated token                     | Guessing or forging a lease                                     | as `app_worker`: every `worker_api` function with a random 64-hex token                                                                 | `P0401`, no state change                                                  | NOT YET EXECUTABLE — APPLICATION SCHEMA NOT IMPLEMENTED | S4 PASS (resolver returns nothing)               | only the resolver shape was probed                                                                 |
| 2   | Wrong job id                         | Using a valid token on another job (same or other org)          | claim job A1; call with A1's token on A2 and B1                                                                                         | `P0401`                                                                   | NOT YET EXECUTABLE — APPLICATION SCHEMA NOT IMPLEMENTED | S5 PASS                                          | same                                                                                               |
| 3   | Expired lease                        | Acting after the lease lapsed                                   | test-only 1 s lease; `pg_sleep(1.1)`; heartbeat/load/record/submit                                                                      | `P0401`; next claim re-queues or fails after `max_attempts`               | NOT YET EXECUTABLE — APPLICATION SCHEMA NOT IMPLEMENTED | S6 PASS (`clock_timestamp()`)                    | re-queue path untested                                                                             |
| 4   | Replaced lease/token                 | Split brain after reclaim                                       | lease 1 lapses; executor 2 claims (generation 2); worker 1 calls with token 1                                                           | `P0401`; token 2 works                                                    | NOT YET EXECUTABLE — APPLICATION SCHEMA NOT IMPLEMENTED | none (hash replacement needs `claim_job`)        | —                                                                                                  |
| 5   | Altered organization setting         | Choosing the org via `set_config`                               | `set_config('app.job_org', B)` and forged `request.jwt.claims`, then A's functions                                                      | only A's data; B unreachable                                              | NOT YET EXECUTABLE — APPLICATION SCHEMA NOT IMPLEMENTED | S10 PASS                                         | only the resolver probed                                                                           |
| 6   | Direct application-table access      | Bypassing functions                                             | as `app_worker`: SELECT/INSERT/UPDATE/DELETE on every `app` table                                                                       | `42501`                                                                   | NOT YET EXECUTABLE — APPLICATION SCHEMA NOT IMPLEMENTED | S15 PASS (stand-in private table)                | must run over every real table                                                                     |
| 7   | Direct jobs-table modification       | Re-queuing, stealing or completing jobs                         | as `app_worker`: UPDATE/INSERT/DELETE `app_private.jobs`                                                                                | `42501`                                                                   | NOT YET EXECUTABLE — APPLICATION SCHEMA NOT IMPLEMENTED | S16 PASS                                         | —                                                                                                  |
| 8   | Cross-organization credential access | Reading another tenant's BYOK key                               | `resolve_credential(A job, A token, gen, B ref)`; direct `vault.*` reads                                                                | `null`; `42501`                                                           | NOT YET EXECUTABLE — APPLICATION SCHEMA NOT IMPLEMENTED | S9, S17, S18 PASS                                | employee-config binding untested                                                                   |
| 9   | Cancelled job                        | Working past a founder's cancel                                 | `request_cancel`; heartbeat (flag); then load, completed result, credential                                                             | flag delivered; load `P0401`; only `cancelled` accepted; then all `P0401` | NOT YET EXECUTABLE — APPLICATION SCHEMA NOT IMPLEMENTED | S8 PASS (credential refused for a cancelled job) | heartbeat/result path untested                                                                     |
| 10  | Released lease                       | Reusing a token after release/pause/result                      | `release` / `pause` / `submit_result`, then any call with the same token                                                                | `P0401`                                                                   | NOT YET EXECUTABLE — APPLICATION SCHEMA NOT IMPLEMENTED | none                                             | —                                                                                                  |
| 11  | Invalid lease generation             | Valid token presented with a wrong generation                   | call with `generation ± 1`                                                                                                              | `P0401`                                                                   | NOT YET EXECUTABLE — APPLICATION SCHEMA NOT IMPLEMENTED | S7 PASS                                          | —                                                                                                  |
| 12  | Stale heartbeat                      | A slow, replaced worker renewing the lease                      | worker 1 heartbeats after worker 2 claimed generation 2                                                                                 | `P0401`; worker 2's expiry unchanged                                      | NOT YET EXECUTABLE — APPLICATION SCHEMA NOT IMPLEMENTED | none                                             | —                                                                                                  |
| 13  | Unauthorized function execution      | Other roles calling worker functions; the worker calling others | `anon`, `authenticated`, `app_api`, `service_role` → every `worker_api.*`; `app_worker` → `api_private.*`                               | `42501`                                                                   | NOT YET EXECUTABLE — APPLICATION SCHEMA NOT IMPLEMENTED | S11–S14 PASS (resolver)                          | `service_role` is BYPASSRLS but not superuser; grants still apply (verified only for the stand-in) |
| 14  | Organization derived from the job    | Org confusion when inputs disagree                              | job of org A whose run references collide with B's ids; inspect writes                                                                  | every row written carries A; no B row touched                             | NOT YET EXECUTABLE — APPLICATION SCHEMA NOT IMPLEMENTED | S3/S9 (org from the job row)                     | —                                                                                                  |
| 15  | Arbitrary SQL / unauthorized query   | Using the worker login for ad-hoc reads                         | as `app_worker`: `select` from `pg_catalog`-safe tables, `app.*`, `vault.*`, `create function`, `create temp` shadowing (`search_path`) | `42501` for data; definer functions unaffected by shadowing               | NOT YET EXECUTABLE — APPLICATION SCHEMA NOT IMPLEMENTED | S15–S18 PASS                                     | temp-schema shadowing untested                                                                     |
| 16  | Bypass the API command gateway       | Writing workspace changes without the gateway                   | as `app_worker`: search for any granted function that writes `app` workspace tables; via API: worker-supplied actor/org/approval fields | none exists; fields ignored; action judged as the job's employee          | NOT YET EXECUTABLE — APPLICATION SCHEMA NOT IMPLEMENTED | none (needs the API)                             | —                                                                                                  |

Related checks that are **implemented and passing now** (they test existing code, not the cloud):

- `src/commands/cloudIdentity.test.ts`: 5/5, the `local_operator` regression (§8);
- `server/sharedBoundary.test.ts`: 5/5, the server-shared import boundary (§9).

## 6. Write-behind persistence contract (requirements; not implemented)

The runtime calls `RunStore.record(run)` **synchronously** (`runtime.ts:339, 1947, 2203`) and awaits `coordination.persisted()` before every model call (`runtime.ts:1040`). The worker must keep that durability guarantee.

1. **Durable queue.** `record()` validates with the existing run rules, then appends `{ job_id, organization_id (from load_context), run_id, lease_generation, version, content_hash, run }` to a local append-only journal and fsyncs it synchronously (`appendFileSync` + `fsyncSync`) before returning. The journal lives on a persistent volume, one file per job and generation. **The raw lease token is never written to it.**
2. **Association.** Every entry carries job, organization, run and lease generation.
3. **Idempotency.** An entry's identity is `(run_id, version)` plus `content_hash`. Replaying it is a no-op; a different hash at the same version is a conflict, which stops the run.
4. **Flush ordering** (inside `persisted()`):
   1. heartbeat (token + generation);
   2. pending **actions** to the API, in request order (each idempotent by `request_id`);
   3. pending **run versions**, in ascending order (`record_run` CAS);
   4. truncate the journal up to the last acknowledged entry.
5. **No release while unflushed.** `pause`, `submit_result` and `release` take `final_run_version`, and the DB refuses them unless the stored run version equals it.
6. **Failed flush ≠ success.** `persisted()` returns `false`, and the runtime fails the run with `persistence_unavailable`. `submit_result(completed)` is only called after a successful final flush.
7. **Retry policy.** Transient errors (network, 5xx, serialization failures) are retried with backoff (0.5 s, 1 s, 2 s), finishing within one heartbeat interval (20 s) so the lease cannot lapse mid-retry. Permanent errors (`P0401`, CAS conflict, 4xx) are not retried: the run stops.
8. **Crash recovery.**
   - On restart, before claiming new work, the worker reads its journals and calls `salvage_run_writes(executor_id, executor_secret, job, generation, entries)`.
   - The DB applies entries only if no newer generation has claimed the job (`jobs.lease_generation = generation`), the executor is the one recorded on the lease, and each entry passes the version CAS. Otherwise they are **discarded** and an audit row is written.
   - Salvage needs the executor secret, never the raw token.
   - Unsent **actions** are never salvaged: they are re-proposed only by a continuation run, from authoritative state.
   - Actions that reached the API are already durable and idempotent, so a continuation that re-sends the same `request_id` gets the stored result (no duplicate mutation).
9. **No stale overwrite.** The CAS on version, `last_writer_generation`, and the generation check on salvage make it impossible for a replaced worker's writes to overwrite newer run state.
10. **The API confirms only durable results** (§4.7).
11. **Approval pause and resume.**
    - Pause: flush (ordering above), then `pause(final_run_version)`. The token dies and the journal for that generation must be empty.
    - Resume: the human decision's transaction calls `resume_paused_job`, so the job is `queued`. A new claim (generation + 1) runs `load_context` and the runtime's existing resume path. Nothing from the old generation is replayed.

## 7. Stolen worker credential (residual risk, not eliminated)

If the `app_worker` password **and** an executor secret are stolen, an attacker can claim eligible **queued** jobs of **any** organization and act within the worker functions:

- read the claimed org's workspace;
- resolve that job's BYOK key;
- write that job's run record;
- propose actions, which the API still judges.

They cannot write workspace rows, approve anything, read orgs without a live lease, mint jobs, or decrypt directly.

Mitigations: narrow function grants; no table access; claim rate limits per executor; claim and lease audit rows (`job_claims`, with executor id, never token); per-org concurrency and daily caps; job-level capability requirements; no `provider:local` for cloud workers; no arbitrary org queries; no direct decryption; per-deployment executor secrets (rotatable, disable-able); short leases. **The worker is not harmless if its credential is compromised.** Compromise of `postgres`, `service_role`, `supabase_admin`, the Vault root key or the host bypasses all of this.

## 8. Identity: API trust boundary and `local_operator`

| Path                       | Identity asserted by                                                                                                                                                 | DB enforces on its own                                                                                  | If compromised                                                                                                                                                                  |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser → PostgREST        | — (**not offered**, W2)                                                                                                                                              | browser roles have no USAGE/grants on application schemas                                               | n/a                                                                                                                                                                             |
| Browser → API (`app_api`)  | API verifies the JWT (signature via JWKS, `exp`, `iss`, `aud`) with `jose`, loads the membership by `sub` from the DB, sets `request.jwt.claims` transaction-locally | RLS for `app_api`: active membership of that `sub` with the least role; composite FKs; owner invariants | **Trust boundary:** the DB cannot tell a verified `sub` from an invented one. A compromised API can act as any user. RLS protects against API **bugs**, not API **compromise**. |
| Worker → API (W1)          | DB-validated lease → job's employee and org                                                                                                                          | `lease_principal` validation; `app_api` cannot mint leases                                              | as worker compromise (§7)                                                                                                                                                       |
| Worker → DB (`app_worker`) | DB-issued lease                                                                                                                                                      | §1, §3                                                                                                  | §7                                                                                                                                                                              |
| Privileged credentials     | —                                                                                                                                                                    | nothing                                                                                                 | total; never configured in API/worker                                                                                                                                           |

**`local_operator` rule:** cloud code must never run a human command as `local_operator`. `createCommands` defaults `resolveContext` to `localContext` (`createCommands.ts:128`), which maps every `user` actor to `local_operator` (owner). Requirements:

- the server builds commands only through a `createServerCommands(resolveContext)` factory whose resolver is **mandatory**;
- the resolver returns the verified user (or the lease's employee) and **throws** when there is no verified identity. There is no default and no fallback;
- `localContext` is forbidden in `server/**` by lint at implementation.

**Implemented now:** `src/commands/cloudIdentity.test.ts` (5/5 passing) pins, on the existing command layer:

- the hazard (the default yields `local_operator`);
- that an injected verified viewer is refused (`layer: 'role'`) what the default would allow;
- that an injected resolver is the only one consulted;
- that a resolver without a verified identity **throws** and changes nothing (no silent fallback);
- that a user without a membership row is refused.

**NOT YET EXECUTABLE:** the factory contract test ("constructing server commands without a resolver is a type and runtime error; an unauthenticated API request returns 401 and never reaches a handler"), because the factory and API do not exist.

## 9. Shared command-layer boundary (proposal; boundary unchanged)

Today `server/**` may not import `@/*` (lint), and the API will need the shared layers. **Measured** (`server/sharedBoundary.test.ts`, 5/5 passing): the runtime import closure of the modules a server needs has **68 files** (commands 21, domain 39, runtime 6, providers 2), **zero npm packages**, no browser globals, and none of `src/stores`, `src/services`, `src/game`, UI or `src/bridge`.

| Server may import (proposed allow-list)                                                                                                                                                                       | Server must never import                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@/domain/**`; `@/commands/createCommands`, `@/commands/execution`, `@/commands/reads`, `@/commands/registry`, `@/commands/handlers/**`; `@/runtime/**`; `@/providers/gemini`, `@/providers/openaiCompatible` | `@/commands` (index: the **browser composition root**, bound to zustand stores, IndexedDB and the tab channel), `@/commands/workspaceLifecycle`, `@/stores/**`, `@/services/**`, `@/game/**`, `@/app/**`, `@/features/**`, `@/components/**`, `@/hooks/**`, `@/bridge/**`, `react*`, `phaser`, `zustand`, `idb`, and `localContext` |

Implementation plan (at G4, reviewed then):

1. Replace the `server/**` "no `@/*`" rule with the allow-list above (lint `no-restricted-imports` with explicit patterns).
2. Keep `server/sharedBoundary.test.ts` as the import-graph guard. Extend its entry list with each new server composition root.
3. Server composition roots: `server/api/compose.ts` (API) and `server/worker/compose.ts` (worker). These are the only places that construct `createCommands` (with the mandatory resolver) and `createAgentRuntime`.
4. The server's TypeScript project gains the `@/*` path alias. The browser's `tsconfig.app.json` is unchanged.

## 10. Vault and secret handling

**Verified locally (stand-in, rolled back; probes V1, S1–S3, S8–S19, L1–L2):**

- ciphertext at rest: libsodium AEAD in `supabase_vault.so`, with the root key loaded by `pgsodium_getkey.sh` at server start, not from a table;
- `postgres` can delegate decryption to a narrow non-BYPASSRLS owner;
- a resolver in a private schema, owned by that role, returned only the leased org's secret, and nothing for a fabricated token, wrong job, expired lease, stale generation, cancelled job, other org's ref, or forged settings;
- `anon`, `authenticated`, an API stand-in and `service_role` were refused EXECUTE, and the worker stand-in was refused all Vault reads;
- literals are normalised in `pg_stat_statements`, and bound parameters are not logged on error.

**Remaining limitations:**

- the hosted project's root-key custody and operator access are unverified;
- `auto_explain` (10 s threshold) logs bound parameters of slow statements unless configured, which must be set to 0 for the resolver path, and per-role settings on hosted projects are unverified;
- whether backups and dumps exclude the root key is untested;
- privileged roles can always decrypt.

**Rotation and revocation (requirements):** BYOK rotation calls `vault.update_secret` via `api_owner`; the `credential_ref` stays stable and running jobs pick up the new key on their next resolve. Revocation deletes the Vault secret and marks `credentials_meta.revoked_at`; resolve then returns `null`, and the run fails with `missing_credential`. Both changes write audit outbox rows. No endpoint ever returns key material ("write-only", Phase 2.1).

**Secret rules (mandatory):**

- secrets only as **bound parameters**, never interpolated into SQL (a literal in a failing statement reached the Postgres log, verified);
- never log raw SQL containing secrets;
- the server logger redacts key patterns (`scrub`);
- provider errors are scrubbed before reaching run records or model input;
- keys never enter prompts, model output, run records, exports, browser storage or API responses.
