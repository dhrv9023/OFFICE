# R7.1 report: authoritative workforce status and failure resolution

Date 2026-12-10. Domain-correctness milestone only: no office, sprite, card, People, Needs-you design,
runtime, persistence or schema change. Nothing was committed, tagged, branched, stashed or pushed.

## 1. Objective

One pure domain rule that says what an employee is doing, from authoritative records only, so that later
milestones (R7.2 office, R7.3 React surfaces) can stop using four conflicting interpretations
(`deriveEmployeeStatus`, `deriveAgentPresence`, `employeeNow`, `displayStatus`, plus `deriveAttention`).
And one domain rule for when a failed run stops needing the founder (decision B).

## 2. Architecture inspected (verified in source)

| Question                                          | Finding                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| What proves AI execution?                         | Only a run in `preparing` or `running` (`ACTIVE_RUN_STATUSES`, run store). A task `in_progress`/`in_review` is a label anyone can set                                                                                                                                                                                                      |
| Stale "running" after a reload?                   | `agentRuntime.recover()` and `reconcile` (`runtime.ts:1555`, `:2091`) close a run no tab executes as `failed`, code `interrupted`; repeated on the 60 s sweep                                                                                                                                                                              |
| Does suspension stop a run?                       | **No.** `updateAccessProfile` cancels nothing. The runtime re-checks the profile at the start of each model round (`runtime.ts:1033`, "a suspended or revoked employee stops here") and ends the run as failed (`not_permitted`); any action is refused by the gateway (`access.ts:431`). Until that round, the run is genuinely `running` |
| How does an approval reach an employee and a run? | `ApprovalRequest.requesterId` (an `EmployeeId`) and `executionId` → `Execution.requestId`, which the runtime writes as `${runId}:…` (`runtime.ts:782`)                                                                                                                                                                                     |
| Approval expiry                                   | Status `expired` is written by `expireApprovals` on the 60 s sweep (`agentRuntime.ts:73`, `:85`); a decision after `expiresAt` is already refused by `isExpired` (`execution.ts:382`)                                                                                                                                                      |
| Reassignment                                      | `reassignAssignment` changes both `assignment.employeeId` and the task assignee, only before a run starts (`coordination.ts:602`)                                                                                                                                                                                                          |
| Plan statuses                                     | draft, launched, cancelled, closed                                                                                                                                                                                                                                                                                                         |
| Where "seen" lives                                | `seenFailedRuns`, a per-browser localStorage preference (`services/preferences.ts`, `preferencesStore`)                                                                                                                                                                                                                                    |

## 3. Files changed

