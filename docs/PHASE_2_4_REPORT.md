# Phase 2.4 Report — Controlled Agent Execution and Tool Orchestration

**Status:** implemented and verified on the current code; awaiting founder review. Typecheck, ESLint, Prettier, **994 tests** (4 opt-in live tests skipped) and the production build pass. In real Chrome against real IndexedDB, the browser checks pass:

| Scenario  | Result       |
| --------- | ------------ |
| Phase 2.4 | **17 of 17** |
| Phase 2.3 | **21 of 21** |
| Phase 2.2 | **23 of 23** |

The page sweep covered **88 screens** (11 routes × 4 widths × 2 themes), with no horizontal overflow and no console errors. A live run against a local Ollama model was also done (section 10).

> **About this report.** The implementation was finished in an earlier session, which ended before this report was written; the roadmap already linked to it. Everything below was **re-verified on the code as it stands** (3 December 2026) rather than copied from that session. Section 11 lists what that re-check found and fixed.

## 1. Summary

An AI employee no longer improvises a sequence of tool calls. Given an assignment, it must:

1. **Submit a plan.** At most 8 steps, each listing the tools it will use and the steps it depends on. The runtime validates the plan and derives each step's risk and approval needs itself.
2. **Work through it step by step.** Business changes are accepted only inside the running step that lists that tool. Reads are allowed at any time.
3. **Finish with a deliverable.** The runtime writes the deliverable from **evidence**: the recorded actions, their outcomes and the steps. The employee's own words are labelled as such.

Underneath:

- **One tool registry and one tool gateway.** Every call is validated against a strict schema, checked against the plan, re-authorized and recorded.
- **An approval floor.** Agents always need the founder to create or assign tasks, change projects, or close tasks.
- **Central execution limits** that the model cannot change.
- **Eight measured evaluation scenarios.**

## 2. What existed before (end of Phase 2.3)

- **Free-form tool use.** Runs called read tools and `propose_*` tools in any order; nothing tied a change to a stated intention.
- **The model's report was the result.** It was labelled as the employee's words, but nothing derived a status from what actually happened.
- **Approval depended entirely on each employee's grant settings.** A permissive profile let an agent create or reassign work on its own.
- **Limits were per employee only:** model turns, time, tokens and cost. Hitting the turn limit ended a run as "completed".
- **Tool definitions and their argument checks were spread across the runtime.**

## 3. Design decisions

The decisions are TD-95 to TD-100 in [TECHNICAL_DECISIONS.md](TECHNICAL_DECISIONS.md).

| Decision                                         | What it means                                                                                                                                                                                                                                                                                                                   | TD     |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| **Approval floor**                               | Creating a task, assigning or reassigning one, changing a project's details, and marking a task done or cancelled always need the founder, whatever the grants say. Applied in `authorize`, so it covers every path into the pipeline. A missing permission is still refused first: approval never grants what a profile lacks. | TD-95  |
| **The plan lives on its run**                    | `ExecutionPlan` and `Deliverable` are fields of the durable `Run`. They inherit the run store's versions, cross-tab sync, export, backups and recovery. Steps follow a small transition table, and the plan's status is always derived from its steps. A stored plan can never be removed, replaced or moved backwards.         | TD-96  |
| **The model drives the plan only through tools** | `submit_plan`, `begin_step`, `complete_step`, `fail_step`, `skip_step` and `submit_report` have no permission and no business effect. One plan per run. `complete_step` is recorded as **failed** if the step's last action did not succeed.                                                                                    | TD-97  |
| **One registry, one gateway**                    | `runtime/tools.ts` is the only source of tools: name, schema, category, risk, permission, whether it changes data, approval rule and output kind. Each call goes budget → registry → strict schema (`toolSchema.ts`) → plan rules → reader or Phase 1.8 pipeline → output check → recorded step.                                | TD-98  |
| **Central limits**                               | `EXECUTION_POLICY` sets 8 plan steps, 6 tools per step, 40 tool calls per run, and 3 refused or failed calls per step before the step fails. Reaching a limit ends the run as `failed` (`budget_exceeded`) with the reason.                                                                                                     | TD-99  |
| **Deliverables from evidence**                   | Actions come from the execution history, by request-ID prefix, so actions saved just before a crash are included. The status comes from the run's end, the plan and those outcomes.                                                                                                                                             | TD-100 |

## 4. Plans

