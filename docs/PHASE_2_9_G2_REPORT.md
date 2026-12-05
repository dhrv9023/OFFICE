# Phase 2.9 gate G2: RLS and data isolation (evidence report)

**Date:** 2026-12-05. **Authorized by:** founder approval "Approve G2 and start it". **Scope:** G2 only (plan revision 2, §D0).

**Not built:** API, authentication endpoints, JWT handling in production code, membership/invitation functions (G4); jobs, leases, worker functions (G3); worker, Vault (G5); cloud client (G6). The JWT verification in this gate is **test code** that reproduces what the G4 API must do.

## 1. What was implemented

`supabase/migrations/20261205130000_g2_rls_policies.sql`:

- **Request identity.** `app.request_user_id()` returns the `sub` of `request.jwt.claims` only when the claims' `role` is `authenticated` and `sub` is a UUID. A service or anon token never maps to a user.
- **Membership checks.** `app.is_member(org, min_role)` and `app.can_write(org, min_role)`:
  - `SECURITY DEFINER` with a fixed `search_path`, owned by `api_owner` (NOLOGIN, not BYPASSRLS);
  - `api_owner` sees only the requesting user's own memberships, through its own policy;
  - `can_write` additionally requires the organization to be `active`;
  - CREATE on schema `app` is granted to `api_owner` only around the ownership change, then revoked (pgTAP-checked).
- **`app_api` policies,** separate for select, insert, update and delete:
  - workspace aggregate tables: read **viewer**, write **member** (**admin** for `access_profiles`, `agent_configs`, `organization_settings`);
  - `runs`: **manager**; `provider_configurations`: **admin**;
  - `organizations`: read viewer, revision bump member;
  - `memberships`: read viewer; `invitations`, `usage_records`, `credentials_meta`: read admin;
  - `profiles`: self or active co-member;
  - `command_log`: own entries only; `event_outbox`: append only.
  - No policy for browser roles, `service_role` or the worker.
- **Owner invariant.** Deferred constraint triggers on `memberships` and `organizations`: a live organization must keep at least one **active owner** at commit. Transfers are possible (add the new owner first). The check is `SECURITY INVOKER`, so a writer with partial visibility fails **closed**.

Tests:

- `tests/db/g2.rls.test.ts`;
- `tests/db/realUsers.ts`: real GoTrue users plus jose verification;
- `tests/db/fixtures.ts`: two fully populated organizations, from real command handlers plus one row in every platform table;
- `supabase/tests/g2_policies.test.sql`.

G1's fixture now adds an owner membership, because the invariant requires one.

## 2. Design consequence: uniform reads inside the command aggregate

The G4 command path loads the **whole workspace** as the requesting user and runs the domain rules over it. If RLS hid part of the aggregate from lower roles (for example access profiles from non-admins), commands would run on an incomplete state and the integrity and boundary checks would misjudge. Therefore:

- every aggregate table is readable by any **active** member (viewer and up);
- admin-only **display** rules move to API response shaping (G4 requirement);
- tables outside the aggregate keep stricter read floors.

The privilege matrix §3 is updated accordingly.

## 3. Evidence (fresh stack: `supabase db reset` exit 0, 9.4 s, 5 migrations)

| Check                                        | Result                                                                                                                                                                          |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pgTAP (`npm run test:db:sql`)                | **27 / 27 PASS**: G1 catalog 21 (unchanged) + G2 policy catalog 6                                                                                                               |
| DB suite (`npm run test:db`)                 | **36 / 36 passed**, 0 failed, 0 skipped: G1 13 + G2 23                                                                                                                          |
| Isolation matrix                             | **3,240 checks, 0 mismatches**: 27 tables × 4 operations × 2 organizations × 15 principals                                                                                      |
| Matrix can fail (mutation test, rolled back) | a planted `USING (true)` read policy and an over-broad membership insert grant were both **observed** as leaks against expectations the matrix holds (`filtered` / `privilege`) |
| Preparation probes                           | 30 / 30                                                                                                                                                                         |
| Unit suite                                   | 1,131 passed, 0 failed, 6 skipped (opt-in live)                                                                                                                                 |
| Typecheck / lint / format / build            | all exit 0                                                                                                                                                                      |
| Browser suites                               | not re-run: G2 changes no application code (migration and tests only)                                                                                                           |

**Principals in the matrix:**

- **API role with verified claims of:**
  - org A's owner, admin, manager, member and viewer;
  - a **suspended** manager, a **removed** admin and an **invited** member of A;
  - an **outsider** with no membership;
  - **B's owner**;
- **API role with no claims;**
- **API role with A-owner claims but token role `service_role`;**
- **`anon`, `authenticated` (A-owner token) and `app_worker` (A-owner claims).**

Expected outcomes are computed from the designed floors, never observed. Each operation runs in its own savepoint:

- insert copies an existing row, so passing RLS shows up as a unique-key violation;
- update is a no-op on the scope;
- outcomes are classified as visible/filtered, allowed/`rls`, or `privilege`.

**Other G2 tests (all passing):**

- **Real tokens:** the 10 real users' tokens verify with jose against the **ES256 JWKS** (issuer, audience, expiry). A tampered token (subject swapped) and a wrong audience are refused.
- **Suspended organization:** members still read, but updates and the revision bump are filtered.
- **Owner invariant:**
  - demoting, suspending or deleting the only owner fails at commit with `P0402`;
  - a transfer (new owner first) and a deleted organization are allowed;
  - a new organization without an owner fails with `P0402`.
- **PostgREST with a real user token:** `/rest/v1/tasks`, and `memberships`, `organizations` and `rpc/is_member` with the `app` profile, all return 404/406 and no data.

## 4. Findings

1. **Resolved from G1 §3.3:** the API role can insert into identity-column tables (`activity`, `approvals`, …); the matrix inserts reached the unique-key check. No sequence privilege is needed.
2. **Test-data hygiene:** 10 local auth users (`phase29-g2-*@example.test`) persist in the **local** GoTrue between runs, and get a fresh random password each run. Local stack only; harmless; removed by `supabase db reset` of the auth schema or `supabase stop --no-backup`.
3. **For G4:**
   - **API side:**
     - response shaping for admin-only views (§2);
     - membership and invitation writes through `api_private` functions that check the actor (an admin cannot promote to owner) and see the whole organization's memberships, otherwise the owner invariant fails closed;
     - LOGIN and password for `app_api` are per-environment setup.
   - **Lease path:** the API's `request.jwt.claims` setting must be transaction-local (as in these tests). The lease-based principal (G3/G4) needs its own policies for AI-employee writes; today an employee action has no RLS path, by design.

## 5. Status

| Gate                     | Status                                                       | Basis                                                                                                                                                         |
| ------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G2 RLS and isolation     | **PASSED, approved by the founder 2026-12-05**               | §3: every required automated check green on a fresh stack, with real JWTs, two organizations, every table and operation; mutation test shows the matrix bites |
| G3 Worker lease security | **BLOCKED** (awaiting separate founder approval to start G3) | the 16 worker cases against real roles                                                                                                                        |
| G4–G6                    | **BLOCKED**                                                  | unchanged                                                                                                                                                     |

**What may now be claimed:** at the database layer, with the API role and verified claims, a member of one organization cannot read or write another organization's rows; inactive members, outsiders and non-user tokens get nothing; browser roles and the worker role have no access. **What may not be claimed yet:** end-to-end tenant isolation of the product. The API (G4) and worker (G3/G5) paths are not built, and the API's identity assertion remains a trust boundary (worker design §8).
