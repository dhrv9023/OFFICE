# Post-R7 merge readiness

**Verdict: READY WITH WARNINGS.** Audited 2026-12-16. Nothing was merged, staged, committed or pushed.

`master` has not moved since the redesign branched from it. The merge has no conflicts, needs no history rewrite, and gives exactly the
files that were tested. The warnings (section 7) concern what comes after the merge, not the merge itself.

## 1. Git state

|                                               | Commit                                     |
| --------------------------------------------- | ------------------------------------------ |
| `master`, local and on GitHub                 | `0a8daed25def7bd4626017db66a612fb89638da3` |
| `ui-redesign-r1-r7`, local and GitHub         | `a624c4c260f6bf4012953b24f2cfc7946a317faf` |
| Merge base                                    | `0a8daed`, which is `master` itself        |
| Commits only on `master` / only on the branch | 0 / 3                                      |

GitHub was read directly with `git ls-remote`. The working tree was clean before this file was written: nothing modified, staged or
untracked, no stashes, one worktree.

| Commit    | Parent    | Date             | Content                               |
| --------- | --------- | ---------------- | ------------------------------------- |
| `4e55819` | `0a8daed` | 2026-12-15 18:57 | UI redesign R1 to R7 and the #24 fix  |
| `673ecae` | `4e55819` | 2026-12-15 22:52 | R7.7 report, top bar at large text    |
| `a624c4c` | `673ecae` | 2026-12-16 04:21 | Overnight results. Two documents only |

## 2. Merge result

| Question                          | Answer                                                                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Conflicts                         | None. `git merge-tree --write-tree master ui-redesign-r1-r7` succeeds                                                           |
| Is the result what was tested?    | Yes. The merge gives tree `f06d2dfeefafa3383cb9b9acbf567811fa97cb7f`, the same as the branch. Code is unchanged since `673ecae` |
| Can anything on `master` be lost? | No. `master` has no commit the branch lacks. Files the branch deletes stay in history                                           |
| Normal merge, no rewriting?       | Yes. A fast-forward is also possible                                                                                            |

This holds while `master` stays at `0a8daed`. If it moves, repeat this section.

## 3. What is included

391 files: 301 added, 78 modified, 11 deleted, 1 renamed (+36,406, −2,795 lines).

| Area              | Files | Content                                                                 |
| ----------------- | ----- | ----------------------------------------------------------------------- |
| `src`             | 167   | Screens, office, activity and recovery rules, tests                     |
| `docs`            | 192   | 25 documents, 167 screenshots                                           |
| `scripts/browser` | 30    | Browser suite                                                           |
| Root              | 2     | `package.json`: two script commands. `index.html`: `viewport-fit=cover` |

- **Not touched:** dependencies and lockfile, `server`, `supabase`, storage services, saved-data schema and migrations. Existing saved data
  needs no conversion, going forward or back.
- **Deleted:** the old sidebar, top bar, notifications menu, employee profile panel and their helpers (11 files). Replacements are listed in
  `R4_FEATURE_PARITY_CHECKLIST.md` and the phase reports.
- **Accidental changes:** none found. No `.env`, key pattern, personal path or email address in the added lines, and no files from another
  project.

**Not only UI.** These reliability changes come with it, all documented:

| Change                                                                      | Files                                                         | Source                   |
| --------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------ |
| A page that is left gives up its run lock, and reloads once if restored     | `pausableLocks.ts`, `agentCoordination.ts`, `agentRuntime.ts` | `ISSUE_24_FIX_REPORT.md` |
| One tab leads the workforce and hands over when it is cached or cannot save | `workforceLeadership.ts`, `workforce.ts`                      | `PHASE_R1_1_REPORT.md`   |
| An assignment that could not start is tried again after 30 seconds          | `workforceDriver.ts`                                          | `PHASE_R1_1_REPORT.md`   |

## 4. Documents and Issue #24

| Item                                                  | Result                                                                                                          |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| R7.4, R7.4A, R7.5, R7.6, R7.7 reports                 | Present. R7.4 to R7.6 have a dated note pointing to R7.7                                                        |
| `ISSUE_24_INVESTIGATION.md`, `ISSUE_24_FIX_REPORT.md` | Present                                                                                                         |
| `OPEN_ISSUES.md`                                      | #24 fixed; #18, #19 and #26 open. #26's next step still says to look at it "together with #24", which is closed |
| Screenshots                                           | All committed (R7.4: 20, R7.5: 19, R7.6: 33, R7.7: 11)                                                          |
| `R5_REAL_DEVICE_CHECKLIST.md`                         | Present, NOT RUN. See warnings 1 and 2                                                                          |

The #24 fix is in place: `pausableLocks.ts` releases held locks on `pagehide`, and `agentCoordination.ts` and `agentRuntime.ts` use it. So
are its tests: `pausableLocks.departure.test.ts` (14), `pausableLocks.test.ts` (8), `pageDeparture.test.ts` (7),
`workforceLeadership.test.ts` (12) and the `page-departure` browser script (23 checks, part of the suite).

## 5. Tests

| Evidence                                           | Result                                                          |
| -------------------------------------------------- | --------------------------------------------------------------- |
| Re-run for this audit on `a624c4c`                 | Typecheck, lint, format pass; 1,650 passed, 6 skipped, 0 failed |
| Full browser suites on the same code, not repeated | 13 in a row, each 23 of 23 scripts and 593 checks               |
| Build                                              | Passed in the R7.7 gate; not repeated                           |

