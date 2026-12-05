# Hybrid execution architecture (Phase 2.8)

An AI employee's run can execute in one of three kinds of executor:

- a **cloud worker** (managed or BYOK providers);
- the founder's **local agent** (a model on their machine);
- a **browser tab** (today's runtime).

This document defines the single contract they all keep. The rules are in `src/domain/rules/jobs.ts` and are tested in `jobs.test.ts`, which runs every scenario for a cloud worker and for a local agent and expects identical behaviour.

**Status:**

- The contract is **Tested** as pure rules.
- The job store and the executor API are **Designed** (Phase 2.9).
- The current browser runtime does **not** use jobs yet. It executes in the tab that starts the run, guarded by per-employee Web Locks and per-run versions (Phase 2.2–2.3). Moving it onto jobs is a Phase 2.9 step.

## 1. One security contract

What is shared is the decisions, not the transport. Whether a worker calls an HTTP API or a tab calls a function, the same rules decide:

| Question                                | Rule (all executor kinds)                                                                                      |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| May this executor see the job?          | `checkExecutor`: same organization; has every capability the job requires.                                     |
| May it start?                           | `claimJob`: only a queued job (after reclaiming lapsed leases); gives a lease with a fresh token.              |
| Is it still the holder?                 | `heartbeat`: correct executor, correct token, lease not lapsed; extends the lease.                             |
| What if it stops responding?            | `reclaimExpired`: back to queued, or failed after `maxAttempts`; a cancelled one ends cancelled.               |
| What if the founder cancels?            | `requestCancel`: a queued job is cancelled at once; a leased one is told on its next heartbeat.                |
| Is its result accepted?                 | `submitResult`: only from the holder; idempotent by key; a different result for a finished job is refused.     |
| What may the employee's actions change? | Nothing directly. Every action goes through the command gateway (layers 1–5, approval floor, tenant boundary). |

The last row is what keeps cloud and local from becoming two implementations. An executor produces proposals and a result. It never writes workspace rows. The gateway that judges an AI employee's request today in the browser is the same code the server will run for a worker's request.

## 2. Identities

```
ExecutorIdentity { kind: cloud_worker | local_agent | browser_tab,
                   id, organizationId, capabilities[] }
```

- **Cloud worker:** started by the platform. The organization is bound per job by the server; the worker's credential is service-level.
- **Local agent:** paired by the founder (a one-time code shown in the app). It holds a device credential bound to one organization and polls outbound; nothing listens on the network. Its capabilities are `provider:local` and `tools:workspace`.
- **Browser tab:** the signed-in session itself. It is the fallback for local mode while the app is open.

The executor never asserts its own organization: the server reads it from the verified credential.

## 3. Job lifecycle

```
queued ──claim──▶ leased ──result──▶ completed | failed | cancelled
   │                 │  ▲
   │ cancel          │  └─heartbeat (extends lease)
   ▼                 ├─cancel──▶ cancel_requested ──result(cancelled) / lapse──▶ cancelled
cancelled            └─lease lapses──▶ queued (attempt+1) | failed (attempts exhausted)
```

- **Job:**
  - `ExecutionJob { id, organizationId, kind: 'agent_run', runId, employeeId, requires[], idempotencyKey (= runId), status, attempts, maxAttempts, lease, result }`;
  - enqueueing the same run twice gives the same job (unique `(organization_id, idempotency_key)`).
- **Lease:**
  - `{ executorId, executorKind, token, acquiredAt, heartbeatAt, expiresAt }`;
  - in Postgres, claim and heartbeat are conditional updates: `… WHERE status = 'queued'` and `… WHERE token = $1 AND expires_at > now()`.
- **Result:**
  - `{ idempotencyKey, outcome, summary, usage }`;
  - acceptance writes the run's final state and its usage record in one transaction.

## 4. Run state and approvals across executors

- The run record (Phase 2.3) stays the single source of run state.
- An executor writes run progress through the server with the run's version (compare-and-set), as tabs do today.
- **Waiting for approval:** when the founder must approve, the run is `waiting_for_approval`. The executor finishes its lease with a result of type "paused" (designed), and approval re-enqueues the run as a continuation (Phase 2.6 continuations). No executor holds a lease while a person decides.

## 5. Routing work

`requiredCapability(provider.mode)` from `domain/rules/providers.ts` gives the capability a job needs:

| Employee's provider | Job requires                          | Who can take it           |
| ------------------- | ------------------------------------- | ------------------------- |
| managed             | `provider:managed`, `tools:workspace` | cloud workers             |
| byok                | `provider:byok`, `tools:workspace`    | cloud workers             |
| local (Ollama)      | `provider:local`, `tools:workspace`   | the founder's local agent |

If no executor has the capability (local mode with the founder's machine off), the job stays queued and the founder sees why. Nothing silently falls back to another provider: that would change where the organization's data is sent.

## 6. What Phase 2.9 builds

> **Phase 2.9 preparation revision (2026-12-05), approved in principle, not implemented:**
>
> - executors **propose** actions and the trusted API **executes** them through the command gateway (W1), so "runs the existing runtime against the server's command gateway" means proposals confirmed by the API, never direct writes;
> - the jobs table is not reachable by any login role: transitions go only through lease-validated database functions (token hash, generation, `clock_timestamp()`);
> - a run waiting for approval ends its lease as `paused` and is re-queued by the decision;
> - leases are 60 s with a 20 s heartbeat (W3).
>
> Details: `PHASE_2_9_WORKER_SECURITY_DESIGN.md`. Local-agent pairing (item 4) is deferred to Phase 2.10 (D6).

1. A `jobs` table with the fields above, RLS by organization, and unique `(organization_id, idempotency_key)`.
2. Server endpoints `claim`, `heartbeat`, `result` and `cancel`, each calling these functions inside a transaction.
3. A cloud worker for managed and BYOK providers that runs the existing `runtime` against the server's command gateway.
4. Pairing and polling for the local agent.
5. Moving the browser runtime from tab locks to leases. Tab locks remain for the offline, local-only mode.
