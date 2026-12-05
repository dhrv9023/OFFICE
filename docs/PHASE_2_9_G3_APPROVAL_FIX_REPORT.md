# Phase 2.9 G3 — approval-evidence security fix

Date: 2026-12-05. Branch `master`, parent commit `1bd22c0`. **G3 is not approved by this document.** Approval is a founder decision.

## 1. Root cause

`api_private.resume_job` refused a resume only if a pending approval matched an execution id in `pendingExecutionIds`. That list lives in the run body, and the worker writes the run body through `worker_api.record_run`. A compromised worker could record `pendingExecutionIds: []` and pause. A manager's resume then re-queued the job while the approval was still pending. The closure audit (§11) reproduced this in a rolled-back probe.

## 2. Change

The fix is one forward-only migration, `supabase/migrations/20261205150000_g3_resume_approval_guard.sql`. No historical migration was edited.

- `api_private.resume_job` is replaced with `create or replace`. Its owner (`api_owner`), `SECURITY DEFINER`, `search_path = pg_catalog, pg_temp` and ACL (EXECUTE for `app_api` only) are unchanged, and a regression test checks them.
- New trigger `approvals_pending_lock` (BEFORE INSERT OR UPDATE on `app.approvals`), backed by the new invoker function `app_private.lock_pending_approval()`. EXECUTE on that function is revoked from public. Triggers do not check EXECUTE.
- **No new grants.** `api_owner` already had SELECT on `app.approvals` (policy `approvals_api_owner_read`). No access was added for `app_api`, `app_worker`, `lease_owner`, browser roles or the worker.
- Rollback (`supabase/rollback/g3_rollback.sql`) drops the trigger and function and un-records the third version. `scripts/supabase/g3-migration-checks.mjs` now expects three G3 migrations.

## 3. Approval authority

- **Authoritative source:** rows in `app.approvals`. Status is `body->>'status'` (`'pending'` while undecided). The requester is the `requester_id` column, which a CHECK constraint ties to `body->>'requesterId'`. The worker has no write access to this table.
- **Not authoritative:** the run body (`pendingExecutionIds`, `employeeId`, and everything else the worker records). `resume_job` no longer reads it.
- The organization, run and employee come from the `app_private.jobs` row, which is locked `FOR UPDATE`. The caller passes only `(organization, job)`, and no run id is accepted from the caller.

## 4. Association rule (as implemented)

Resume is refused (`P0409 approval_pending`) while **any** approval exists with `organization_id = job.organization_id`, `requester_id = job.employee_id` and `status = 'pending'`.

**Why not the `<run_id>:` request-ID prefix rule from the audit:** a retry run's approval uses request ID `retry:<executionId>` (`src/runtime/runtime.ts:2225`). That ID carries no run id, so a prefix rule could not tie a retry run to its own pending approval. The employee rule covers every request-ID format.

The cost is that a resume is blocked by any pending approval of the same employee. An employee has at most one active run, so this does not affect other employees or other organizations, and the tests check both.

## 5. Concurrency strategy

- Approvals are written by plain `app_api` DML, and their foreign keys are `deferrable initially deferred`, so no existing lock could serialize them with resume.
- The trigger takes `pg_advisory_xact_lock(hashtextextended('g3-approval:<org>:<employee>', 0))` whenever a row is written in the pending state. `resume_job` takes the same lock before its check. Because the check is a separate statement, it gets a fresh READ COMMITTED snapshot after the lock is acquired.
- **Pending approval created concurrently:** if the write started first, resume waits for its commit and then refuses. If resume committed first, the write waits, which gives a legitimate serial order: resume, then the new approval.
- **Approval decided concurrently:** no lock is needed. A resume that sees pending refuses, and one that sees the decision proceeds.
- **Known limitation:** the lock key is a 64-bit hash, so an unrelated (organization, employee) pair could collide. The effect would be a brief extra wait, never a wrong answer.

## 6. Regression evidence: `tests/db/g3.resumeApproval.test.ts` (12/12 pass)

Rolled-back transactions, using real roles (`app_worker`, and `app_api` with verified claims):