The 6 skipped tests are in 3 files skipped as a whole. No test was newly marked skip, only or todo.

**Were assertions weakened?** All 24 existing test and browser files that changed (one renamed) were compared with `master`. No unjustified weakening was
found. Most edits follow a moved control or address. Those that removed or changed an expectation:

| Change                                                                                     | Why                                                                                        | Documented                   |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ---------------------------- |
| `phase-2-0`: six checks of the Phase 2.0 proposal pipeline retired                         | That protocol no longer exists. The guarantees are covered in other scripts and unit tests | `PHASE_R1_REPORT.md`, script |
| `phase-1-7`: the conflict is now forced by raising the saved revision                      | Tabs now catch up with each other, so the old steps caused no conflict. One check added    | `PHASE_R1_REPORT.md`         |
| `App.test`: sidebar collapse, mobile drawer and breadcrumb tests replaced                  | Those controls were removed                                                                | Parity checklist, R4 report  |
| `DashboardPage.test`: a task in progress with no AI run is "Assigned", not "Working"       | Founder-approved activity rule                                                             | `PHASE_R7_3_REPORT.md`       |
| `coordination.test` (commands): an employee's own failed run shows "failed", not "blocked" | Same rule                                                                                  | Test comment, R7.2           |
| `selectors.test`: two dashboard counts removed                                             | The counts moved to the activity rule and are tested through the dashboard                 | `PHASE_R7_3_REPORT.md`       |

## 6. Issue #18: what the conflict is

Read from the code; the save path is the same on `master`. No change is proposed.

| Possibility                     | Finding                                                                                                                                                                                                                 |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A stale tab overwriting another | **No.** The saved revision is checked and the new copy written in one database transaction. A stale save is refused (`indexedDbStorage.ts`, `save`)                                                                     |
| A recoverable version conflict  | **Yes, mainly.** The tab keeps its changes in memory, shows a notice and asks. "Keep this tab's version" backs up the other copy first, and is refused if it would undo AI activity                                     |
| A genuine data-loss risk        | **Small, and announced.** "Reload (use the other tab's version)" drops this tab's unsaved change, and that change is **not** backed up. The notice says it is not saved, and leaving triggers the browser's own warning |
| A limit of the storage strategy | **Yes, the root cause.** The whole workspace has one revision, so two unrelated edits conflict                                                                                                                          |

It does not block the merge. The smallest later improvement would be to keep a backup of the unsaved copy before reloading. Merging
non-overlapping edits would remove most conflicts. Neither needs cloud sync or a new storage design.

## 7. Warnings

1. **The phone test cannot run as the checklist describes.** It opens the app at `http://192.168…`. Browsers provide `crypto.randomUUID` and
   Web Locks only on HTTPS or localhost. Tested in Chrome with a production build from 12 December (the code concerned has not changed since): on a plain `http` address a first visit stops at "Your workspace
   couldn't be opened"; the same build opens normally on `localhost`. `master` has the same code, so the merge does not cause
   this. It also means **any real deployment must use HTTPS**.
   - Android: connect by USB and use port forwarding in `chrome://inspect` (4173 to `localhost:4173`), then open `http://localhost:4173` on
     the phone.
   - iPhone or iPad: an HTTPS address is needed.
2. **The checklist predates R6 and R7.** It has no steps for attention buttons, New work, failure inspection, task and plan links, or
   reload. Its note that requests cannot be created on the phone still applies. A workspace file exported on the computer (Settings) and imported on the phone may
   provide them; this was not tried.
3. **No physical phone or tablet, and no browser other than Chrome, has been tested.** Emulation is not a substitute.
4. **#18, #19 and #26 stay open.** None was found to block the release.
5. **The first commit is very large** (R1 to R7 together), so a fault cannot be narrowed to one phase through Git history. Undoing the merge
   undoes the whole redesign and the #24 fix.
6. **Not checked:** GitHub branch protection, and any deployment that starts when `master` changes. The repository itself contains no
   CI or deployment configuration.

## 8. Recommended procedure

A merge commit (`--no-ff`) is recommended over a fast-forward: the whole redesign can then be undone with one command. Stop the development
server first, because switching branches replaces files.

```sh
git fetch origin
git rev-parse origin/master              # must be 0a8daed…; otherwise stop and repeat section 2
git status --short                       # only this file, if it is not committed yet
git switch master
git merge --no-ff ui-redesign-r1-r7 -m "Merge UI redesign R1-R7 and the run-lock fix (#24)"
git diff --stat ui-redesign-r1-r7        # must print nothing
npm run check
npm run build
git push origin master
```

No `npm install` is needed. The browser suite need not be repeated if the `git diff` line prints nothing, because the files are the ones already
tested. Keep the branch until the device session is done.

**Undo, if ever needed:** `git revert -m 1 <merge commit>`. No history is rewritten and saved data stays readable. To bring the redesign back
afterwards, revert that revert; merging the branch again would not restore it.

This file is not committed. Commit it on the branch before the merge, or on `master` after it.

---

_Added 2026-12-16, after the audit: the founder approved committing this file, the merge, and updating the checklist. `R5_REAL_DEVICE_CHECKLIST.md`
now has the USB setup and steps for warnings 1 and 2. The audit above describes the state before that._
