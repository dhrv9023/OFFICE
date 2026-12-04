# SaaS architecture (Phase 2.8)

Project HQ is local-first today. This document records how it becomes a multi-tenant service without rewriting the domain. It covers what exists now and what Phase 2.9 (the Supabase and backend foundation) must build.

Companion documents:

- [ENTITY_OWNERSHIP_MATRIX.md](ENTITY_OWNERSHIP_MATRIX.md): who owns each record.
- [SAAS_SECURITY_BOUNDARIES.md](SAAS_SECURITY_BOUNDARIES.md): trust boundaries, secrets and the threat model.
- [HYBRID_EXECUTION_ARCHITECTURE.md](HYBRID_EXECUTION_ARCHITECTURE.md): cloud and local executors.

**Status legend.** Every capability below is marked with one of four states:

- **Designed:** specified here, no code yet.
- **Implemented:** code exists and is used.
- **Tested:** implemented, with automated tests.
- **Not implemented:** deliberately out of scope for now.

Nothing in this phase is a production tenant-isolation guarantee. The browser is not a security boundary. Real isolation needs the server, verified sessions and row-level security (RLS), which Phase 2.9 delivers.

## 1. Capability status

| Capability                                                                                   | Status                                  | Where                                                                                    |
| -------------------------------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------- |
| Organization record (identity, name, slug, lifecycle)                                        | **Tested**                              | `domain/types/organization.ts`, `domain/rules/organization.ts`, schema v10               |
| Organization claimed once per workspace (first run, load, import, reset)                     | **Tested**                              | `commands/workspaceLifecycle.ts`                                                         |
| Roles owner/admin/manager/member/viewer and least role per action                            | **Tested** (rules); local = owner       | `LEAST_ROLE_FOR`, `roleAtLeast`                                                          |
| Membership record and lifecycle                                                              | **Designed** (type only; not persisted) | `OrganizationMembership`                                                                 |
| Layered authorization context (identity, membership, role, permission + approval, ownership) | **Tested**, on every command            | `domain/rules/authorization.ts`, `commands/registry.ts`, `commands/createCommands.ts`    |
| Tenant boundary on every write (commands and the AI gateway)                                 | **Tested**                              | `checkChangeBoundary` in `createCommands` (`bind`, `decision`, `settle`)                 |
| Entity ownership classification for every collection                                         | **Tested** (completeness)               | `ENTITY_OWNERSHIP`, `WORKSPACE_COLLECTIONS`                                              |
| Row-level change sets from the autosaver                                                     | **Tested** (replay proof)               | `diffWorkspace`, `applyChangeSet`, `SaveOptions.changes`, `commands/persistence.test.ts` |
| Hybrid execution job contract (lease, heartbeat, cancel, idempotent result)                  | **Tested** (pure rules)                 | `domain/rules/jobs.ts`                                                                   |
| Job contract used by the local runtime                                                       | **Designed**                            | The browser runtime still executes in-tab (Phase 2.2 locks); see the hybrid document     |
| Provider configuration (managed / BYOK / local), secret rejection                            | **Tested** (pure rules)                 | `domain/rules/providers.ts`                                                              |
| Server-side credential storage                                                               | **Implemented** (local service)         | `server/credentialStore.ts` (Phase 2.1)                                                  |
| Tenant-safe event envelope                                                                   | **Tested**                              | `domain/rules/events.ts`                                                                 |
| Usage records from runs (no invented prices)                                                 | **Tested**                              | `domain/rules/usage.ts`                                                                  |
| Authentication, sessions, invitations                                                        | **Not implemented**                     | Phase 2.9                                                                                |
| Database, RLS, server API                                                                    | **Not implemented**                     | Phase 2.9                                                                                |
| Billing (Stripe), plans, quotas                                                              | **Not implemented**                     | Later; §7                                                                                |
| SSO/SAML, SCIM, audit export, data residency                                                 | **Designed** (extension points)         | §8                                                                                       |

## 2. The organization is the aggregate

Locally, one workspace is one organization. `WorkspaceState.organization` is the root record. Every collection of the workspace belongs to it by containment.