1. Attack: the worker empties `pendingExecutionIds`. Resume is refused with `approval_pending`, the job stays `paused` and the approval stays `pending`.
2. Attack: the worker lists an unrelated execution id. Resume is still refused.
3. Positive: once the approval is decided, resume succeeds. The job keeps its own run id and employee, a duplicate resume returns OK, and exactly one `resumed` event is recorded.
4. Another employee's pending approval does not block.
5. Another organization's pending approval has no effect, and another organization's owner gets `P0403`.
6. A retry-format request ID (`retry:<execution>`) still blocks.
7. The caller cannot supply a run id: the function signature is exactly `(p_organization_id, p_job_id)`.
8. State checks: a viewer gets `P0403`; the worker role gets `42501`; a cancelled job gets `job_not_paused`; an unknown job gets `job_not_found`.
9. Catalog: the function is a definer owned by `api_owner`, executable only by `app_api` (not `app_worker`, `anon` or `authenticated`), and the trigger is present.

Separate sessions against committed fixtures (purged afterwards):

10. While a pending write is uncommitted, resume blocks on the advisory lock. After the commit it refuses, and the job stays paused.
11. While a resume holds the lock, a pending write waits. After the resume commits, the job is queued and the approval is pending (serial order).
12. An in-flight decision: the first resume sees the committed pending state and refuses. After the decision commits, the second resume succeeds.

The original defect was demonstrated against the old function by the closure-audit probe. Tests 1 and 2 encode that attack.

## 7. Optional hardening (`lease_owner` UPDATE on `executors` and `organization_job_limits`)

**Not done.** I'm keeping this change to its one security fix. Column-level narrowing still needs a separate test pass on `claim_job`'s `FOR UPDATE`/`SKIP LOCKED` paths. It remains open as issue #2 in `docs/OPEN_ISSUES.md` (low severity, and not reachable by any login role).

## 8. Full regression (all re-run on this change, local stack, fresh `db reset`)

| Suite                                                                            | Result                                                                                                                           |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| DB integration (`npm run test:db`: G2 matrix, G3 jobs, G3 concurrency, new file) | 5 files, **80/80**                                                                                                               |
| pgTAP (`npm run test:db:sql`)                                                    | 3 files, **47/47 PASS**                                                                                                          |
| G3 migration and rollback checks                                                 | **8/8** (refused while data present, clean rollback, re-apply of exactly 3 G3 migrations, second `migration up` applies nothing) |
| Migration transaction probe                                                      | **5/5** (each file applied atomically)                                                                                           |
| Unit (`npm test`)                                                                | 90 files, **1131 passed**, 6 skipped                                                                                             |
| Typecheck, lint, format                                                          | clean                                                                                                                            |
| Build                                                                            | OK (existing large-chunk warning)                                                                                                |
| Browser suites                                                                   | **not re-run**: no UI or app code changed. Last run retained (`screens: 96, overflow none, console errors 0`)                    |
| Performance                                                                      | **not re-run**: one extra indexed lookup plus an advisory lock per resume; the claim path is unchanged                           |

## 9. G4 prerequisite (documented, not implemented)

Every worker proposal must be associated with the **run id of the valid job lease**. The G4 API gateway must reject any proposal whose request ID does not satisfy the exact, delimiter-aware rule `left(requestId, length(run_id) + 1) = run_id || ':'`, using that lease's run. `LIKE` must not be used, because `_` in run ids is a wildcard. The worker must never choose a different run id. Retry request IDs (`retry:<executionId>`) should move to `<retryRunId>:retry:<executionId>`, or carry the run id in a trusted column, before G4 relies on per-run association. G4 must also call `resume_job` in the same transaction as the human decision.

## 10. Remaining prerequisites (G4/G5)

- The D1 wording decision (closure audit §3 row 11): confirm that lease-scoped reads by `lease_owner` are acceptable.
- Issue #2 hardening (column UPDATE), the dedicated lease sweeper, and a throughput benchmark: `docs/OPEN_ISSUES.md`.
- The G4 tooling decision on module resolution (issue #12).
