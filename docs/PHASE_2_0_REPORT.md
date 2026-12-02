# Phase 2.0 Report — Agent Runtime Foundation

**Status:** complete. Typecheck, ESLint, Prettier, all **861 tests** (47 more than Phase 1.8) and the production build pass. **26 of 26** scripted browser checks pass against real IndexedDB, and **72 route screenshots** (9 routes × 4 widths × 2 themes) show no horizontal overflow and no console errors. **No AI model is called anywhere, and the app registers no provider.**

Phase 2.0 adds the machinery an AI employee will run inside: a runtime, a provider interface, a scoped read API, and configuration and credential handling. Every change an agent makes still goes through the Phase 1.8 gateway, authorization and approval pipeline. Nothing new can change the workspace on its own.

## 1. Architecture assessment

**Where this phase started.** Most of the Phase 2.0 code was already in the repository's initial commit: the runtime, provider types, proposals, the read API, read permissions, `AgentConfig`, `Message`, the session credential vault and schema v5. It was undocumented: no report, and the architecture docs, roadmap and decision log didn't mention it. It compiled and its 39 tests passed. This pass reviewed that code against the brief, fixed what was wrong, filled the gaps, verified it in the browser and documented it. Working architecture was not redesigned.

|                     | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Reused (1.8)**    | <ul><li>`gatewayFor(employeeId)`: frozen, identity-bound `request`, `retry`, `cancel`, `statusOf` and `approvalFor`.</li><li>`bind()` authorization, the approval policy, the execution registry and idempotency keys.</li><li>Versioned snapshots, migrations, backups and recovery.</li></ul>                                                                                                                                                                                                                                                                             |
| **Already present** | <ul><li>Runtime with 8 validated states, one active run per employee, cancellation, timeouts, budgets and cleanup.</li><li>Provider types and registry; proposal validation.</li><li>`readerFor(employeeId)` and `authorizeRead`, with explicit read permissions.</li><li>`AgentConfig` (version 1), session credential vault, `Message` and `sendMessage`, schema v5.</li><li>Lint boundary for `runtime/`.</li></ul>                                                                                                                                                      |
| **Defects found**   | <ul><li>The Access dialog had no Messages group. `message.read` and `message.send` were granted by default but the founder couldn't see or revoke them.</li><li>"Ask me first" was offered and accepted on **read** grants, but reads never pass the approval policy, so the flag silently did nothing.</li><li>A comment claimed re-runs reuse request keys. They don't, and shouldn't.</li><li>Run records grew without limit in memory, and a throwing observer could break a run.</li><li>Nothing stopped a UI component from importing the credential vault.</li></ul> |
| **Missing**         | A runtime retry that inspects the execution record first and uses the Phase 1.8 retry and idempotency.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Decided against** | A Web Worker, a durable credential store, a provider settings screen and a message composer (sections 6, 7 and 8).                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

**Environment note:** on Windows, Vitest must be started from a working directory whose drive letter matches the real path's case (`E:\…`, not `e:\…`). Otherwise it loads twice and every file fails with "failed to find the current suite". This is not a code problem.

## 2. Architecture

```
Founder (UI) ──commands as `user`──────────────────────────────────────────────┐
                                                                               │
Agent runtime (src/runtime, composed in app/agentRuntime.ts)                   │
 ├─ lifecycle        idle → preparing → running ⇄ proposals → completed …      │
 ├─ coordinator      one active run per employee; cancel; timeout; budgets     │
 ├─ provider port    ModelProvider (none registered) ── credential per call    │
 │                         ▲ CredentialSource (session vault, memory only)     │
 ├─ reads            readerFor(id) ── authorizeRead (explicit read grants)     │
 ├─ proposals        validateProposal (structure only)                         │
 └─ actions          gatewayFor(id).request / .retry / .cancel                 │
                              │                                                │
                              ▼                                                ▼
              Phase 1.8 executor ─▶ bind(): identity → standing → permission/scope → approval policy
                              │                         │
                              │                needs approval → ApprovalRequest (founder decides)
                              ▼ allowed
                     pure handler → WorkspaceState → Zustand store → autosave → IndexedDB (schema v5)
                              │
                              └─ Execution record (+ activity attributed to the employee)
```

The runtime holds **capabilities, not data**: gateways, readers, a read-only configuration lookup, the provider registry, a credential source and a "can we save?" check. ESLint stops `runtime/` from importing commands, stores, storage, Phaser or UI (type-only imports are allowed). Run records live in the runtime's memory. Everything durable (executions, approvals, activity) is written by the pipeline.