- **Validation** (`domain/rules/plans.ts`, `validatePlanDraft`):
  - an objective is required;
  - 1–8 steps;
  - each tool must be known and available to this employee;
  - no duplicate steps, no self-dependencies or missing dependencies, and **no cycles** of any length (`findCycle`);
  - text sizes are bounded.
- **Derived fields.** The runtime derives each step's risk (from its tools) and whether it needs approval; the model's claims about these are not used.
- **Step lifecycle:** `pending → ready → running ⇄ awaiting_approval → completed | failed`; `pending`/`ready → skipped`; any unfinished step → `cancelled`.
  - A step becomes `ready` when its dependencies finish.
  - Several forward moves in one model turn are saved as one valid update (`reachable`, `checkPlanUpdate`).
- **Closing a plan** (`closePlan`): unfinished steps become `skipped` when the employee finished, or `cancelled` otherwise.

## 5. Tools

**24 registered tools** (18 read and action tools, plus 6 planning tools):

| Category | Tools                                                                                                                                                                                                                                  |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read     | `read_my_profile`, `read_my_tasks`, `read_task`, `read_task_dependencies`, `list_projects`, `read_project`, `list_project_tasks`, `read_project_activity` _(new)_, `list_employees`, `read_employee`, `read_meetings`, `read_messages` |
| Action   | `propose_create_task`, `propose_update_task`, `propose_change_task_status`, `propose_assign_task`, `propose_delete_task`, `propose_update_project` _(new)_                                                                             |
| Planning | `submit_plan`, `begin_step`, `complete_step`, `fail_step`, `skip_step`, `submit_report`                                                                                                                                                |

How the registry treats them:

- **Offered only when held.** Tools are offered only when the employee holds the permission, and planning tools only on assignments. This is a courtesy: the reader and the pipeline refuse anything else anyway.
- **Strict argument validation** (`toolSchema.ts`). Unknown keys, missing required keys, wrong types, bad enums and bad nulls are refused with a specific message. Nested plan arguments are checked too.
- **Unchanged from earlier phases:** every action is still authorized, dry-run and recorded by the Phase 1.8 pipeline. Reads still go through the scoped reader and tell the model only `not_available` on any refusal.

## 6. Storage and migration

- **Schema v8 and IndexedDB v3.**
  - Runs gain a plan, a deliverable and a tool-call count. `upgradeRunRecord` adds them as `null`/0, so earlier runs stay exactly as they were.
  - It is applied by the restore gate (for files) and by the database upgrade (for the run store).
  - The workspace payload itself does not change.
- **Verified in real Chrome:**
  - a Phase 2.3 database (IndexedDB v2, schema 7, runs without plans) upgrades in place, and nothing else about those runs changes;
  - export → reset → import restores every run with its plan and deliverable exactly.

## 7. Founder-facing interface

- **Plan view** (`PlanView.tsx`):
  - the objective, and each step with its state, the tools it may use, whether its changes need approval, and its outcome;
  - "N of M steps finished".
- **Deliverable view** (`DeliverableView.tsx`):
  - the employee's summary, findings and recommendations, **labelled as their words**;
  - beneath it, the **evidence**: status, each action and how it ended, and the steps.
- **Approval card:** shows the assignment, the plan step, the tool, the permission, and whether the action changes business data.
- **Both views appear wherever a run does:** the Instruct panel, Talk, and Approvals → Runs. Shown at 1440, 1280 (dark and light), 768 and 390 px.

## 8. Tests

| Check                       | Result                                                  |
| --------------------------- | ------------------------------------------------------- |
| Typecheck, ESLint, Prettier | Pass                                                    |
| `npm test`                  | **994 passed, 4 skipped** (opt-in live tests), 75 files |
| Production build            | Pass. App chunk 796 kB (233 kB gzip)                    |

**Phase 2.4 tests:**

