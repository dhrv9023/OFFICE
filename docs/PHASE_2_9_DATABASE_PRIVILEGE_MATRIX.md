# Phase 2.9: database privilege matrix

**Two kinds of statement in this document, never mixed:**

- **VERIFIED:** observed on the local stack (Supabase CLI 3.5.0, PostgreSQL 17.12, Vault 0.3.2) on 2026-12-05, reproducible with `npm run supabase:probes` (`scripts/supabase/preparation-probes.mjs`; check ids in brackets).
- **PLANNED:** what migrations must create. It **cannot be tested yet**, because the application schema does not exist (and is not created in preparation).

## 1. Architectural invariant: nothing in `public`

**VERIFIED [P1, P4]:**

- `pg_default_acl` for schema `public` grants `anon`, `authenticated` and `service_role` `arwdDxtm` on new tables, `rwU` on new sequences and `X` on new functions, for objects created by `postgres` or `supabase_admin`;
- a function created in `public` and then `REVOKE EXECUTE … FROM PUBLIC` **remained executable by `authenticated`**. The role-specific default grant survives a revoke from `PUBLIC`.

**PLANNED (mandatory):**

- application objects only in `app`, `app_private`, `worker_api` and `api_private`;
- `REVOKE ALL` on these schemas and their objects from `PUBLIC`, `anon`, `authenticated` and `service_role`;
- `ALTER DEFAULT PRIVILEGES FOR ROLE <migration role> IN SCHEMA <each>` revoking table, sequence and function privileges from the same four;
- none of these schemas in PostgREST's `api.schemas` (W2: no browser PostgREST access);
- the catalog checks in §4.

## 2. Role matrix

| Role                                                                  | Schemas (USAGE)                                                                                                                | Tables: read                                                                                                                                 | Tables: write                                                                                  | Functions: execute                                                                                                                                          | Credentials                                                                                                                                            | Job claim / lease                                                                                                                       |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `anon`                                                                | VERIFIED: none on `vault` [P2]. PLANNED: none on any application schema                                                        | PLANNED: none                                                                                                                                | PLANNED: none                                                                                  | VERIFIED: cannot execute a private-schema resolver [S13]. PLANNED: none of ours                                                                             | VERIFIED: no Vault access [P2]                                                                                                                         | PLANNED: none                                                                                                                           |
| `authenticated`                                                       | VERIFIED: none on `vault` [P2]. PLANNED: none on any application schema (W2)                                                   | PLANNED: none (W2; reads go through the API)                                                                                                 | PLANNED: none                                                                                  | VERIFIED: denied the private resolver [S12]; **allowed** a `public` function despite revoke from PUBLIC [P4]. PLANNED: none of ours                         | VERIFIED: no Vault access [P2]                                                                                                                         | PLANNED: none                                                                                                                           |
| API role `app_api` (LOGIN, no BYPASSRLS)                              | PLANNED: `app`, `api_private`                                                                                                  | PLANNED: workspace and platform tables under RLS (active membership of the verified `sub`, least role per table)                             | PLANNED: the same, under RLS; `memberships`/`invitations` only via `api_private` functions     | PLANNED: `api_private.*` (`lease_principal`, `enqueue_run_job`, `request_cancel`, `resume_paused_job`, membership functions). **Not** `worker_api.*`        | VERIFIED (stand-in): cannot read `vault.decrypted_secrets` [S19] or execute the resolver [S11]. PLANNED: write-only BYOK through `api_owner` functions | PLANNED: enqueue and cancel only. **Cannot claim, heartbeat or mint a lease**                                                           |
| Worker role `app_worker` (LOGIN, no BYPASSRLS)                        | PLANNED: `worker_api` only                                                                                                     | VERIFIED (stand-in): private table denied [S15]. PLANNED: **no table at all**; reads only via `load_context`                                 | VERIFIED (stand-in): UPDATE denied [S16]. PLANNED: **none**; run records only via `record_run` | PLANNED: `worker_api.claim_job`, `heartbeat`, `load_context`, `record_run`, `pause`, `submit_result`, `release`, `salvage_run_writes`, `resolve_credential` | VERIFIED (stand-in): Vault reads denied [S17, S18]; resolver gives only the lease org's secret [S3, S9]. PLANNED: only via `resolve_credential`        | PLANNED: claim via `claim_job` (executor secret), every other call lease-validated (token hash, generation, state, `clock_timestamp()`) |
| Migration / admin (`postgres`; also `supabase_admin`, `service_role`) | VERIFIED: everything; `postgres` and `service_role` are BYPASSRLS [P3]; `postgres` can delegate Vault read (GRANT OPTION) [S2] | all                                                                                                                                          | all                                                                                            | all                                                                                                                                                         | VERIFIED: can decrypt                                                                                                                                  | all                                                                                                                                     |
| Vault-restricted role `credential_owner` (NOLOGIN)                    | VERIFIED (stand-in `probe_secret_owner`): `vault`, a private schema [S2]. PLANNED: `vault`, `app_private`, `worker_api`        | PLANNED: `app_private.jobs`, `app_private.credential_secrets`, `app.provider_configurations`, `app.agent_configs`; `vault.decrypted_secrets` | none                                                                                           | VERIFIED (stand-in): `vault._crypto_aead_det_decrypt` (delegated) [S2]. PLANNED: owns only `worker_api.resolve_credential`                                  | VERIFIED (stand-in): decrypts only through its lease-checked function [S3–S10]                                                                         | none (validates leases, does not issue them)                                                                                            |

