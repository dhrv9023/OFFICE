# Phase 2.9 gate G1: schema, roles and catalog (evidence report)

**Date:** 2026-12-05. **Authorized by:** founder approval of G0 ("Approve G0, start G1"). **Scope:** G1 only (plan revision 2, §D0).

**Not built in G1:**

- RLS policies, `app.is_member`, membership owner invariants (G2);
- jobs, executors, leases, `worker_api` / `api_private` functions (G3);
- API, authentication, JWT handling (G4);
- worker, write-behind, Vault/BYOK (G5);
- cloud client (G6).

With RLS forced and no policies, every non-BYPASSRLS role currently sees and writes **nothing** in the application schemas.

## 1. What was implemented

| File                                                          | Content                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `supabase/migrations/20261205120000_g1_schemas_and_roles.sql` | Schemas `app`, `app_private`, `api_private`, `worker_api`. Roles `app_api`, `app_worker`, `lease_owner`, `credential_owner`, `api_owner`: NOLOGIN, NOINHERIT, no superuser, no BYPASSRLS, no CREATEROLE/CREATEDB. Schema revokes and per-schema default-privilege revokes                                           |
| `…120100_g1_platform_tables.sql`                              | `organizations` (with `revision` CAS), `profiles`, `memberships`, `invitations` (token hash only), `organization_settings`, `runs` (versioned), `usage_records`, `event_outbox`, `command_log`, `credentials_meta`, `provider_configurations` (rejects key-like body fields)                                        |
| `…120200_g1_workspace_tables.sql`                             | The 13 workspace collections and 3 join tables (`task_dependencies`, `meeting_participants`, `plan_assignments`). 23 composite live foreign keys, all `DEFERRABLE INITIALLY DEFERRED`. History references stored as plain columns, or in the body only. Every reference column CHECK-tied to its body field         |
| `…120300_g1_privileges_and_rls.sql`                           | Revokes from PUBLIC, `anon`, `authenticated`, `service_role` and `app_worker`. RLS **enabled and forced** on all 27 tables. `app_api` grants (DML on workspace tables; read-only on identity, usage and credential metadata; append-only on `command_log` and `event_outbox`; `UPDATE (revision)` on organizations) |
| `supabase/tests/g1_catalog.test.sql`                          | pgTAP catalog suite (privilege matrix §4.1–4.7 plus worker and tenancy checks)                                                                                                                                                                                                                                      |
| `tests/db/*`                                                  | Node database tests (§4.8 FK drift, §4.9 PostgREST exposure, change sets from real handlers); `vitest.db.config.ts`, `tsconfig.db.json`, `npm run test:db`                                                                                                                                                          |
| `src/commands/handlers/deleteProject.ts` (+ test)             | **Domain fix**, founder decision 2026-12-05: deleting a project now also clears `projectId` on meetings about it (§3.1)                                                                                                                                                                                             |
| `eslint.config.js`, `tsconfig*.json`, `package.json`          | Wiring for the DB tests: lint block that allows `pg` and shared layers but forbids the browser root `@/commands` (verified by a probe); scripts `test:db`, `test:db:sql`                                                                                                                                            |

Design notes:

- **All live FKs are deferred.** The domain decides deletion semantics: a command's change set removes or clears references itself. The database guarantees that the **committed** state has no dangling live reference. The cycles (department lead ↔ employee department, current task ↔ assignee, approval ↔ execution) require deferral anyway.
- **No objects in `public`.** One PostgreSQL limitation is documented in migration 1: per-schema default privileges cannot remove the global EXECUTE-to-PUBLIC default on functions. Functions are protected instead by schema USAGE plus an explicit revoke per function, which catalog check 4.3e enforces.

## 2. Evidence (fresh stack, 2026-12-05)

| Check                                                | Command                                                                           | Result                                                                                 |
| ---------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Migrations apply from scratch                        | `npx supabase db reset`                                                           | **exit 0**, 10.3 s; all 4 migrations applied                                           |
| Catalog suite (pgTAP)                                | `npm run test:db:sql`                                                             | **21 / 21 PASS** (`Files=1, Tests=21, Result: PASS`)                                   |
| Catalog checks can fail (mutation test, rolled back) | grant `anon` SELECT; drop FORCE RLS; function in `public`; `app_worker` BYPASSRLS | each **detected** (4.3c, 4.1, 4.4b, 4.6a); rollback restored state                     |
| FK drift, PostgREST exposure, handlers on Postgres   | `npm run test:db`                                                                 | **13 / 13 passed**, 0 failed, 0 skipped                                                |
| Preparation probes (unchanged)                       | `npm run supabase:probes`                                                         | **30 / 30 PASS**                                                                       |
| Unit suite                                           | `npm test`                                                                        | **1,131 passed, 0 failed, 6 skipped** (opt-in live tests), 90 files passed + 3 skipped |
| Typecheck / lint / format / build                    | `npm run typecheck`, `lint`, `format:check`, `build`                              | all exit 0                                                                             |
| Browser regression after the domain fix              | pages, 1.8, 2.3, 2.7                                                              | see §5                                                                                 |

