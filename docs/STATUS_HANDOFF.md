# Project HQ: where we stand (handoff, 2026-12-05)

Read this first when picking the work back up.

## Done and committed

- **Phase 2.9 G0–G3**: cloud backend on Supabase/Postgres, local stack only. Nothing has been deployed to production.
  - G1: schema, roles and catalog. G2: row-level security and tenant isolation. G3: durable jobs and secure worker leases.
  - G3 approval-evidence fix: `resume_job` now trusts only `app.approvals`. See `PHASE_2_9_G3_APPROVAL_FIX_REPORT.md`.
- **G3 is still awaiting founder approval.** The closure audit is `PHASE_2_9_G3_CLOSURE_AUDIT.md`. Two decisions are open there: the D1 wording, and the optional hardening.

## Not started (each needs explicit approval)

- **G4**: API gateway and command path. It is blocked by the module-resolution tooling decision (open issue #12) and has the prerequisites in the fix report §9–§10.
- **G5 and later**: not started.

## Next agreed focus: the UI

The founder wants the UI fixed before continuing with G4. Known UI-related items:

- `scripts/browser/phase-1-7.mjs` has 2 failing checks and `phase-2-0.mjs` has 1 (a `TypeError` on a missing hook). Both scripts are outdated, the failures reproduce on old commits, and they block final regression approval. This is open issue #10.
- The main browser suite last passed: 96 screens, no horizontal overflow, 0 console errors.

## Open issues

The full list is `docs/OPEN_ISSUES.md`; #1 (the resume defect) is fixed.

## How to run things (Windows)

- Run Vitest from **PowerShell at `E:\`**. Under Git Bash, `/e/` paths break every test file.
- Docker CLI: `$env:Path = "C:\Program Files\Docker\Docker\resources\bin;" + $env:Path`.
- Local stack: `npx supabase start`, then `npx supabase db reset`.
- `supabase status` prints keys. Always filter or redact its output.
- Suites:
  - `npm test`: unit
  - `npm run test:db`: DB integration
  - `npm run test:db:sql`: pgTAP
  - `node scripts/supabase/g3-migration-checks.mjs`: migration and rollback checks
  - `node scripts/supabase/migration-transaction-probe.mjs`: migration transaction probe
  - `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build`
- Leave the stack running or stop it with `npx supabase stop`. Add `--no-backup` to also drop the 12+ local test users.

## Ground rules that still apply

- Never print or commit secrets, and never expose API keys to the browser.
- Use the local stack only. Don't create production infrastructure without approval.
- Don't rewrite history: no reset, amend, rebase or force-push.
- "Continue" alone does not approve a new gate.