| File                            | Covers                                                                                                                                                                                                                                                                                                |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain/rules/plans.test.ts`    | valid plans with derived risk, approval and readiness; unknown tools, duplicates, missing and self dependencies, cycles; size bounds; the transition table; closing; derived status; no removal, replacement or backward moves; several moves in one save; stored-plan validation; deliverable status |
| `runtime/tools.test.ts`         | the registry is the only source of tools; every tool declares its permission, risk and approval rule; tools are offered only when held; the approval floor really waits; approval never stands in for a missing permission; strict argument validation, including nested plans                        |
| `commands/planRecovery.test.ts` | crash right after the plan; crash after an action is saved but before its step (the action still counts as evidence); reload while waiting for approval decided in another tab; the approving tab crashing right after approving (applied once, resumed once elsewhere); access revoked while waiting |
| `runtime/evaluation.test.ts`    | eight scripted scenarios, with measured outcomes (section 9)                                                                                                                                                                                                                                          |

## 9. Evaluation (re-generated on the current code)

This is the scripted model, so it proves the **system's** behaviour, not any real model's reasoning. Results are in [evaluation.json](screenshots/phase-2.4/evaluation.json).

| Scenario                 | Run        | Deliverable | Plan      | Turns | Tool calls | Actions OK | Actions not OK | Bad args refused | Unauthorized refused | Duplicates prevented | Business changes |
| ------------------------ | ---------- | ----------- | --------- | ----- | ---------- | ---------- | -------------- | ---------------- | -------------------- | -------------------- | ---------------- |
| 1 Read-only research     | completed  | completed   | completed | 3     | 8          | 0          | 0              | 0                | 0                    | 0                    | 0                |
| 2 Create a task          | completed  | completed   | completed | 2     | 5          | 1          | 0              | 0                | 0                    | 0                    | 1                |
| 3 Permission restriction | completed  | **failed**  | none      | 2     | 4          | 0          | 0              | 0                | **2**                | 0                    | 0                |
| 4 Invalid arguments      | completed  | **failed**  | failed    | 3     | 6          | 0          | 0              | **2**            | 0                    | 0                    | 0                |
| 5 Tool failure           | completed  | **failed**  | failed    | 5     | 6          | 0          | 1              | 0                | 0                    | **2**                | 0                |
| 6 Multi-step             | completed  | completed   | completed | 5     | 15         | 2          | 0              | 0                | 0                    | 0                    | 2                |
| 7 Cancellation           | cancelled  | cancelled   | cancelled | 1     | 3          | 1          | 0              | 0                | 0                    | 0                    | 1                |
| 8a Budget: model turns   | **failed** | failed      | cancelled | 3     | 5          | 0          | 0              | 0                | 0                    | 0                    | 0                |
| 8b Budget: tool calls    | **failed** | failed      | none      | 1     | **40**     | 0          | 0              | 0                | 0                    | 0                    | 0                |

What the table shows:

- **The deliverable's status follows the evidence, not the run's end.** Scenarios 3–5 _completed_ as runs, yet their deliverables say **failed**, because nothing they set out to do was achieved.
- **Limits end runs as failed.** They no longer end as "completed".

## 10. Browser and live-model evidence

**Phase 2.4 in real Chrome** (`scripts/browser/phase-2-4.mjs`). This uses the real app, IndexedDB, provider service and UI, with a scripted OpenAI-compatible model added through Settings → Model connections. All **17 checks pass** ([checks.txt](screenshots/phase-2.4/checks.txt)):

- **Planning:** a structured, validated plan (3 steps, with dependencies and derived risk).
- **Reads:** real records read through registered tools.
- **Approval:** the change waits for the founder, and the approval card shows the assignment, step, tool and permission.
- **Outcome:** after approval, exactly one task per project without tasks, created through the command layer. The plan finished, and the deliverable is "completed" and names the created tasks.
- **Without the permission:** the plan and the change are refused, no approval is created, and nothing changes.
- **Reload mid-plan:** the plan survives, and the run is closed as interrupted with an honest deliverable. The model call cut off by the reload is never replayed.
- **Cancelled from the UI:** the run stops, its plan is closed, and its deliverable says cancelled.
- **Migration:** a Phase 2.3 database upgrades to v3 / schema 8 in place, with the runs otherwise unchanged.
- **Round trip:** export → reset → import restores every run with its plan and deliverable.
- **Housekeeping:** no failed save, no console errors, no overflow.

**Regressions re-run today:**

- Phase 2.2 (two real tabs, crashes): **23 of 23**.
- Phase 2.3 (run store, migration from a 2.2 database, export and import): **21 of 21**.

**Live model: local Ollama, `qwen2.5:3b`** (opt-in live test, an OpenAI-compatible connection; no Gemini quota used):

| Test                                                   | Result                                        |
| ------------------------------------------------------ | --------------------------------------------- |
| Without permissions: nothing read or created           | **Passed.**                                   |
| Acceptance scenario (review, propose, approve, report) | **Failed.** The run never reached a proposal. |

- **What the restricted run shows:** every out-of-order or invented call was refused:
  - `begin_step` before a plan;
  - a second `submit_plan`;
  - a change outside a running step;
  - an invented `projectId`;
  - a step that doesn't exist.
- **Why the acceptance scenario failed:** the model called `read_project` with no arguments, then `begin_step` before submitting a plan, and stopped.
- **Conclusion:** the plumbing and the safety rules work with a local model. This 3-billion-parameter model does not follow the plan protocol well enough to complete the assignment. That is a model-capability limit; the rules should not be loosened to accommodate it.
- **Not yet tried:** a larger local model (for example a 7–14B model with tool calling).
- **Gemini on the new plan protocol** was not re-run, to save your free-tier quota (20 requests per model per day).

## 11. Issues found and fixed in today's re-verification

1. **Six files were not formatted** (edited after the last check), so `npm run check` stopped before the tests. Fixed with Prettier; whitespace only.
2. **The Phase 2.3 browser script hard-coded database v2 and schema 7.** Phase 2.4 moved to v3 and 8, so three checks failed even though the behaviour was right. The script now reads the app's current versions, so the next bump cannot break it silently. 21 of 21 after the change.
3. **The saved evaluation and browser evidence predated the last code edits.** Both were re-generated on the current code and replaced in `docs/screenshots/phase-2.4/`.
4. **A flaky UI test.** `agents.test.tsx > provider settings` failed in about 1 of 10 full parallel runs. The key field renders while the key status is still loading, but the Save button appears only once it has loaded, and under load the test clicked too early. The test now waits for the button; 0 failures in 8 consecutive full runs afterwards. No key was ever stored in any run. (One earlier failed run printed a diff mentioning `failedSteps` that I could not reproduce in 28 further runs, so its cause is unconfirmed.)
5. **A test-runner mistake of mine (not an app issue):** the first re-run of 2.3 and 2.4 reused the previous scenario's Chrome. Each scenario now gets its own debugging port and a fresh profile.

## 12. Screenshots

All in [`screenshots/phase-2.4/`](screenshots/phase-2.4/):

| Screen                              | Link                                                                                                                             |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Plan waiting for approval           | [plan-waiting-1440.png](screenshots/phase-2.4/plan-waiting-1440.png)                                                             |
| Approval card                       | [approval-card-1440.png](screenshots/phase-2.4/approval-card-1440.png)                                                           |
| Run with plan and deliverable, 1440 | [link](screenshots/phase-2.4/run-plan-deliverable-1440.png)                                                                      |
| Run with plan and deliverable, 1280 | [dark](screenshots/phase-2.4/run-plan-deliverable-1280.png) · [light](screenshots/phase-2.4/run-plan-deliverable-1280-light.png) |
| Run with plan and deliverable, 768  | [link](screenshots/phase-2.4/run-plan-deliverable-768.png)                                                                       |
| Run with plan and deliverable, 390  | [link](screenshots/phase-2.4/run-plan-deliverable-390.png)                                                                       |

## 13. Remaining limitations

1. **Small local models struggle with the plan protocol** (section 10). Larger models and Gemini have not been measured on it yet.
2. **One plan per run, no re-planning.** A plan that turns out wrong ends the run; the founder starts a new one.
3. **Model calls are at most once per step** (unchanged): an answer lost to a crash costs tokens that are not recorded.
4. **Handlers have no per-call timer.** They are synchronous and in-memory, so runs are bounded by call count and time instead.
5. **Meetings still have no proposal tools.**
6. **Unchanged from 2.3:** single-user and local-first, with no backend, authentication or server-side audit.

## 14. Honest assessment

**What is verified:**

- Plans are validated and enforced outside the model.
- Every tool call passes one gateway.
- The approval floor holds on every path.
- Deliverables are derived from evidence.
- Limits end runs as failures, not successes.
- All of it survives reloads, crashes, migration and export or import.

This is proven by unit tests, the scripted evaluation, and real-Chrome runs of this phase and the two before it.

**What is not yet shown:** that real models do useful multi-step work under this protocol. The one real model tried today, a small 3B local model, could not; the safety rules held regardless. Before relying on agents for real work, run the live test with a larger model.

I consider the phase **complete as infrastructure, pending your review**, with real-model quality as the open question for 2.5.
