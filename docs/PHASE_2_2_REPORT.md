# Phase 2.2 Report — Reliable Multi-Tab Agent Runtime

**Status:** implemented and verified in two real Chrome tabs; awaiting founder review. Not production-ready for an unattended, multi-user deployment (section 12).

## 1. What already existed before this session's changes

An earlier, undocumented Phase 2.2 attempt was found in the working tree (files dated after the Phase 2.1 report). It was audited before anything was changed:

| Area         | Found                                                                                                                                                              | Verdict                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Ownership    | `runtime/coordination.ts` (interface + in-process hub for tests), `app/agentCoordination.ts` (Web Locks, one exclusive lock per employee)                          | Sound; kept                                                                                |
| Signals      | `services/tabChannel.ts` — `BroadcastChannel` with two messages: `saved` and `cancel`                                                                              | Sound; kept                                                                                |
| Sync         | `workspaceLifecycle.syncFromDisk` (adopt newer disk copy only when this tab has nothing unsaved; never adopt data failing `restoreWorkspace` or needing migration) | Sound; kept                                                                                |
| Conflicts    | Autosaver `onConflict` → run-only rebase; "keep this version" refuses to undo another tab's agent activity                                                         | Kept; **per-run CAS added** (section 3)                                                    |
| Runtime      | `start`, continuation, `cancel`, `retryAction`, `recover` under the employee's lock; lost-tab runs closed as `interrupted`; forwarded cancel                       | Kept; **4 fixes** (section 2)                                                              |
| UI           | "In another tab" badge on run cards; toast on a forwarded cancel                                                                                                   | Kept                                                                                       |
| Tests        | 10 multi-tab unit tests; a two-tab CDP script                                                                                                                      | Unit tests passed; **the browser script had never completed** (it hung on its first crash) |
| Out of scope | An OpenAI-compatible provider + "Model connections" settings and server routes                                                                                     | **Kept by founder decision**, recorded as an exception to the scope boundary               |

Baseline: typecheck passed; 916 unit tests passed (they must be run from PowerShell — from Git Bash a lower-case drive letter loads Vitest twice and every file fails, which is an environment artefact); lint and Prettier failed on the browser script.

## 2. Concurrency problems discovered

Every path that can start, resume, retry, cancel or complete a run was traced: `start`; approval continuation (`observe → reconcile → resume → loop`); take-over of a lost tab (`whenFree → reconcile`); `cancel` (own abort, locked cancel, forwarded request); `retryAction`; `recover`; completion through `finish` inside the owner's loop. All mutating paths already ran under the employee's lock. The problems were at the edges:

| #   | Problem                                                                                                                                                                                                             | Consequence                                                                                                              | Fix                                                                                                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| P1  | A decided waiting run was retried only on the next workspace change. If its lock was busy at the decision (another tab's short check) or the holder had to skip (unsaved changes, failing save), nothing retried it | Run stranded in `waiting_for_approval` until some unrelated change                                                       | A busy lock now queues a lock request (acted on when it frees); `agentRuntime.recheck()` runs on the minute sweep and on tab focus |
| P2  | The run-only rebase checked that a run's change was a valid transition from the disk copy, not that the disk copy was the one this tab last saw                                                                     | Without Web Locks (or with a bug), a stale tab could overwrite another tab's transcript of the same run                  | Per-run compare-and-swap: re-applied only if the disk copy equals this tab's last-seen copy                                        |
| P3  | **Found by the real two-tab test.** The provider request could be sent while the run's own save was still in flight; a crash then lost the run entirely                                                             | A billed model call with **no trace at all** (not even an `interrupted` run)                                             | **Write-ahead:** before every model call the owner waits until the run is on disk                                                  |
| P4  | Retrying the same failed action twice (one tab or two) recorded a second retry run                                                                                                                                  | No duplicate business action (the gateway is idempotent), but duplicate, confusing run history                           | One retry run per failed action; a repeat returns it (`repeated: true`, toast "Already retried")                                   |
| P5  | Runs live in the single workspace record                                                                                                                                                                            | While an agent writes, a human edit saved in another tab inside the same few milliseconds gets an explicit save conflict | **Documented, not changed** (founder decision); next step in 2.3                                                                   |

The originally reported issue — two tabs resuming the same waiting run — was already prevented by the lock; it was reproduced as a test (three tabs, repeated wake-ups) and in the browser (one resume, three model calls in all).

## 3. Architecture decisions