- **No organizationId on every local entity.** Inside one aggregate, a per-entity field would only be a second copy of a fact, and copies drift.
- **In the cloud, every table has `organization_id`.** The database enforces it two ways:
  - composite foreign keys `(organization_id, id)`, so a row can only reference a row of the same organization;
  - RLS policies keyed on the caller's active memberships.
- **IDs are unique per organization, not globally.** Seed employees have the same IDs in every workspace. The cloud primary key is therefore `(organization_id, id)`, which also makes import between organizations safe.

Organization identity is assigned by the workspace lifecycle, never taken from user input or an imported file:

- Seeded workspaces carry the `UNCLAIMED_ORGANIZATION` marker (`org_unclaimed`).
- On first run, load, import and reset, the lifecycle claims a real `org_<uuid>`.
- Reset and import keep the current organization's identity, as a cloud import into the active organization would. A file never assigns its own organization.

### Lifecycle states

| State              | Meaning                                     | Status      |
| ------------------ | ------------------------------------------- | ----------- |
| `active`           | Normal operation                            | Implemented |
| `suspended`        | Read-only; no execution (billing or abuse)  | Designed    |
| `pending_deletion` | Grace period; export allowed; no execution  | Designed    |
| `deleted`          | Data purged; only the tombstone row is kept | Designed    |

### Roles

Every write action has a least role (`LEAST_ROLE_FOR`, one entry per action, checked by a test):

| Role      | Can                                                                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------------------- |
| `viewer`  | Read only. Every write is refused at layer 3.                                                                             |
| `member`  | Send messages to employees; read, dismiss and raise notifications; expire approvals.                                      |
| `manager` | Projects, tasks, meetings, coordination plans; approve or reject AI employees' requests.                                  |
| `admin`   | Employee access profiles and agent configuration, departments, renaming employees, deleting projects, workspace settings. |
| `owner`   | Everything an admin can, plus (designed) ownership transfer, billing and deletion of the organization.                    |

Locally there is one human principal, the **local operator**, who acts as owner of their own browser's workspace. This is not authentication: anyone at the browser is the operator. AI employees have no role; their grants govern them (Phase 1.8).

## 3. Authorization: five layers, one path

`authorizeRequest(context, state, action, input)` runs for every command, whether a person invokes it or an AI employee requests it through the gateway. Each layer has its own error, so a refusal says which question failed:

1. **Identity.** Who is asking (local operator, user, AI employee, system)? A user principal without a user ID is refused.
2. **Membership.** The request's organization must be the organization the data belongs to, and a user needs an active membership of it. A forged or stale organization ID is refused here.
3. **Role.** For humans: the role must be at least `LEAST_ROLE_FOR[action]`.
4. **Permission and approval.** For AI employees: the Phase 1.8 grants, scope and approval floor, unchanged. `authorizeAction` then applies the approval requirement.
5. **Ownership.** After the handler runs, `checkChangeBoundary(previous, next)` checks the resulting change set. If it fails, nothing is applied:
   - the organization ID must not change;
   - every reference the write introduces must resolve inside the organization;
   - a history reference may also point to something deleted by the same write.

`createCommands({ resolveContext })` is the seam. The browser uses `localContext`. A server will build the context from a verified session and the membership row, and pass it to the same command layer. The database's RLS then repeats layers 2 and 5 independently, so a bug in application code is not a breach.

## 4. Persistence: business logic does not know IndexedDB

- **Only `services/storage/indexedDbStorage.ts` imports IndexedDB.** A lint rule keeps `domain/` and `commands/` free of storage imports.
- **Command handlers are pure:** `(state, input, context) → { state, value }`.
- **Storage sits behind `StorageService`.** IndexedDB and memory implementations exist, and every command and lifecycle test runs against the memory one.

The gap between the two backends is the unit of a write:

- IndexedDB stores one snapshot per revision.
- A row store (Postgres) writes rows.

Phase 2.8 closes the gap:

- `diffWorkspace(previous, next)` computes the row-level change set: upserts and deletes per collection, settings, organization.
- The autosaver passes that change set in `SaveOptions.changes` with every save.
- IndexedDB ignores it. A Postgres-backed `StorageService` would apply it as a transaction of upserts and deletes.

`commands/persistence.test.ts` proves the change sets are sufficient. Through the real command layer and the real autosaver, it replays only the change sets over the first saved state, and after every save the replica equals both:

- the snapshot that storage wrote;
- what restoring that snapshot gives.

A deliberate full overwrite (another tab's conflict resolved by the founder) carries no change set; the cloud equivalent is a full replace.

**Not built:** a PostgreSQL or Supabase adapter. An adapter without a database to run against would be untested code. It is the first deliverable of Phase 2.9, written against this interface and this proof.

## 5. Data migration strategy (local → cloud)

1. **Schema.** The snapshot format is versioned (v10) with forward migrations. The cloud schema starts at the v10 shape, with `organization_id` and `(organization_id, id)` keys.
2. **First upload.** The signed-in founder chooses "move this workspace to the cloud". The client sends a full export (the same document as Settings → Export). The server then:
   - validates it with the same `restoreWorkspace` rules;
   - creates the organization (keeping the local `org_<uuid>` if free, otherwise a new one);
   - assigns the uploader the owner membership;
   - inserts all rows in one transaction.
3. **Runs.** Runs are inserted by ID with their versions. Usage records are derived from them (§7).
4. **Credentials are never uploaded.** The founder re-enters keys in the server's secret store (BYOK) or chooses the managed provider.
5. **After upload,** the local workspace becomes a cache. Writes go to the server with the same change sets. A conflict is a revision mismatch, as between tabs today (Phase 2.2).
6. **Rollback.** Export is always available. Local data is kept until the founder deletes it.

Each step reuses an existing, tested mechanism: export and import, migrations, revision compare-and-set (CAS), change sets.

## 6. Provider modes

See [SAAS_SECURITY_BOUNDARIES.md](SAAS_SECURITY_BOUNDARIES.md) §3. In short:

- `managed`: the service's key, run in the cloud.
- `byok`: the organization's key in the server's secret store; configuration holds only a `cred_…` reference.
- `local`: a model on the founder's machine, reachable only by the local executor.

`requiredCapability(mode)` ties each mode to the executor capability the job contract checks.

## 7. Usage and billing

- `usageRecords(organizationId, runs)` produces one record per finished run, with an idempotency key `org:usage:runId`. It includes:
  - tokens as the provider reported them;
  - model calls;
  - cost only when the provider reports it (`null` otherwise; never estimated);
  - failed, cancelled and timed-out runs, flagged as unsuccessful rather than hidden.
- `summarizeUsage` totals them and says whether the cost total is complete.
- **Not implemented:** prices, plans, quotas, invoices, Stripe. A price table would be invented today.
- **Designed path:**
  - usage records written by the server when a job result is accepted;
  - the billing service aggregates them per period;
  - the managed provider's own invoice is the source of truth for cost.

## 8. Enterprise readiness (extension points, designed)

| Need                   | Extension point                                                                                                                                 |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| SSO (SAML/OIDC)        | Identity is layer 1 only; a principal comes from any verified session. Supabase Auth SSO providers. Membership is unchanged.                    |
| SCIM provisioning      | Writes membership rows (invite, suspend, remove); no domain change.                                                                             |
| Custom roles           | `LEAST_ROLE_FOR` becomes data per organization; `roleAtLeast` becomes a permission lookup. One function to replace.                             |
| Audit export           | The activity log plus event envelopes (`envelopeActivity`) carry organization, actor, target, time, correlation and idempotency keys.           |
| Data residency         | The organization row gets a region; the router sends its requests to that region's database. IDs are per organization, so no global ID service. |
| Retention and deletion | `pending_deletion` → `deleted` lifecycle; per-organization purge is a `DELETE … WHERE organization_id = ?` thanks to the aggregate.             |
| Customer-managed keys  | BYOK references (`credentialRef`) are opaque; the secret store can be the customer's KMS.                                                       |