What `npm run test:db` proves (each test in a rolled-back transaction, with deferred checks forced by `SET CONSTRAINTS ALL IMMEDIATE`):

1. **Classification is complete.** Every field `REFERENCES` can produce is classified, and nothing else. Fields are discovered automatically by probing, so a new reference fails this test until it is classified.
2. Every live reference has its composite `(organization_id, ref)` FK, deferrable initially deferred.
3. History references have no FK.
4. No FK exists beyond the classified ones, tenant ownership and `auth.users`.
5. Every workspace collection has its own tenant table.
6. `api.schemas` contains no application schema.
7. Over HTTP, `/rest/v1/tasks`, `/rest/v1/organizations`, and both with `Accept-Profile: app`, return 404/406 and no data.
8. **A 13-step real command history applies cleanly,** and the database then holds exactly the command layer's state for all 13 collections (order preserved for ordered collections). The history covers: project, tasks with a dependency, status change, a meeting with participants and a project, a message, a plan with an assignment, an AI employee's request under the approval floor (approval ↔ execution), approval, deleting a depended-on task, deleting the project, and settings.
9. A task of org A pointing at org B's project id is **refused** (`23503`).
10. A committed state with a dangling live reference is **refused** (`23503`).
11. A history reference to a long-gone entity is **accepted**.
12. A reference column that disagrees with its body is **refused** (`23514`).
13. Key material in a provider configuration body is **refused** (`23514`).

## 3. Findings

### 3.1 Domain bug found and fixed: `deleteProject` left meetings pointing at the deleted project

- **Symptom:** the real-handler test failed at commit with `meetings_project_fk`.
- **Diagnosis:** confirmed in TypeScript alone, before touching anything. After `deleteProject`, `findForeignReferences` reported `meetings.mtg_0001.projectId → prj_0001`, so the domain's own integrity rule flagged the state. Phase 2.8's boundary check inspects only references a write **introduces**, so this predated Phase 2.9.
- **Founder decision:** clear the link. The meetings survive, unlinked.
- **Fix:** unchanged meetings keep their identity, so the change set lists only the unlinked ones.
- **New unit test:** `keeps meetings about the project but removes their project link (Phase 2.9 G1)`.
- **Rest of the deletion paths, verified:** dependencies are same-project by rule (`dependencies.ts:71`), so deleting a project's tasks cannot leave cross-project dependencies; `commit()` re-syncs employees' current tasks; notifications are detached; plans keep a history reference.

### 3.2 For G6: organization slugs collide on migration

`organizations.slug` is unique per deployment (as designed in Phase 2.8). Every local workspace is claimed with the seed slug `my-company`, so the second migrated workspace would be refused. The G6 migration must assign or confirm the slug server-side. The tests set distinct slugs.

### 3.3 Open for G2 (not tested in G1)

- With policies in place, `app_api` inserts into identity-column tables (`activity`, `approvals`, …) must be verified. PostgreSQL does not require sequence privileges for identity columns, but this is unproven here because RLS currently blocks every insert.
- LOGIN and passwords for `app_api` / `app_worker` are per-environment setup, not migrations; to be defined with G2 tests and G4.
- `memberships` / `invitations` writes are deliberately not granted to `app_api`; they go through `api_private` functions (G2/G4).

### 3.4 Test scaffolding (not production code)

`tests/db/workspaceRows.ts` maps a workspace to rows and applies change sets so G1 can prove the schema accepts the real handlers' output. The production repository is G4 work and gets its own review. The scaffolding may seed it.

## 4. Status

| Gate                      | Status                                                       | Basis                                                                                                                                                                    |
| ------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| G1 Schema, roles, catalog | **PASSED, approved by the founder 2026-12-05**               | §2: every required automated check green on a fresh stack; mutation test shows the catalog checks bite; one domain bug found, fixed by founder decision, and re-verified |
| G2 RLS and isolation      | **BLOCKED** (awaiting separate founder approval to start G2) | requires policies, `is_member`, owner invariants and the every-table × role matrix with two real orgs and JWTs                                                           |
| G3–G6                     | **BLOCKED**                                                  | unchanged                                                                                                                                                                |

**No tenant-isolation claim** is made: G1 proves structure (no cross-organization _reference_ can be stored, no browser access exists), not access control, which is G2.

## 5. Browser regression after the domain fix

Re-run after the `deleteProject` change (real headless Chrome, local mode). All exit 0, 0 FAIL lines:

- all-pages sweep: 96 screens, no horizontal overflow, 0 console errors (203 s);
- phase 1.8: 25 PASS (60 s);
- phase 2.3: 21 PASS (34 s);
- phase 2.7: 30 PASS (546 s).

Not re-run (unaffected by a `deleteProject` change; all passed at the preparation commit): 2.1, 2.2, 2.4, 2.6. Phases 1.7 and 2.0 have pre-existing failures, unchanged (preparation report §J).