| Component          | File                                                  | Responsibility                                                            |
| ------------------ | ----------------------------------------------------- | ------------------------------------------------------------------------- |
| Lifecycle          | `runtime/lifecycle.ts`                                | States, transition table, active/terminal sets                            |
| Runtime            | `runtime/runtime.ts`                                  | Start, execute loop, cancel, refresh approvals, retry, history, observers |
| Provider interface | `runtime/provider.ts`                                 | Request/response/usage/error/config types, `ProviderError`, registry      |
| Proposals          | `runtime/proposal.ts`                                 | Structural validation of untrusted model output                           |
| Scoped reads       | `commands/reads.ts`, `domain/rules/access.ts`         | `readerFor(id)`, `authorizeRead`                                          |
| Configuration      | `domain/types/agentConfig.ts`, `rules/agentConfig.ts` | Versioned config, validation, credential-field refusal                    |
| Credentials        | `services/credentials.ts`                             | `CredentialSource`; in-memory session vault                               |
| Messages           | `domain/types/message.ts`, `handlers/messages.ts`     | Founder ↔ employee records, written by `sendMessage`                      |
| Composition root   | `app/agentRuntime.ts`                                 | Wires real gateways, readers, config lookup, empty registry, vault        |

## 3. Runtime lifecycle

| State                                              | Meaning                                                                   | Next                                                                    |
| -------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `idle`                                             | Created, not started                                                      | `preparing`                                                             |
| `preparing`                                        | Identity (own profile read), configuration, provider, credential, storage | `running`, `failed`, `cancelled`, `timed_out`                           |
| `running`                                          | Model round trips; each proposal goes to the gateway                      | `waiting_for_approval`, `completed`, `failed`, `cancelled`, `timed_out` |
| `waiting_for_approval`                             | An action awaits the founder; nothing else is attempted                   | `completed` (via `refresh`), `cancelled`, `failed`                      |
| `completed` · `failed` · `cancelled` · `timed_out` | Terminal: never change again                                              | —                                                                       |