Other planned owner roles (NOLOGIN, no BYPASSRLS, never used by a process):

- `lease_owner` owns the lease, run and context functions. It has narrow grants on `app_private.jobs`, `executors` and `job_claims`, SELECT on workspace tables, and INSERT/UPDATE on `app.runs`, `usage_records` and `event_outbox`;
- `api_owner` owns `api_private.*` and may call `vault.create_secret` and `vault.update_secret`, but never reads decrypted secrets.

## 2b. G2 implemented floors (VERIFIED by the G2 isolation matrix, 3,240 checks)

| Tables                                             | `app_api` read                                                                                           | `app_api` write                                      |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Command aggregate (13 collections + 3 join tables) | viewer (uniform: the command path loads the whole aggregate; admin-only display is API response shaping) | member; admin for `access_profiles`, `agent_configs` |
| `organization_settings`                            | viewer                                                                                                   | admin                                                |
| `organizations`                                    | viewer                                                                                                   | revision bump: member (no insert/delete)             |
| `runs`                                             | manager                                                                                                  | manager                                              |
| `provider_configurations`                          | admin                                                                                                    | admin                                                |
| `memberships`                                      | viewer                                                                                                   | none (G4 functions)                                  |
| `profiles`                                         | self or active co-member                                                                                 | none                                                 |
| `invitations`, `usage_records`, `credentials_meta` | admin                                                                                                    | none                                                 |
| `command_log`                                      | own entries                                                                                              | own entries (append)                                 |
| `event_outbox`                                     | none                                                                                                     | member (append)                                      |

All writes also require the organization to be `active`. "Member" means an ACTIVE membership; suspended, removed and invited memberships grant nothing.

## 2c. G3 implemented privileges (VERIFIED: G3 pgTAP 20/20, G3 behavioural tests 32/32)

| Role                    | Gains in G3                                                                                                 | Denied (tested)                                                    |
| ----------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `app_worker`            | USAGE `worker_api`; EXECUTE on 8 worker functions                                                           | every table; `api_private`; internal helpers; Vault                |
| `lease_owner` (NOLOGIN) | SELECT on 16 workspace tables (lease organization only); UPDATE on the leased run; job tables per D1        | INSERT/DELETE on any workspace table; UPDATE except the leased run |
| `api_owner` (NOLOGIN)   | `jobs` SELECT/INSERT/UPDATE and `job_events` INSERT (verified member / manager); SELECT `runs`, `approvals` | DELETE on jobs; executors; Vault                                   |
| `app_api`               | USAGE `api_private`; EXECUTE on 3 job functions                                                             | `worker_api.*`; every `app_private` table                          |

D1 (cross-organization visibility) exists only on `app_private.jobs`, for `lease_owner`. Details: `PHASE_2_9_G3_REPORT.md` §7–8.

## 3. Trust boundaries

| Boundary                          | Enforced by the DB alone?                                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Browser ↔ data                    | Yes for direct access (no grants; W2). All browser access is through the API.                                       |
| API ↔ tenant                      | **No.** The API asserts the verified `sub`; RLS catches API bugs, not a compromised API (worker design §8).         |
| Worker ↔ tenant                   | Yes, within the lease model (worker design §1, §3). A stolen worker credential still yields queued jobs (§7 there). |
| Privileged credentials ↔ anything | No: they bypass RLS and Vault. Never configured in API/worker processes.                                            |

## 4. Catalog checks (PLANNED; G1 gate; fail the suite)

1. Every table in our schemas has `relrowsecurity` **and** `relforcerowsecurity`.
2. No policy `qual` or `with_check` is `true`.
3. `anon`, `authenticated` and `service_role` hold no privilege on any table, sequence or function in our schemas, and no USAGE on the schemas.
4. No object of ours exists in `public`. Our schemas' default ACLs grant nothing to `PUBLIC`, `anon`, `authenticated` or `service_role`.
5. Every `SECURITY DEFINER` function in our schemas has a `search_path` setting and an owner from the allow-list (never `postgres` or `supabase_admin`), and EXECUTE is granted to exactly one intended role.
6. `app_api`, `app_worker` and the owner roles: `rolsuper = false`, `rolbypassrls = false`, and not members of `service_role`, `postgres`, `authenticated` or `anon`.
7. Only `credential_owner` (besides the stock privileged roles) can read `vault.decrypted_secrets`.
8. Every live reference has its composite FK. Every history reference is on the documented exception list (plan §2).
9. PostgREST exposes none of our schemas (`api.schemas` in `supabase/config.jsonc`, plus an HTTP check that `/rest/v1/<table>` returns no application data).