- **TD-87 — Web Locks, one per employee.** The browser releases a crashed or closed tab's locks, so take-over needs no leases, heartbeats or clocks. A per-employee (not per-run) lock also keeps "one active run per employee" across tabs. `BroadcastChannel` carries signals, never data: the disk copy and the lock decide.
- **TD-88 — A lost run is closed, never replayed.** See section 7.
- **TD-89 — Run-only rebase with per-run CAS; runs stay in the workspace record.** Smallest change that keeps every existing conflict protection: anything that is not a run still goes to the founder's explicit choice.
- **TD-90 — One retry run per failed action.**
- **Write-ahead** before each model call (in TD-88's spirit; ARCHITECTURE "Multi-tab agent coordination").
- **Fallbacks.** No Web Locks → tab-local locks: one tab fully correct; across tabs revision CAS and per-run CAS refuse stale writes, but two tabs could each make one model call for the same decision. No `BroadcastChannel` → catch-up on focus/visibility and every 4 s while visible; cancels cannot be forwarded (the user is told the run is in another tab).

No new dependency was added.

## 4. Files changed in this session

| File                                                                                        | Change                                                                                                                                                  |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/runtime/runtime.ts`                                                                    | Busy lock → queued watcher; `recheck()`; write-ahead before each model call; one retry run per action (`repeated`)                                      |
| `src/commands/workspaceLifecycle.ts`                                                        | Per-run compare-and-swap in the run-only rebase (`sameRun`, structural equality)                                                                        |
| `src/app/agentRuntime.ts`, `src/app/agentCoordination.ts`                                   | `recheck()` on the minute sweep and after each catch-up                                                                                                 |
| `src/features/agents/RunCard.tsx`                                                           | "Already retried" feedback                                                                                                                              |
| `src/commands/multiTab.test.ts`                                                             | +11 tests; per-tab retry delays in the harness                                                                                                          |
| `scripts/browser/phase-2-2.mjs`                                                             | Crash no longer hangs; outage (503) and late-tab scenarios; write-ahead and no-replay checks; badge screenshots at 4 widths and both themes; lint fixes |
| `docs/ARCHITECTURE.md`, `TECHNICAL_DECISIONS.md` (TD-87–90, R12), `ROADMAP.md`, this report | Documentation                                                                                                                                           |

The earlier attempt's files (section 1) are part of this phase's diff as well.

## 5. Tests

**Unit/integration: 927 passed, 4 skipped (the opt-in live Gemini test)** — 916 before, 11 new. Multi-tab tests run several "tabs", each with its own workspace, lifecycle, autosaver, commands and runtime, over one shared storage and lock hub. Each fix was mutation-checked: removing it makes its test fail.

| Scenario (brief §5)                           | Expected state                                                                                                                                  | Unit test         | Browser                 |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ----------------------- |
| 1. Two tabs resume one waiting run            | One resume, one extra model call                                                                                                                | ✔ (3 tabs)        | ✔                       |
| 2. Two tabs start one employee                | One run, one `run_conflict`                                                                                                                     | ✔                 | ✔                       |
| 3. Owner closes during provider request       | Run `failed/interrupted`, never re-run; saved actions stand                                                                                     | ✔                 | ✔ (real renderer crash) |
| 4. Owner closes after response, before saving | Run on disk (write-ahead) and closed `interrupted`; action recorded with its step or not at all; call not replayed                              | ✔ write-ahead     | ✔                       |
| 5. Second tab opens mid-run                   | New tab leaves the live run alone, shows "In another tab", sees the end                                                                         | ✔                 | ✔                       |
| 6. Approval from another tab                  | Resumed by exactly one tab                                                                                                                      | ✔                 | ✔                       |
| 7. Cancel from another tab                    | Forwarded to the owner (or done under the lock if waiting); all tabs show `cancelled`; withdrawn approval can never apply                       | ✔ (both)          | ✔ (both)                |
| 8. Stale tab persists an older run            | Save refused (`conflict`), disk keeps the newer run                                                                                             | ✔ per-run CAS     | —                       |
| 9. Provider service unreachable               | Visible "Provider busy" retries in the owner; other tab sees them, cannot start a 2nd run; completes once, or fails once and frees the employee | ✔ (both outcomes) | ✔ (503 upstream)        |
| 10. Repeated resume events                    | One model call                                                                                                                                  | ✔                 | ✔                       |
| 11. Same decision received / made twice       | Refused once caught up; from a stale tab the save is refused and nothing is resumed twice                                                       | ✔ (both)          | —                       |
| 12. Tab crashes, another takes over           | Lock released by the browser; run closed; employee free for any tab                                                                             | ✔                 | ✔                       |

Also covered: lock busy at decision time → resumed when it frees; skipped resume → picked up by `recheck`; retry isolation across tabs (one retry run, distinct from the original, one execution); permissions revoked in another tab enforced on resume.

## 6. Two-tab browser evidence

`scripts/browser/phase-2-2.mjs`: two (at one point three) real tabs of one headless Chrome profile — shared IndexedDB, Web Locks and `BroadcastChannel` — the real Vite proxy and provider service (isolated temporary credential and connection files; no real key loaded), and a scripted model on 127.0.0.1:8899 reached through a model connection. **23 of 23 checks pass** ([checks.txt](screenshots/phase-2.2/checks.txt); corrected in Phase 2.3 — this report first said 26, a miscount of the same run), including no failed save, no console errors and no horizontal overflow.

## 7. Crash recovery — and what happens when a model call succeeds but its answer is lost

Verified with real renderer crashes (`Page.crash`):

- **During a call:** the other tab's queued lock request is granted when the browser releases the crashed tab's lock; it re-reads the run, finds it `running` with no owner, and closes it as `failed` / `interrupted`. The provider was not called again (2 requests in all).
- **Right after the model answered (crash fired the moment the response was sent):** outcome `failed / interrupted`, 0 tasks, 0 executions, 1 model request.

**The guarantee, stated precisely.** Model calls are **at most once per run step, not exactly once**. When a call succeeds at the provider and the tab dies before saving the answer:

1. The provider has done (and may bill) the work; its answer is lost. Its tokens are **not** in the run's usage.
2. Because of write-ahead, the run _is_ on disk as `running` with its transcript up to the call. Another tab (or the next start-up) closes it as `interrupted`, with a message saying actions already submitted keep their recorded outcomes.
3. **No business action from that answer happened.** Actions are applied in memory and saved in the same atomic write as the run step that records them; if that write did not land, neither did the action. If it did land, both are on disk and the run shows it.
4. The call is **never replayed** automatically (replaying could repeat actions). The founder can start a new run or retry a failed action, which goes through every check again.

## 8. Permission and approval regression

- **Phase 2.1 browser scenario re-run: 25 of 25 pass** (real app path with a scripted Gemini via `PROJECT_HQ_GEMINI_BASE`): v5→v6 upgrade with backup, write-only key, approval resume, reload resume, reload mid-call → interrupted, expiry, revoked permissions (reads refused, proposal denied, model told only "not available"), missing key, key absent from every browser store and export.
- All existing permission, approval, expiry, idempotency and gateway unit tests pass unchanged.
- Cross-tab: a permission removed in tab B applies to tab A's next read and proposal (browser); access suspended in another tab stops a resumed run at its identity check (unit).
- No coordination path writes business data: locks and messages only decide _who_ acts; every action still goes through the Phase 1.8 gateway, re-authorized at the time it is applied.
- The live Gemini test remains opt-in (`PROJECT_HQ_LIVE_TESTS=1 npm run test:live`) and was **not** run (no quota used).

## 9. Typecheck, lint, formatting, build

| Check                                                                         | Result                                                                          |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `npm run typecheck`                                                           | pass                                                                            |
| `npm run lint`                                                                | pass                                                                            |
| `npm run format:check`                                                        | pass                                                                            |
| `npm test` (PowerShell)                                                       | 927 passed, 4 skipped                                                           |
| `npm run build`                                                               | pass (bundle sizes unchanged in kind; the Phaser chunk warning is pre-existing) |
| Responsive + themes (`pages.mjs`: 11 routes × 1440/1280/768/390 × dark/light) | 88 screens, no horizontal overflow, 0 console errors                            |

## 10. Screenshots

In [`screenshots/phase-2.2/`](screenshots/phase-2.2/):

- `run-in-another-tab-{1440,1280,768,390}.png`, `run-in-another-tab-1280-light.png` — the subtle "In another tab" badge next to the run's status, with Stop still available (it is forwarded).
- `provider-retry-in-another-tab-1280.png` — a run riding out a provider outage, seen from the other tab.
- `connections-1280.png` — the model connection used by the test.

Observed but left alone (pre-existing, not redesigned): "Show 0 steps" sits close to Stop on a fresh run; a run executing elsewhere shows "0 ms working" until its segment ends.

## 11. Remaining limitations

1. **Runs share the workspace record** (P5). A human edit in another tab within milliseconds of an agent's save produces an explicit conflict prompt. Safe, never silent; occasionally noisy. Fix: a run object store with per-run versions (2.3).
2. **Model calls are not exactly-once** (section 7): a lost answer costs tokens that are not recorded.
3. **Fallback browsers** without Web Locks: two tabs can each make one model call for the same decision; stale writes are still refused.
4. **Without `BroadcastChannel`** a cancel from a non-owner tab cannot be forwarded; that tab catches up on focus or every 4 s.
5. **A frozen owner tab** (OS sleep, a debugger pause) keeps its lock; other tabs wait. The run's working-time limit applies once it resumes. Web Locks have no forced take-over by design (stealing would allow two owners).
6. **A founder who approves in a stale tab** (one that missed the save announcement) gets a save conflict in that tab; nothing applies twice, but the founder must choose (reload is the right choice; "keep this version" refuses if it would undo agent history).
7. **Duplicate retry runs** recorded before this phase are left as they are.
8. **Scope exception:** the OpenAI-compatible provider and model connections were kept (founder decision); they are tested but were not part of this phase's review brief.

## 12. Honest assessment

**For its intended deployment — one founder, one machine, any number of tabs — Phase 2.2 meets the acceptance criterion as verified:** in real two- and three-tab runs no run was executed by two tabs, none was corrupted, crashes never stranded a run, and recovery never repeated a business action. Each fix has a test that fails without it.

**It is not "production-ready" in the broader sense**, and should not be called that: model calls are at-most-once, not exactly-once; runs still share the workspace record (limitation 1); fallback browsers get weaker guarantees; and the system remains a single-user, local-first app with no backend, authentication or server-side audit. The browser evidence also relies on a scripted model; the real Gemini path was re-verified only up to the provider service (the live test was deliberately not run).