The table is enforced. An invalid transition throws (it's a programming error), and the start-up wrapper turns any unexpected exception into `failed`, so an employee is never left locked.

**What a run checks before it does anything:**

1. The employee can read their own profile. This needs an **active** access profile and `employee.read`, so a disabled, suspended or unknown employee never starts.
2. A provider and model are configured, and the provider is registered.
3. A credential is held, if the provider needs one.
4. Changes can be saved.

**While it runs:**

- **One run per employee.** A second start for the same employee is refused with `run_conflict` while one is preparing, running or waiting for approval.
- **Cancellation** aborts the `AbortSignal` passed to the provider. A run waiting for approval withdraws its pending requests through the gateway, so they can never be applied.
- **Timeouts.** The limit is the smaller of the configured `timeoutMs` and a hard `maxRunDurationMs` (30 minutes in the app). A timeout aborts the provider call and ends the run as `timed_out`. Gateway calls are synchronous and atomic, so a timeout can never interrupt a commit. Actions submitted before it keep the outcome recorded for them, and the message says so. A timeout never implies they failed.
- **Budgets.** The run fails with `budget_exceeded` once its token budget or optional cost budget is passed.
- **Storage.** `canPersist()` is checked before every submission, so a failing save stops further actions.
- **Provider failures** become `failed` with `provider_error`. A provider that ignores the abort signal is raced: its late answer is discarded.
- **Cleanup.** Timers are cleared in `finally`. The employee is released on every terminal state. Finished runs are capped at `MAX_KEPT_RUNS` (200), oldest first, and active runs are never dropped. Observer errors are contained.

**Retries (new).** `retryAction(runId, executionId)`:

- **Checks before anything is submitted:**
  - The run has ended, and the employee has no active run.
  - The action belongs to the run, and its recorded execution (`gateway.statusOf`) is `failed`. A succeeded action is refused ("will not run twice"). So are denied, rejected and withdrawn ones: they need a new proposal.
  - Storage is available.
- **The retry itself** is a call to `gateway.retry`, so identity, permission, scope, validation and approval are all checked again.
- **Request key:** `retry:<executionId>`, derived from the execution being retried. Retrying the same execution twice is answered by the Phase 1.8 idempotency record, and nothing runs a second time.

## 4. Provider interface

| Type                             | Purpose                                                                                                    |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `ModelProvider`                  | `id`, `label`, `requiresCredential`, `complete(request, context)`                                          |
| `ModelRequest`                   | `config` (model, max output tokens), `system`, `messages`, `tools` (only actions the employee may propose) |
| `ModelResponse`                  | `text` (kept as notes, never shown as a reply), `proposals` (untrusted), `usage`, `stopReason`             |
| `TokenUsage`                     | input and output tokens, optional `costUsd`                                                                |
| `ProviderError`                  | `kind`: authentication, rate_limited, unavailable, invalid_response, cancelled, unknown; `retryable`       |
| `ProviderCallContext`            | `signal` (cancellation and timeout) and the `credential` for this call only                                |
| `ModelConfiguration`             | Per-call settings taken from `AgentConfig`                                                                 |
| `ProviderRegistry`               | Lookup by ID. The app's registry is **empty**                                                              |
| `ActionProposal` (`proposal.ts`) | `requestId`, `action` (type and input), `target`, `explanation`, optional `reasoning`                      |

**Adding a provider** means writing one adapter that maps `ModelRequest`/`ModelResponse` to its API, and registering it in `app/agentRuntime.ts`. The runtime doesn't change.

**Proposals are validated for structure only.** Validation checks the shape, the request-ID format and size limits. It refuses founder-only actions (`updateAccessProfile`, `updateAgentConfig`, approve, reject, notifications) before they reach the pipeline. Whether an action is **allowed** is decided by the gateway; whether it is **valid** is decided by the commands. The runtime reports exactly the execution status the pipeline returned.

## 5. Scoped read API

`readerFor(employeeId)` returns a frozen object of read functions bound to one employee. Each read requires an **explicit read permission** whose scope covers the resource. Write permissions never imply read permissions.

| Read               | Permission      | Scope                                                                  |
| ------------------ | --------------- | ---------------------------------------------------------------------- |
| `profile()`        | `employee.read` | Self; includes their own status and grants so a runner can plan        |
| `employee(id)`     | `employee.read` | own (self), department, any                                            |
| `myTasks()`        | `task.read`     | Tasks assigned to them                                                 |
| `task(id)`         | `task.read`     | own (assignee), department, any                                        |
| `dependencies(id)` | `task.read`     | Every dependency's status; its title only if that task is readable too |
| `project(id)`      | `project.read`  | own (has a task in it), department (department has a task in it), any  |
| `meetings()`       | `meeting.read`  | own (participant) or any                                               |
| `messages()`       | `message.read`  | Their thread with the founder                                          |

**Every view is purpose-built and deep-frozen.**

- **Left out:** timestamps used for persistence, other employees' access settings and the store.
- **Department and participant names** are given instead of internal IDs where that's all the reader needs.

**Refusals are structured `DomainError`s:**

- `invalid_actor` for an unknown identity.
- `permission_denied` naming the permission, for disabled employees, missing grants or out-of-scope resources.
- `invalid_reference` for missing resources.

**Role defaults (schema v5):**

| Role               | Read grants                                                                           |
| ------------------ | ------------------------------------------------------------------------------------- |
| Project manager    | Employees, tasks and projects: any. Meetings: own. Own messages, and sending messages |
| Specialists and QA | The same, scoped to their department                                                  |

**Reads cannot be marked "ask me first" (fixed in this pass).** The flag is refused with a clear message, and the Access dialog shows "Reading never needs approval" in its place. A stored profile with such a grant fails the integrity check and goes to recovery. It is never silently changed.

## 6. Security boundaries

| Boundary                     | How it holds                                                                                                                                                              | Tested                     |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| Identity                     | The runtime receives `gatewayFor` and `readerFor`. The employee ID is fixed by the app. Gateways refuse others' retries and cancellations.                                | Unit + browser             |
| No founder authority         | Founder-only actions are refused at proposal validation and again in `bind()` (founder-only permissions are never grantable)                                              | Unit                       |
| No bypass                    | Every mutation is `gateway.request` or `gateway.retry`. `runtime/` can't import commands, stores or storage (lint). The runtime exposes only run functions.               | Unit (surface test) + lint |
| Revocation                   | Authorization reads the current profile on every call, so a revoked grant applies to the next proposal, read or retry                                                     | Unit + browser             |
| Approvals                    | Pending until the founder decides. Cancelling the run withdraws them. A retry under "ask me first" waits too.                                                             | Unit + browser             |
| Persistence                  | No run starts, no action is submitted and no retry is attempted while saves fail or storage is unavailable                                                                | Unit                       |
| Credentials in data          | No credential field exists in any domain type. Credential-like config fields are refused. Exports, saved workspace and backups were checked.                              | Unit + browser             |
| Credentials in UI and Phaser | `game/` can't import services or app. **New:** components, features and hooks can't import `@/services/credentials` or `@/app/agentRuntime` (lint, verified with a probe) | Lint                       |

**Remaining limits (unchanged from Phase 1.8):**

- Code running in the page can still act as the founder.
- The session vault is plain memory that any script in the page could read.
- IndexedDB is not tamper-proof.

Only a backend or desktop shell removes these.

## 7. Configuration and credentials

> **Superseded in Phase 2.1:** the in-browser session vault described below was removed. API keys now live only in the local provider service (TD-81, [PHASE_2_1_REPORT.md](PHASE_2_1_REPORT.md) section 5).

**`AgentConfig` (version 1), one per employee:**

| Field                | Default (not configured) |
| -------------------- | ------------------------ |
| `provider`           | `null`                   |
| `model`              | `""`                     |
| `systemInstructions` | `""`                     |
| `timeoutMs`          | 2 minutes                |
| `maxIterations`      | 8                        |
| `maxTokens`          | 50,000                   |
| `maxCostUsd`         | none                     |

**How it is protected:**

- Every value is validated against limits.
- Only the founder may change it (`agent.configure` is founder-only).
- The configuration doesn't decide whether an employee may act. The access profile does.
- A version other than 1 fails the integrity check.

**Credentials never enter the workspace:**

- No domain type has a credential field. A configuration patch containing `apiKey`, `secret`, `password`, `credential`, `auth` or similar is refused, not dropped.
- The runtime asks a `CredentialSource` for a key at call time and passes it to that call only.
- The app's source is a **session vault**: memory only, gone on reload, never written anywhere. It is not presented as secure storage.

**Recommended durable storage, in order:**

1. A small local or server proxy that holds keys and calls providers. The browser never sees a key. This is the strongest option and suits Phase 5's backend.
2. The OS keychain, if the app ships in a desktop shell.
3. Not recommended: `localStorage`, IndexedDB or browser-side encryption with an in-page key. They protect nothing from page scripts and risk leaking keys into backups.

**No provider settings screen was built.** Without a working provider it would be a form that does nothing. The configuration model, its validation and the founder-only command are ready for one.

## 8. Talk and messages

- **Message model:** `Message` records `from` and `to` (actor IDs), a body and a time. `sendMessage` writes them:
  - the founder may write to any employee;
  - an employee (an agent with `message.send`) may write only to the founder, who gets a notification.

  Both ends are actor IDs, so employee-to-employee messages fit the model later.

- **Read access:** `messages()` returns an employee's own thread, given `message.read`. The workspace keeps the latest 2,000 messages in total.
- **The Talk panel is unchanged and honest:** it shows the real activity between the founder and the employee, says that no AI is connected, and keeps its composer disabled. Letting the founder send messages that nothing can read would suggest a conversation that doesn't exist. Nothing simulates replies.

## 9. Web Worker assessment

**Not used, by decision (TD-78):**

- The gateway and reader are synchronous functions over the main-thread Zustand store. A worker would need a message-passing proxy for both.
- That gives no extra safety inside a single page: code in the page can still reach the store.
- Model calls are network I/O, not CPU work, so they don't block the UI.

**Reconsider if** local inference or heavy prompt processing arrives. If a worker is added, it must receive only a proxied gateway and reader for one employee, never the store or a founder actor.

## 10. Tests and browser results

| Check                   | Result                                                |
| ----------------------- | ----------------------------------------------------- |
| Typecheck, lint, format | Pass                                                  |
| `npm test`              | **861 of 861, 64 files** (Phase 1.8: 814)             |
| Build                   | App 662 kB (194 kB gzip, +3 kB); game chunk unchanged |

**Phase 2.0 tests (47), by requirement:**

| Area                       | Tests                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Runtime                    | <ul><li>Start → gateway → complete.</li><li>Every transition defined, invalid ones rejected.</li><li>Cancel refused once ended.</li><li>One active run per employee.</li><li>Cancel aborts the provider and frees the employee.</li><li>Timeout.</li><li>Provider error and unexpected exception.</li><li>Token budget.</li><li>**New:** bounded history.</li></ul>                              |
| Identity and authorization | <ul><li>Another employee's work denied.</li><li>Founder actions never reach the pipeline.</li><li>Only enabled, configured employees with a provider run.</li><li>Revocation mid-run.</li><li>Approval stays pending until the founder decides.</li><li>Cancel withdraws pending approvals.</li><li>No store or founder capability on the runtime surface.</li></ul>                             |
| Read API                   | <ul><li>Own profile; own and department tasks only.</li><li>Dependency titles withheld when unreadable.</li><li>Projects and meetings by scope.</li><li>Missing read permission refused (writing doesn't imply reading).</li><li>Disabled or unknown identity refused.</li><li>Frozen views with no way back to the store.</li><li>Permission changes apply at once.</li></ul>                   |
| Reliability                | <ul><li>Duplicate request IDs run once.</li><li>Re-runs go through the full pipeline.</li><li>Nothing starts or continues when saves fail.</li><li>Malformed proposals recorded as refused.</li><li>**New:** retry inspects the record, never runs twice, and is denied after revocation; a retry under "ask me first" waits; no retry while storage fails or a run is active.</li></ul>         |
| Configuration              | <ul><li>Founder-only and validated.</li><li>Credential fields refused, and none in exports.</li><li>Credential required when the provider needs one, and kept out of runs and the workspace.</li><li>Session vault.</li><li>v4 → v5 migration.</li><li>**New:** "ask me first" refused on read grants (command and Access dialog); message grants visible and revocable in the dialog.</li></ul> |

**Browser:** `scripts/browser/phase-2-0.mjs`, headless Chrome 158, real IndexedDB, all **26 checks pass**:

- **Migration:** a real **v4 record upgrades to v5**, with read grants added, profiles still disabled, unconfigured configurations, no messages, and a pre-migration backup.
- **Access dialog:** shows the Messages permissions and the read note. Revoking `message.read` survives a reload.
- **Scoped reads against the real store:**
  - own tasks are readable, frozen and free of persistence metadata;
  - other-department reads, revoked reads, and disabled or unknown identities are refused;
  - the reader exposes only read functions.
- **Shipped runtime:**
  - fails as `not_configured`, then `provider_unavailable`, with **no executions** and no reply;
  - a credential-like config field is refused;
  - a session credential is absent from the export, the saved workspace and every IndexedDB backup.
- **Scripted run through the real pipeline:**
  - own task succeeds; out-of-scope and no-grant actions are denied;
  - the change is attributed to the employee;
  - an approval wait blocks a second run, and cancelling it withdraws the request, so the task is never deleted;
  - live cancellation and timeout both work;
  - every record survives a reload.

  The test-double provider is defined in the script and never shipped.

- **Talk:** the panel stays honest and disabled. No failed save, no console errors, no overflow.

**Responsive and themes** (`pages.mjs`): 72 screens, no overflow, no console errors. The changed Access dialog was also checked at 390 px in both themes. The first check found a horizontal scroll caused by the new read note. It was fixed (the note wraps below 640 px) and re-checked.

## 11. Known limitations

1. **No provider is registered**, so no run can start in the app. This is by design for this phase.
2. **Run records live in memory.** After a reload the runtime has no history. Executions and approvals persist, so nothing is lost or re-applied, but a run that was waiting for approval can't be cancelled from the runtime after a reload. The founder can still reject the request on the Approvals page.
3. **A waiting run has no timeout.** It ends when the founder decides (then `refresh`) or when it is cancelled. Approvals still have no expiry (Phase 1.8 limitation).
4. **After an approval the run is completed, not resumed.** The model isn't called again with the outcome.
5. **Retried actions that need approval** are recorded on the finished run. Cancelling that run doesn't withdraw them, but the Approvals page does.
6. **Context is gathered up front** (profile, own tasks, messages). The model has no read tools yet.
7. **Token and cost usage is kept per run in memory**, not on executions.
8. **Same-page code can act as the founder**, and the session vault is readable by page scripts (section 6).

## 12. Remaining work for Phase 2.1

1. **The first provider adapter** behind `ModelProvider`, with a **credential proxy**, so keys never reach the browser.
2. **A narrow, write-only credential UI** (set and forget; never read back), plus the provider settings screen built on `updateAgentConfig`.
3. **A founder-facing run surface:**
   - start a run from an employee profile with a clear instruction;
   - live state, cancel, retry failed actions;
   - outcomes linked to the execution log.
4. **Durable run records and usage:**
   - a `Run` entity (schema v6) with tokens and cost;
   - `refresh` driven by approval decisions instead of polling;
   - resuming a run with the outcome after approval.
5. **Read tools for the model**, mapped one-to-one to `readerFor` functions so reads stay permission-checked.
6. **Talk:** enable the composer and show the thread once an employee can actually read and answer.
7. **Approval expiry**, and a founder setting for the fixed policy (carried over from Phase 1.8).
