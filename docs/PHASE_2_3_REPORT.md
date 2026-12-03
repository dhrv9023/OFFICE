# Phase 2.3 Report — Independent Agent Run Persistence

**Status:** implemented and verified on real Chrome IndexedDB; awaiting founder review. Section 14 explains why it is not "production-ready" in the broad sense.

## 1. What existed before

- **Runs lived inside the single workspace record** (schema v6, `workspace.runs`, capped at 300) and were saved by the generic workspace autosaver together with every business entity, under one revision.
- **Phase 2.2 coordination** sat on top of that: per-employee Web Locks, `BroadcastChannel` signals, write-ahead before model calls, and — because any run write moved the shared revision — a "run-only rebase" that re-applied run changes after a save conflict, with a per-run compare-and-swap.
- **Consequence:** while an agent ran, every run update bumped the workspace revision, so a founder's edit in another tab could hit a save conflict merely because a run changed (Phase 2.2 limitation 1).

## 2. Architecture audit

| Question                              | Finding                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How runs were stored                  | One record (`workspace/current`) holding business data **and** runs; database version 1 (stores `workspace`, `backups`)                                                                                                                                                                                                           |
| Who reads/writes runs                 | Written only by `runRecorder.record` (lifecycle table, append-only steps, validation; called only by the runtime). Read by the runtime (`list`), Talk, the employee profile, Approvals → Runs, the Runs count                                                                                                                     |
| Migration and backup                  | Schema migrations, the pre-migration backup, decode and integrity all treated runs as part of the workspace; integrity checked each run's employee and pending executions                                                                                                                                                         |
| Web Locks / BroadcastChannel          | The lock holder synced the **workspace** before acting — which, incidentally, was also how it saw fresh runs; `saved` announcements covered runs only because they shared the record                                                                                                                                              |
| Export / restore                      | Runs rode inside `workspace` in exports and backups; import replaced them with the workspace                                                                                                                                                                                                                                      |
| Assumptions that break when separated | (1) "an action and the run step recording it are saved atomically" (one record); (2) lock-holder sync must now read runs explicitly; (3) every export, import, backup and recovery path would silently drop runs; (4) integrity of `pendingExecutionIds` across what become two stores; (5) UI and tests reading `workspace.runs` |

## 3. Store design

```
 IndexedDB "project-hq", database version 2
 ├─ workspace  { id: 'current', schemaVersion: 7, revision, workspace: business data }   ← autosaver (unchanged)
 ├─ runs       { ...Run, version }   indexes: employeeId · status · startedAt            ← run persister (new)
 └─ backups    { reason, payload: workspace record + runs }
```

- **Same database, new object store** (TD-91). IndexedDB transactions span stores of one database, which gives real atomicity where it matters: migration, import and reset replace the record and the run store in **one transaction** (`save(..., { replaceRuns })`); export and backups read both in **one transaction** (`loadAll`).
- **Per-run versions.** Each run record has a storage-owned `version`. `putRun(run, { expectedVersion })` is a compare-and-swap inside one transaction: `null` = must not exist; a mismatch is refused (`conflict`) and nothing is written.
- **Queries** by employee, status, ID set and start time come from the indexes (`loadRuns`), oldest first. The lock holder's sync reads exactly one employee's runs through the `employeeId` index.
- **History cap.** Still 300, pruned oldest-finished-first by the recorder; the persister deletes pruned runs with `deleteRun`, which refuses unless the record is unchanged and ended.
- **Domain model unchanged.** `Run` is the same type. `WorkspaceState` no longer has `runs`; schema v7 is the workspace without runs.
- **In memory** (TD-91): `stores/internal/runStore.ts` is this tab's view of the run store, read through `stores/runs.ts`. It is written only by the validated run recorder and by `workspaceLifecycle.syncRuns` (newer versions from disk), and persisted only through the version-checked run persister — a read model, not a second source of truth.
- **Two independent writers** (TD-92): the workspace autosaver (business data, revision-checked as since Phase 1.2) and the run persister (`services/storage/runPersister.ts`: single flight, latest copy per run, each write version-checked, a conflict on one run never holds others back). **A run update never saves the workspace; a task or project edit never rewrites run history.**

