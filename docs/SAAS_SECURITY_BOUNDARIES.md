# SaaS security boundaries and threat model (Phase 2.8)

**What this document claims:** where the trust boundaries are, what protects each one today, and what Phase 2.9 must add.

**What it does not claim:** that tenant isolation is production-ready. It is not. Today there is one organization per browser and no authentication. Every check in the browser is a correctness check. None of them is a security boundary against the person at the browser.

## 1. Trust boundaries

| Boundary                    | Today                                                                                    | Cloud (Phase 2.9+)                                                                                                     |
| --------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Person ↔ browser            | None: anyone at the browser is the local operator (owner).                               | Supabase Auth session; the server builds the `AuthorizationContext` from it.                                           |
| Browser ↔ provider service  | Loopback only, allowed-origin list, custom client header; key write-only (Phase 2.1).    | Server API with session auth. The browser never calls a model provider directly.                                       |
| Organization ↔ organization | One aggregate per browser; `checkChangeBoundary` on every write (correctness).           | `organization_id` on every row, composite foreign keys, RLS on memberships, plus the same layer-5 check in the server. |
| AI employee ↔ workspace     | Gateway: grants, scope, approval floor (Phase 1.8), tenant boundary (Phase 2.8).         | Unchanged; runs on the server or a leased executor.                                                                    |
| Model output ↔ everything   | Untrusted: schema-validated tool calls; employee text rendered as text, never as markup. | Unchanged.                                                                                                             |
| Executor ↔ job              | Designed contract (`domain/rules/jobs.ts`); the local runtime uses tab locks.            | Executor credential per device or worker; leases checked in the database.                                              |

## 2. Secrets

**Where a secret may exist:**

- the provider service's credential file or its environment (`GEMINI_API_KEY`), which is server-side today;
- in the cloud, a secret manager referenced by `credentialRef` (`cred_…`);
- a local executor's own configuration on the founder's machine (local mode only).

**Where a secret must never exist:** frontend code, IndexedDB, browser local storage, client-visible configuration, logs, reports, exports, event envelopes, usage records.

**Enforcement today:**

- The provider service has no endpoint that returns a key (Phase 2.1, tested in `server/providerService.test.ts`).
- Agent configuration validation refuses credential-like field names (`key`, `secret`, `token`, `password`, `credential`, `auth`).
- `validateProviderConfiguration` refuses key-shaped values in every field: Google, OpenAI-style and Anthropic keys, bearer tokens, private keys, `key=` query parameters, credentials embedded in URLs. BYOK must use a `cred_…` reference; other modes may not carry one.
- A test serialises a full workspace export and finds no key-shaped value.

## 3. Provider modes

| Mode      | Who holds the key                    | Where the call runs                              | Executor capability |
| --------- | ------------------------------------ | ------------------------------------------------ | ------------------- |
| `managed` | Project HQ (service account)         | Cloud worker                                     | `provider:managed`  |
| `byok`    | Server secret store, via `cred_…`    | Cloud worker (resolves the reference)            | `provider:byok`     |
| `local`   | No key, or the founder's own machine | The founder's local executor (loopback endpoint) | `provider:local`    |

A local configuration must point to `127.0.0.1`, `localhost` or `[::1]`. A cloud worker cannot take a job that needs `provider:local`, and the local agent cannot take one that needs the managed account (tested).

## 4. Threat model

Each threat lists five things: the attack scenario, its impact, the protection that exists today, the protection still required, and the validation test (an existing test, or the one Phase 2.9 must add).

### T1. Cross-organization reference injection

- **Attack:** A request carries the ID of another organization's project (guessed, leaked, or copied from a shared seed ID) in `createTask`.
- **Impact:** Data linked across tenants; information disclosure through derived views.
- **Today:** Layer 5 (`checkChangeBoundary`) refuses any introduced reference that does not resolve inside the organization. Nothing is applied.
- **Required:** Composite foreign keys `(organization_id, ref)` and RLS, so the database refuses it even if the application check is bypassed.
- **Test:** `tenancy.test.ts`: "rejects, on the command path, references to another organization's entities" and the tampered change-set cases. Phase 2.9: an RLS test inserting a cross-organization foreign key as a member of organization A.

### T2. Forged organization in the request

- **Attack:** The client sends organization B's ID in the route or body while authenticated as a member of A.
- **Impact:** Reads or writes in B.
- **Today:** Layer 2 refuses a context whose organization is not the data's organization, and a user whose membership is for another organization.
- **Required:** The server derives the membership from the session and never trusts a client-supplied organization alone. RLS uses `auth.uid()`.
- **Test:** `tenancy.test.ts` layer-2 cases (other organization, forged organization, suspended membership). Phase 2.9: API test with a valid session for A against B's route, expecting 403/404.

### T3. Privilege escalation by role

- **Attack:** A viewer or member calls an admin command, such as granting an AI employee a permission.
- **Impact:** Unauthorized configuration change; an AI employee gains authority.
- **Today:** Layer 3 checks `LEAST_ROLE_FOR` for every action; a test proves every action has a least role.
- **Required:** The same check on the server. Membership role changes restricted to admin (owner changes to owner).
- **Test:** `tenancy.test.ts` layer-3 cases (viewer and member denied, manager allowed, admin needed for access profiles, viewer cannot approve).

### T4. AI employee exceeds its authority

