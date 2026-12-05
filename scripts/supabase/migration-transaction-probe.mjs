// Phase 2.9 G3: does the Supabase CLI apply each migration file in ONE transaction?
//
//   node scripts/supabase/migration-transaction-probe.mjs        (local stack must be running)
//
// Plants a throwaway migration whose first statement creates a table and whose
// second statement fails, runs `supabase db reset`, then checks whether the table
// exists. If it does not, the file was applied atomically. The probe file is always
// removed and the database reset again, so the stack ends as it began. LOCAL ONLY.
// Also checks that `supabase migration up` is a no-op when everything is applied.

import { execSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import pg from 'pg';

const PROBE = 'supabase/migrations/29991231235959_txn_probe.sql';
const run = (command) => {
  try {
    const out = execSync(command, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, out };
  } catch (error) {
    return { code: error.status ?? 1, out: `${error.stdout ?? ''}${error.stderr ?? ''}` };
  }
};
const dbUrl = () => {
  const out = run('npx supabase status -o env').out;
  const line = out.split(/\r?\n/).find((l) => l.startsWith('DB_URL='));
  const url = (line ?? '').slice('DB_URL='.length).replace(/^"|"$/g, '');
  if (!/^postgres(ql)?:\/\/[^@]+@(127\.0\.0\.1|localhost):\d+\//.test(url)) {
    throw new Error('Refusing to run: not the local stack.');
  }
  return url;
};

const results = [];
try {
  writeFileSync(
    PROBE,
    `-- TEMPORARY probe (scripts/supabase/migration-transaction-probe.mjs); never committed.
create table app_private.zz_txn_probe (x int);
select 1 / 0;
`,
  );
  const reset = run('npx supabase db reset');
  results.push({
    check: 'reset with a failing migration fails',
    pass: reset.code !== 0,
    detail: `exit ${String(reset.code)}`,
  });
  const client = new pg.Client({ connectionString: dbUrl() });
  await client.connect();
  const left = await client.query(
    `select to_regclass('app_private.zz_txn_probe') is not null as present`,
  );
  const migrations = await client.query(
    `select count(*)::int as n from supabase_migrations.schema_migrations where version = '29991231235959'`,
  );
  await client.end();
  results.push({
    check: 'statement before the failure was rolled back (file is atomic)',
    pass: left.rows[0].present === false,
    detail: `probe table present: ${String(left.rows[0].present)}`,
  });
  results.push({
    check: 'failed migration is not recorded as applied',
    pass: migrations.rows[0].n === 0,
    detail: `history rows: ${String(migrations.rows[0].n)}`,
  });
} finally {
  rmSync(PROBE, { force: true });
  const restore = run('npx supabase db reset');
  results.push({
    check: 'probe removed; clean reset succeeds',
    pass: restore.code === 0,
    detail: `exit ${String(restore.code)}`,
  });
}
const again = run('npx supabase migration up');
results.push({
  check: '`supabase migration up` on an up-to-date database applies nothing',
  pass: again.code === 0 && !/Applying migration/.test(again.out),
  detail: `exit ${String(again.code)}`,
});

console.table(results);
const failed = results.filter((r) => !r.pass).length;
console.log(`${String(results.length - failed)} passed, ${String(failed)} failed`);
process.exitCode = failed === 0 ? 0 : 1;