## 4. Migration strategy (v6 → v7, database v1 → v2)

1. **Database upgrade** (`onupgradeneeded`, v1 → v2): only creates the empty `runs` store and its indexes. Business data is never touched by the upgrade step.
2. **Start-up** reads the record through the restore gate. The gate lifts runs out of an older record (they are no longer part of the workspace shape), validates them against the restored workspace (`validateRunHistory`: each run's rules, its employee, its pending actions exist, no duplicate IDs), and returns them beside the workspace — so no migration step can drop a run.
3. If the record carried runs: **backup** (`pre-migration`, the record exactly as found, runs included) → **one transaction**: v7 record + run store replaced with those runs (version 1) → **verification**: the run store is read back and compared run by run with what was migrated.
4. **Interrupted before the commit** (tab closed, crash, write error): nothing changed; the next start repeats it (idempotent). The backup may be written twice; that is harmless.
5. **Verification fails**: start-up stops with an explicit error naming the problem and pointing to the backup (Settings → Storage). Nothing is reset or seeded.
6. **Invalid embedded runs**: the record goes to the existing recovery screen untouched (as any invalid record always has).

## 5. Export, import and backups

|                    | Behaviour                                                                                                                                                                                                                                                                                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Export             | Flushes both writers, reads record + runs in one transaction, validates, writes `{ …, workspace, runs }` (schema 7; summary includes `runs`). If this tab has unsaved changes it exports what it holds instead, so nothing it has is lost. A stored run that fails validation is left out and the founder is told how many, with a pointer to the recovery data |
| Import             | Validated completely before anything changes: workspace, then runs (structure with paths like `runs[0].status`, then relationships). Replaces both stores in one transaction. A failed write leaves both untouched                                                                                                                                              |
| Refused imports    | A malformed run; a run waiting for an action not in the file; a file with **no run history** (e.g. a raw v7 record), because importing it would silently erase history; a file with runs both inside and beside the workspace (ambiguous)                                                                                                                       |
| Old exports        | v6 (and older) files: runs inside `workspace` are lifted out and migrated explicitly                                                                                                                                                                                                                                                                            |
| Backups            | Every backup (`pre-migration`, `pre-repair`, `pre-overwrite`) is the record **plus the run store**, and imports as is                                                                                                                                                                                                                                           |
| Recovery data      | `exportRecoveryData` now includes every stored run exactly as stored                                                                                                                                                                                                                                                                                            |
| Settings → Storage | New rows: **Run history** (counted on disk: total, in progress; unreadable records with a recovery-data download) and **Run saving** (independent status)                                                                                                                                                                                                       |

## 6. Files changed

| Area          | Files                                                                                                                                                                                                                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage       | `services/storage/indexedDbStorage.ts` (database v2, run store, `putRun`/`deleteRun`/`loadRuns`/`loadAll`/`runStats`, `replaceRuns`), `memoryStorage.ts` (same semantics), `types.ts`, **new** `runPersister.ts`, `autosave.ts` (rebase hook removed; complete backups)                                                                                       |
| Domain        | `types/workspace.ts` (no `runs`), `rules/runs.ts` (`validateRunInWorkspace`, `validateRunHistory`), `rules/workspaceIntegrity.ts`, `snapshot/format.ts` (schema 7, exports carry `runs`), `snapshot/migrations.ts` (v6 → v7), `snapshot/restore.ts` (runs lifted and validated), `snapshot/decode.ts` (`decodeRuns`, `decodeRun`), `seed/index.ts`            |
| Commands      | `createCommands.ts` (recorder writes the run cache; gateway `recordedFor`), `workspaceLifecycle.ts` (migration, run loading, `syncRuns`, export/import/reset/repair/backups across both stores; Phase 2.2 rebase removed), `index.ts`, `support.ts`                                                                                                           |
| Stores        | **new** `stores/internal/runStore.ts`, **new** `stores/runs.ts`, `internal/appStore.ts` (`runSave`, `runStore` statuses)                                                                                                                                                                                                                                      |
| Runtime / app | `runtime/runtime.ts` (employee-scoped sync, unlisted actions added on interruption, early "cannot persist" refusal), `runtime/coordination.ts`, `app/agentRuntime.ts`, `app/agentCoordination.ts`, `services/tabChannel.ts` (`runs`, `replaced` signals)                                                                                                      |
| UI            | `AgentRunPanel`, `TalkPanel`, `RunsLog`, `ApprovalsPage`, `EmployeeProfile` (read runs from the run store; the profile selects only its employee's latest run), `SaveStatusBanner` (run-history notice), `StorageSettings`, `WorkspaceDataSettings` (runs in the import comparison and export description), `useUnsavedChangesGuard`, `app/workspaceFiles.ts` |
| Tests         | **new** `commands/runStore.test.ts` (21), run-store contract tests in `services/storage/storage.test.ts` (+13), `commands/multiTab.test.ts` (updated; harness moved to **new** `test/tabs.ts`), `test/harness.ts`, `test/storage.ts`, and expectation updates where the design changed                                                                        |
| Browser       | **new** `scripts/browser/phase-2-3.mjs`; `cdp.mjs`, `phase-2-1.mjs`, `phase-2-2.mjs` read runs from the run store                                                                                                                                                                                                                                             |
| Docs          | `ARCHITECTURE.md` (schema table; Phase 2.3 section), `TECHNICAL_DECISIONS.md` (TD-91–94; TD-89 superseded; R12), `ROADMAP.md`, this report; `PHASE_2_2_REPORT.md` corrected (see section 11)                                                                                                                                                                  |

## 7. Data-integrity guarantees

- **Independence.** Run writes never change the workspace record or its revision; workspace saves never change runs (tested on both storage implementations and in real Chrome).
- **No silent overwrite.** Workspace: revision compare-and-swap (unchanged). Runs: per-run version compare-and-swap. A refused stale run write shows a run-saving error; the next read of that run makes the disk copy win (TD-94), so a stale owner never overwrites and never stays stuck.
- **Valid lifecycle, append-only steps.** Every run write still passes the recorder's lifecycle table and `checkRunUpdate`, and is now also checked against the workspace (employee exists, pending actions exist).
- **Write order instead of a false atomicity claim** (TD-92). An action and the step recording it are in two stores and are **not** written atomically. The run persister writes only after the workspace changes its runs refer to are on disk, so a run step never refers to an action that is not saved; if the tab dies between the two, the recovering tab lists the action on the interrupted run from the execution history (request IDs start with the run ID). Every action a run submitted ends up listed on it; nothing is re-run.
- **Atomic where it is claimed.** Migration, import, reset (one write transaction across both stores) and export/backups (one read transaction).
- **Never silently lost** (TD-93): verified migration with a backup; damaged stored runs kept and reported; complete backups; history-less imports refused.
- **One active run per employee, idempotency, retry isolation** — unchanged mechanisms (lock, recorder, gateway keys), re-tested on the new store.

## 8. Cross-tab regression evidence

- **Phase 2.2 two-tab browser scenario, re-run on the new storage: 23 of 23 checks pass** — exactly-once resume across tabs, one run for a simultaneous start, forwarded and locked cancels, real-crash take-over, write-ahead, no replay, a tab opened mid-run, provider outage, permissions across tabs, no failed save, no console errors, no overflow.
- **Unit:** all Phase 2.2 multi-tab tests pass on the new storage (harness extracted to `src/test/tabs.ts`). Two were rewritten to the stronger Phase 2.3 behaviour: a run write now _never_ conflicts with another tab's edit (it used to need a rebase), and a stale run write is refused by the run store's version check (`runSave`), then resolved by disk-wins.
- **Phase 2.3 browser** (section 10): while tab A's run wrote 10 versions, tab B saved 4 edits with **no conflict** in either tab, and the workspace revision moved by exactly 4; two tabs ran two employees simultaneously, both stored, no conflict.

## 9. Crash-recovery evidence

| Case                                                                         | Expected                                                                                   | Evidence                                                                                                                                                           |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Crash during migration                                                       | Nothing changed; next start completes it                                                   | Unit: the transaction fails → error, record still v6 with runs, run store empty, backup kept; healed → migrated, runs identical                                    |
| Migration cannot be verified                                                 | Stop visibly; backup has everything                                                        | Unit: a storage that loses a run on the way in → explicit error, backup holds all 5                                                                                |
| Crash after creating a run, before its first step                            | Closed as interrupted by another tab                                                       | Unit (IndexedDB): run `running` with 0 steps → `interrupted`                                                                                                       |
| Crash during step persistence                                                | Action kept and listed; nothing repeated                                                   | Unit: action saved, step write refused, tab crashes → other tab closes the run and lists the action (`succeeded`, its execution ID); one execution, one model call |
| Workspace save while a run updates / run save while a workspace edit updates | Both succeed independently                                                                 | Unit (both storages) + real Chrome                                                                                                                                 |
| Two tabs update separate runs                                                | Both saved                                                                                 | Unit (both storages) + real Chrome                                                                                                                                 |
| Two tabs update the same run                                                 | Stale one refused; disk wins                                                               | Unit (per-run CAS, then disk-wins resolution)                                                                                                                      |
| Import with a malformed run                                                  | Refused; nothing changes                                                                   | Unit (both storages) + real Chrome (UI names `runs[0].status`)                                                                                                     |
| Restore with an incomplete backup / file without runs                        | Refused with an explanation                                                                | Unit                                                                                                                                                               |
| Reload while waiting for approval                                            | Resumes once after the decision                                                            | Unit (IndexedDB) + real Chrome (migrated waiting run resumed once) + Phase 2.1 scenario                                                                            |
| Reload while a provider request is in flight                                 | Closed as interrupted, never replayed                                                      | Real Chrome (history building) + Phase 2.1 scenario + Phase 2.2 scenario                                                                                           |
| Retry after an interrupted run                                               | A new, distinct run                                                                        | Unit                                                                                                                                                               |
| Storage quota exceeded on run writes                                         | Visible run-saving error; run stops; workspace keeps saving; catches up when space returns | Unit                                                                                                                                                               |
| Run store unavailable                                                        | Workspace loads and works; agents refused with `persistence_unavailable`; banner explains  | Unit                                                                                                                                                               |

**Real crash in Chrome:** the renderer was crashed the instant the model's answer was sent. The other tab closed the run as `interrupted`, every action recorded for that run was listed on it (in this run the crash landed before the action was applied: 0 actions, 0 tasks — consistent), and the model was never called again. The narrow window "action saved, step not saved" was not hit by timing in the browser; it is covered deterministically by the unit test above.

## 10. Real IndexedDB results

**`scripts/browser/phase-2-3.mjs`, headless Chrome, real IndexedDB, real tabs: 23 of 23 checks pass** ([checks.txt](screenshots/phase-2.3/checks.txt)):

1. A realistic history is made by the app: completed, failed action, retry, interrupted (reload mid-call), waiting.
2. The database is rebuilt **exactly as Phase 2.2 left it**: IndexedDB version 1, no run store, a schema-6 record with the 5 runs embedded.
3. The current app upgrades it to database v2 with the run store and its three indexes.
4. **All 5 runs moved intact** (deep-equal: IDs, employees, statuses, steps, transcripts, usage, timestamps), each at version 1.
5. The workspace record is schema 7 with no runs.
6. The Phase 2.2 record is kept as a `pre-migration` backup, runs included.
7. The migrated waiting run resumed exactly once after approval in the UI.
   8–10. Independence (above), and tab B sees the run tab A finished.
8. Two tabs, two employees, at once: both completed and stored, no conflict.
   12–13. Real crash: interrupted, actions listed, no replay.
9. The export holds the workspace and every run.
10. Reset empties the run store.
11. A malformed run import is refused before anything changes, naming the field.
12. Importing the export restores both stores exactly.
13. Settings → Storage reports the run store counted on disk.
    19–23. No failed save, no console errors, no overflow.

Unit tests also run the storage contract and the Phase 2.3 scenarios on the IndexedDB implementation (over `fake-indexeddb`), including **a real version-1 database written as Phase 2.2 would, opened by the version-2 code**.

## 11. Full test results

| Check                                                                         | Result                                                            |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `npm run typecheck`                                                           | pass                                                              |
| `npm run lint`                                                                | pass                                                              |
| `npm run format:check`                                                        | pass                                                              |
| `npm test` (from PowerShell)                                                  | **961 passed, 4 skipped** (the opt-in live Gemini test), 71 files |
| `npm run build`                                                               | pass                                                              |
| Phase 2.3 browser (real Chrome IndexedDB)                                     | 23 / 23                                                           |
| Phase 2.2 browser regression                                                  | 23 / 23                                                           |
| Phase 2.1 browser regression (scripted Gemini via the provider service)       | 25 / 25 (the key scan now includes the run store)                 |
| Responsive + themes (`pages.mjs`: 11 routes × 1440/1280/768/390 × dark/light) | 88 screens, no horizontal overflow, 0 console errors              |
| Live Gemini test                                                              | not run (opt-in; no quota used)                                   |

**Correction to the Phase 2.2 report:** it stated "26 of 26" browser checks; the run's own `checks.txt` lists **23**, all passing. The report has been corrected. No check was missing; the total was miscounted.

## 12. Screenshots

In [`screenshots/phase-2.3/`](screenshots/phase-2.3/):

- `runs-after-migration-1280.png` — Approvals → Runs after the upgrade: all five migrated runs, the waiting one with its request.
- `import-preview-with-runs-1280.png` — the import comparison now includes **Agent runs**.
- `import-malformed-run-1280.png` — a damaged run refused: "The agent run history is damaged (1 problem). Your workspace has not been changed."
- `storage-run-history-{1440,1280,768,390}.png`, `storage-run-history-1280-light.png` — Settings → Storage with the new **Run history** and **Run saving** rows.

## 13. Remaining limitations

1. **No cross-store atomicity in normal operation** (TD-92). An action and its run step are two writes; the write order plus recovery listing make this safe, but between a crash and the take-over the run on disk lags its actions by one step.
2. **Model calls are at most once per step, not exactly once** (unchanged from 2.2): an answer lost to a crash costs tokens that are not recorded.
3. **Agent actions still conflict with human edits** if both change business data in two tabs at the same moment — that is a genuine business-data conflict on the one workspace record, resolved by the founder as before. Only conflicts caused _merely by run changes_ are gone.
4. **Old tabs during the upgrade.** A tab still running a Phase 2.2 build when another opens the v2 database steps aside (its connection closes); its later saves fail visibly and it must be reloaded.
5. **Unreadable stored runs** are excluded from memory; if one was an active run, that employee's one-active-run rule cannot see it. They are reported and kept for recovery.
6. **A run-saving error is tab-wide**: while any run write in a tab is failing, that tab starts no new runs (it cannot guarantee they would be kept).
7. **Quota and run-store-unavailable** paths are unit-tested (injected failures), not reproduced in a real browser.
8. **The real "action saved, step not saved" crash window** was not hit in Chrome by timing; it is covered deterministically in unit tests.

## 14. Honest assessment

**Against the Phase 2.3 acceptance criteria, as verified:** runs are no longer in the workspace record; workspace edits and run updates persist independently (proven in real Chrome by the revision moving only with business edits while a run wrote 10 versions); a realistic Phase 2.2 database migrated with every run intact and verified; export, import and backups carry both stores; all Phase 2.2 concurrency checks pass on the new storage; every recovery path tested keeps data or says why it stopped; and the evidence includes real Chrome IndexedDB, not only mocks.

**Not production-ready in the broad sense:** it remains a single-user, local-first app with no backend, authentication or server-side audit; model calls are at-most-once; cross-store writes in normal operation rely on ordering plus recovery rather than a transaction; and two failure paths (quota, unavailable run store) are proven only with injected failures. For the intended use — one founder, one machine, several tabs — I consider the phase complete pending your review.