| File                                         | Status                      | Change                                                                                                                                        |
| -------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/domain/rules/failureResolution.ts`      | new                         | `isFailedRun`, `failureWork`, `failureResolution`, `isUnresolvedFailure`                                                                      |
| `src/domain/rules/employeeActivity.ts`       | new                         | `ACTIVITY_PRECEDENCE`, `ActivityReason`, `ExecutionTruth`, `FailureStatus`, `EmployeeActivity`, `deriveWorkforceActivity`, `employeeActivity` |
| `src/domain/rules/failureResolution.test.ts` | new                         | 13 tests                                                                                                                                      |
| `src/domain/rules/employeeActivity.test.ts`  | new                         | 54 tests                                                                                                                                      |
| `src/app/attention.ts`                       | edited (untracked since R4) | `isUnresolvedFailure` now comes from the domain (re-exported); `deriveAttention` reads `plans` and `meetings` too                             |
| `src/app/useAttention.ts`                    | edited (untracked since R4) | also selects `plans` and `meetings` for the above                                                                                             |
| `src/app/attention.test.ts`                  | edited (untracked since R4) | adapted to the new signature; 1 new test                                                                                                      |
| `docs/PHASE_R7_1_REPORT.md`                  | new                         | this report                                                                                                                                   |

## 4. Domain model

`deriveWorkforceActivity({ state, runs, seenFailedRuns, now })` returns, for every employee in the
workspace, an `EmployeeActivity`:

- `primary`: one of `failed`, `waiting_for_approval`, `blocked`, `running`, `suspended`, `in_meeting`,
  `assigned`, `available`.
- `reasons`: every applicable reason, in precedence order, each with the ids of the records behind it
  (run, approval, execution, task, plan, assignment, meeting; only ids that exist). Kinds: `failed`,
  `waiting_for_approval`, `blocked` (`source: 'task' | 'assignment'`), `running`, `run_waiting`,
  `suspended`, `in_meeting`, `assigned`, `waiting_on_dependencies`, `queued`.
- `execution`: `executing` (run preparing or running), `waiting_for_approval` (a run exists, paused), or
  `none`. **Only `executing` justifies a working animation**; R7.2 needs nothing else to decide it.
- `failures`: every failed or timed-out run of theirs, newest first, with `resolution` (or null),
  `seen`, and `attention` (= unresolved and unseen).

`employeeActivity(employeeId, sources)` is the same rule for one person. The rule is pure: `now` and
the seen set are inputs; it reads no clock, storage or store, and changes none of its inputs (tested).

Three reason kinds exist beyond the primary states, so that no condition is lost or mislabelled:

- `waiting_on_dependencies`: an assignment waiting for earlier work. **Not blocked** (decision A).
- `queued`: an open `todo` task (assigned but not started); the primary stays `available`, as today's
  card says "Not started yet".
- `run_waiting`: a run in `waiting_for_approval` with no pending, unexpired request of its own (decided,
  about to resume or end). Not an approval (decision C); `execution` still says `waiting_for_approval`.

## 5. Precedence (decision A)

`ACTIVITY_PRECEDENCE`: failed (unresolved **and unseen**) → waiting for approval (pending and not past
`expiresAt`) → blocked → running → suspended → in meeting → assigned → available.

- A seen but unresolved failure stays a `failed` reason with `seen: true`; it no longer sets the primary.
- **Suspended + running:** running wins by the approved order, the `suspended` reason is kept, and
  `execution` is `executing`: suspension is an access state, never proof that execution stopped.
- Running + blocked task: blocked is primary, `execution` still reports the real run.

## 6. Failure resolution (decision B)

A failed or timed-out run is resolved, and only then, when a record says so:

| Resolution                         | Record                                                                               |
| ---------------------------------- | ------------------------------------------------------------------------------------ |
| `continued`                        | a run with `continuesRunId` = this run (any run, as before)                          |
| `plan_cancelled`, `plan_closed`    | its assignment's plan status                                                         |
| `reassigned`                       | the assignment's owner, or its task's assignee, is now a different existing employee |
| `task_completed`, `task_cancelled` | its assignment's task status                                                         |
| `meeting_ended`                    | a meeting-preparation run's meeting is completed or cancelled                        |

Conservative where history is incomplete: a missing plan, assignment or task, or an **unassigned** task,
never resolves a failure. A one-off run with no link is resolved only by a continuation. Nothing is
written: the run, its error, steps, deliverable and links are unchanged (tested).

**One interpretation to confirm.** `meeting_ended` treats the meeting as a meeting-preparation run's
"associated work" (completed or cancelled), per "unless another authoritative resolution record exists".
It is a single branch in `failureResolution` if you would rather keep those to continuation only.

## 7. Approval association (decision C)

- The approval record decides: only `pending` creates a `waiting_for_approval` reason; approved,
  rejected, cancelled, stale and expired never do, whatever the run says.
- An approval with no run is represented (its `runId` is null).
- It is tied to a run only when the execution's `requestId` names a run that exists **and** belongs to
  the same employee; otherwise `runId` is null. Approvals whose requester is not a current employee are
  not attributed to anyone.
- **Expiry:** a request still `pending` but past `expiresAt` is reported with `expired: true` and does
  not count as waiting. This uses the existing `isExpired` rule (the one that already refuses such a
  decision); no timer and no second expiry mechanism. The stale interval that remains is in Needs you,
  which still lists such a request until the 60 s sweep records it as expired (R7.3, §13).

## 8. Seen versus resolved (decision D)

Unchanged storage: the per-browser `seenFailedRuns` preference, passed in as an input. Seen changes only
`seen` and `attention` (tested: everything else is identical); it never resolves or deletes anything.

## 9. Consumer integration

Only the failure rule is integrated, so that it exists once:

- `deriveAttention` (Needs you, and the attention list on the employee card) now uses the domain
  `isUnresolvedFailure`. See §12 for the visible effect.

Not migrated (deferred, unchanged): `deriveEmployeeStatus`, `deriveAgentPresence`, `hasBlockedAssignment`,
`employeeNow`, `displayStatus`, `buildOfficeViewModel`, People, the inspector, Dashboard counts,
`EmployeeStatus`, New work's people list, `EmployeeSprite`. They still show "working" for a task in
progress without a run; R7.2 and R7.3 move them to `deriveWorkforceActivity`.

## 10. Tests

| File                        | Tests     | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `employeeActivity.test.ts`  | 54        | every primary state; every pair of states (21 pairs) for precedence and kept reasons; the seven named pairs; approvals (with run, without run, approved/rejected/cancelled/stale/expired, past expiry before the sweep, wrong-employee run, unknown requester, missing execution); execution truth (in_progress/in_review without run, preparing/running, waiting, failed/cancelled/timed_out/completed/interrupted, another employee's run); blocked vs waiting on dependencies; seen vs resolved; determinism, reload, input order, purity |
| `failureResolution.test.ts` | 13        | scenarios 1–9 of the brief, meeting preparation, `failureWork`, no record changed                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `attention.test.ts`         | 7 (1 new) | Needs you drops failures resolved by task, plan or reassignment; keeps them with missing history; seen still hides, without resolving                                                                                                                                                                                                                                                                                                                                                                                                        |

Modified existing tests: `attention.test.ts` only, because `isUnresolvedFailure` now takes the records
it needs (`(run, state, runs)` instead of `(run, runs)`) and `deriveAttention` reads plans and meetings.
No assertion was weakened; the existing continuation and seen assertions are unchanged.

## 11. Results

| Check                                                                                                          | Result                                                                                    |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Unit suite                                                                                                     | 106 files (103 passed, 3 skipped); **1,335 passed, 6 skipped, 0 failed** (was 1,267: +68) |
| Typecheck, lint, format check, production build                                                                | all exit 0                                                                                |
| Browser: `hud`, `profile`, `phase-2-6`, `phase-2-7` (Needs you, card attention, runs, failures, office states) | 37, 43, 31, 30 passed; 0 failed, 0 skipped, 0 errors                                      |
| Full browser suite                                                                                             | not run for R7.1 (no UI changed apart from §12); planned at R7.2                          |

## 12. Behaviour change (visible)

**Needs you, and the employee card's attention list, no longer list a failed run once its work is
resolved by a record:** its task done or cancelled, its assignment or task reassigned, its plan cancelled
or closed, or (meeting preparation) its meeting completed or cancelled. The "Needs you" badge count drops
accordingly. The run itself, its failure details and its history are unchanged and still open from Runs.
Before R7.1 such a failure stayed listed until the founder marked it seen or continued it.

No other visible behaviour changed.

## 13. Performance

`scratchpad/r7/bench.mjs` (synthetic but realistic records: run mix of completed, failed, cancelled,
timed-out and three running; tasks in every status; launched two-step plans; six approvals; one meeting).
Median of 7 × 200 calls, microseconds per derivation, Node 24, this machine:

| Employees / runs / tasks / plans | Office view model today | Activity rule (first version) | Activity rule (final) |
| -------------------------------- | ----------------------- | ----------------------------- | --------------------- |
| 5 / 50 / 30 / 5                  | 21                      | 32                            | 25                    |
| 5 / 300 / 200 / 20               | 90                      | 339                           | 175                   |
| 20 / 300 / 500 / 50              | 240                     | 484                           | 263                   |
| 50 / 300 / 1,000 / 100           | 771                     | 727                           | 348                   |

The first version scanned all runs once per failed run (continuations) and once per assignment
(`assignmentStatus`). The final version groups them once per derivation (only runs with a
`continuesRunId`; runs by plan), built from the inputs every time, so nothing can drift from the
records, and uses code-unit string comparison (also locale-independent, so the order is the same on every
machine). The rule is not yet called by the office (R7.2), so app cost is unchanged apart from Needs you,
whose failure check now also reads plan, task and meeting records (constant time per failed run).
Run retention is capped at 300 (`RUN_LIMITS.kept`), so the runs column is the realistic maximum.

## 14. Known limitations

- Needs you still lists a pending request up to ~60 s past `expiresAt` (until the sweep), while the
  activity rule already treats it as no longer waiting. Aligning Needs you is R7.3 (consumer migration).
- `run_waiting` (a decided request whose run has not resumed yet) has no primary state of its own; the
  primary follows the other reasons and `execution` says the run is paused. Normally brief (the runtime
  resumes on the next workspace change); visible handling is R7.2.
- "Seen" remains per browser (decision D): another browser or device does not share it.
- Failures pruned with old runs (over 300) disappear with them; R7.1 does not change retention.
- `meeting_ended` is an interpretation to confirm (§6).

## 15. Deferred to R7.2 / R7.3

- R7.2: `buildOfficeViewModel` and `EmployeeSprite` from `deriveWorkforceActivity` (typing only for
  `execution.kind === 'executing'`, assigned tag, failed separate from blocked, meeting below approval
  and failure); update the tests and browser checks that assert the old "working" semantics, with reasons.
- R7.3: `displayStatus`, `employeeNow`, People, inspector, Dashboard counts, `EmployeeStatus`, New work's
  list and Needs-you approval expiry on the same rule.

## 16. Git status

`master` at `0a8daed`; nothing staged; no stash, branch or tag. Before: 132 changed paths. After: 137; the 5 new are the four domain files above and this report (all untracked). `attention.ts`, `useAttention.ts` and
`attention.test.ts` were already untracked (R4), so they do not add paths. No other file changed.

## 17. Acceptance and invariant-to-test mapping

| #   | Criterion                                                      | Status | Proven by                                                                                                                                       |
| --- | -------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | One pure domain rule determines primary activity               | PASS   | `deriveWorkforceActivity`; "reads nothing but its inputs and changes none of them"                                                              |
| 2   | Approved precedence                                            | PASS   | "has the approved precedence"; "every state outranks every state below it" (21 pairs)                                                           |
| 3   | Secondary reasons preserved                                    | PASS   | same pair test ("keeps both"); the seven named pair tests; "reasons come in precedence order"                                                   |
| 4   | Execution never inferred from task status                      | PASS   | "a task in_progress/in_review with no run is assigned, not executing"; "a … run is not execution"; "another employee’s run is never attributed" |
| 5   | Approval records work without a run                            | PASS   | "a pending request with no run at all is still waiting"; "a … request is not waiting, even while its run still says waiting" (5 statuses)       |
| 6   | Failure resolution reflects task, assignment and plan outcomes | PASS   | failureResolution 3–7; attention "R7.1: a failure leaves the list…"                                                                             |
| 7   | Seen and resolved stay separate                                | PASS   | "10. seen but not resolved"; "11. resolved but not seen"; "seen changes only seen and attention"                                                |
| 8   | Historical failed runs preserved                               | PASS   | "resolving changes no record"; "lists every failed run of theirs" (resolved ones included)                                                      |
| 9   | Runtime and persistence boundaries intact                      | PASS   | no runtime, store, persistence or schema file changed (§3, §16)                                                                                 |
| 10  | Unit tests cover every state and precedence pair               | PASS   | §10                                                                                                                                             |
| 11  | Relevant regression tests pass                                 | PASS   | §11                                                                                                                                             |
| 12  | No unexplained performance regression                          | PASS   | §13 (rule not yet in the render path; Needs-you check constant per failure)                                                                     |
| 13  | No unapproved schema or architecture change                    | PASS   | §3, §16                                                                                                                                         |

Missing history (brief §4.9) and blocked vs waiting (decision A) are covered by "9. missing or
incomplete history never resolves a failure", "a failure with missing history is kept", and "an
assignment waiting for earlier work is waiting, not blocked".