- **Attack:** A prompt-injected or misbehaving model requests actions outside its grants, or writes into another organization.
- **Impact:** Unapproved changes; cross-tenant writes.
- **Today:** Gateway grants, scope, approval floor and permanent founder-only actions (Phase 1.8, 2.4, 2.7), plus the tenant boundary on gateway results.
- **Required:** Unchanged rules running on the server; per-organization rate limits on runs.
- **Test:** `tenancy.test.ts` "applies the boundary to AI employees' requests through the gateway"; the Phase 1.8 and 2.4 gateway suites.

### T5. Secret exposure to the client

- **Attack:** A key reaches the browser through a configuration endpoint, export, log or error message.
- **Impact:** Key theft and provider bill fraud.
- **Today:** Write-only credential API; configuration validation refuses key-shaped values; exports contain none.
- **Required:** Secret manager; `credentialRef` resolved only inside workers; log scrubbing.
- **Test:** `providers.test.ts`, `server/providerService.test.ts`. Phase 2.9: API response scan for key patterns.

### T6. Split-brain execution (two executors on one job)

- **Attack:** A lapsed executor keeps running and submits a result after the job was reassigned.
- **Impact:** Duplicate side effects; conflicting results.
- **Today:** Job contract: leases with tokens; a reclaimed job gets a new token; the old holder's heartbeat and result are refused. Locally, Web Locks per employee (Phase 2.2).
- **Required:** The lease update as a conditional `UPDATE … WHERE token = ? AND expires_at > now()`.
- **Test:** `jobs.test.ts` "a lapsed lease is reclaimed and the old holder refused", for both executor kinds.

### T7. Replayed or duplicated results and events

- **Attack:** A network retry or a malicious replay submits a result or event twice.
- **Impact:** Double-counted usage; duplicate notifications.
- **Today:**
  - job results are idempotent per key, and a different result for a finished job is refused;
  - event envelopes carry organization-scoped idempotency keys, and consumers drop redeliveries;
  - usage keys are per run;
  - notifications are keyed (Phase 2.7).
- **Required:** Unique indexes on the idempotency keys.
- **Test:** `jobs.test.ts`, `eventEnvelope.test.ts`, `usage.test.ts`.

### T8. Executor impersonating another organization

- **Attack:** A paired local agent claims jobs of another organization.
- **Impact:** Cross-tenant data, including prompts, sent to the wrong machine.
- **Today:** `checkExecutor` refuses a job of another organization for every executor kind.
- **Required:** An executor credential bound to one organization at pairing and verified on every call. The client never asserts its organization.
- **Test:** `jobs.test.ts` "cannot claim another organization's job". Phase 2.9: API test with a device token of A against B's queue.

### T9. Event leakage across tenants

- **Attack:** A realtime channel or webhook delivers organization A's events to B's subscriber.
- **Impact:** Disclosure.
- **Today:** Every envelope carries its organization; `acceptEnvelopes` refuses a batch that contains any foreign event.
- **Required:** Channels named per organization and authorized by membership; an outbox filtered by `organization_id`.
- **Test:** `eventEnvelope.test.ts` "a consumer refuses another organization's events".

### T10. Malicious import

- **Attack:** An imported file carries another organization's ID or a crafted structure.
- **Impact:** Takeover of identity; corrupt data.
- **Today:** Import is all-or-nothing validation (Phase 1.2+). The organization in the file is never adopted: import keeps the current organization (`keepOrganization`).
- **Required:** The same validation on the server; the upload is attributed to the signed-in owner.
- **Test:** `workspaceLifecycle.test.ts` import and reset cases (organization kept); snapshot decode tests.

### T11. Local executor exposure

- **Attack:** A website in the founder's browser calls the local model endpoint or the provider service.
- **Impact:** Model abuse; key use.
- **Today:** Loopback binding, allowed-origin list and a custom header on the provider service (Phase 2.1). Local mode requires a loopback base URL.
- **Required:** A paired-executor token; outbound-only connection to the cloud (the executor polls; nothing listens publicly).
- **Test:** `server/providerService.test.ts` (origin and header checks). Phase 2.9: pairing tests.

### T12. Unauthenticated local operator assumed to be secure

- **Attack:** Someone with access to the founder's machine uses the app.
- **Impact:** Full access to that workspace.
- **Today:** Accepted and documented. The local operator is not an identity.
- **Required:** Cloud accounts. Locally, the operating system account is the boundary.
- **Test:** None possible in the browser. Documented as a limitation.

## 5. What a reviewer should check in Phase 2.9

> **Phase 2.9 preparation revision (2026-12-05).** Where this list or §4 conflicts with the approved Phase 2.9 design, the design wins:
>
> - leases are **database-issued, hash-stored tokens with a generation**, validated inside every worker function by the database clock, not a conditional `UPDATE … WHERE token = ?` issued by the worker;
> - the worker has **no table access** and only **proposes**; the API executes through the gateway (W1);
> - browsers get **no PostgREST access** (W2);
> - **no application object may live in the `public` schema** (Supabase default privileges; verified);
> - the API's identity assertion is a documented **trust boundary**, not something RLS protects against.
>
> See `PHASE_2_9_WORKER_SECURITY_DESIGN.md` and `PHASE_2_9_DATABASE_PRIVILEGE_MATRIX.md`. Nothing there is implemented yet.

1. RLS is enabled on every table, with a policy per table. A CI check fails if any table lacks RLS.
2. Composite foreign keys exist for every live reference in the ownership matrix.
3. The server never accepts `organization_id` without checking membership.
4. No endpoint returns a secret. Logs are scrubbed of key patterns.
5. Job leases are conditional updates; result submission is idempotent by unique key.
