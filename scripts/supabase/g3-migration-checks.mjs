// Phase 2.9 G3 migration and rollback checks (LOCAL stack only).
//
//   node scripts/supabase/g3-migration-checks.mjs
//
// 1. G3 is applied (fresh reset expected beforehand).
// 2. Rollback with job data present is REFUSED and changes nothing.
// 3. Rollback with empty job tables removes every G3 object and un-records G3.
// 4. `supabase migration up` re-applies exactly the three G3 migrations.
// 5. A second `migration up` applies nothing.
// 6. G1/G2 objects (tables, G2 policies) are intact throughout.
// Leaves the database with G3 applied and no job data.

import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const run = (command) => {
  try {
    return {
      code: 0,
      out: execSync(command, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
    };
  } catch (error) {
    return { code: error.status ?? 1, out: `${error.stdout ?? ''}${error.stderr ?? ''}` };
  }
};
const status = run('npx supabase status -o env').out;
const dbUrl = (status.split(/\r?\n/).find((l) => l.startsWith('DB_URL=')) ?? '')
  .slice(7)
  .replace(/^"|"$/g, '');
if (!/^postgres(ql)?:\/\/[^@]+@(127\.0\.0\.1|localhost):\d+\//.test(dbUrl))
  throw new Error('Not the local stack.');

const client = new pg.Client({ connectionString: dbUrl });
await client.connect();
const rollbackSql = readFileSync('supabase/rollback/g3_rollback.sql', 'utf8');
const results = [];
const check = (name, pass, detail = '') => results.push({ check: name, pass, detail });
const g3State = async () => {
  const r = await client.query(`select
    to_regclass('app_private.jobs') is not null as jobs,
    (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'worker_api') as worker_fns,
    (select count(*)::int from pg_policies where 'lease_owner' = any (roles)) as lease_policies,
    (select count(*)::int from supabase_migrations.schema_migrations where version in ('20261205140000', '20261205140100', '20261205150000')) as recorded,
    (select count(*)::int from pg_policies where schemaname = 'app' and 'app_api' = any (roles)) as g2_policies,
    (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'app' and c.relkind = 'r') as app_tables`);
  return r.rows[0];
};

const applied = await g3State();
check(
  'G3 applied at start',
  applied.jobs && applied.worker_fns === 8 && applied.recorded === 3,
  JSON.stringify(applied),
);

// 2. Refused with data present.
await client.query(
  `insert into app_private.executors (id, kind, capabilities, secret_hash) values ('exe_rollback_probe', 'cloud_worker', '{tools:workspace}', $1)`,
  [randomBytes(32)],
);
let refused = '';
try {
  await client.query(rollbackSql);
} catch (error) {
  refused = error.message;
  await client.query('rollback');
}
const afterRefusal = await g3State();
check(
  'rollback refused while job tables hold data',
  refused.startsWith('g3_rollback_refused'),
  refused.slice(0, 60),
);
check(
  'refused rollback changed nothing',
  JSON.stringify(afterRefusal) === JSON.stringify(applied),
  JSON.stringify(afterRefusal),
);
await client.query(`delete from app_private.executors where id = 'exe_rollback_probe'`);

// 3. Rollback when empty.
await client.query(rollbackSql);
const rolledBack = await g3State();
check(
  'rollback (empty) removes G3 objects and un-records G3',
  !rolledBack.jobs &&
    rolledBack.worker_fns === 0 &&
    rolledBack.lease_policies === 0 &&
    rolledBack.recorded === 0,
  JSON.stringify(rolledBack),
);
check(
  'G1/G2 objects intact after rollback',
  rolledBack.g2_policies === applied.g2_policies && rolledBack.app_tables === applied.app_tables,
  `app_api policies ${String(rolledBack.g2_policies)}, app tables ${String(rolledBack.app_tables)}`,
);
await client.end();

// 4. Re-apply, 5. no-op.
const up = run('npx supabase migration up');
check(
  'migration up re-applies exactly the three G3 migrations',
  up.code === 0 &&
    /20261205140000_g3_jobs_tables/.test(up.out) &&
    /20261205140100_g3_lease_functions/.test(up.out) &&
    /20261205150000_g3_resume_approval_guard/.test(up.out) &&
    !/20261205120000|20261205130000/.test(up.out),
  `exit ${String(up.code)}`,
);
const again = run('npx supabase migration up');
check(
  'second migration up applies nothing',
  again.code === 0 && !/Applying migration/.test(again.out),
  `exit ${String(again.code)}`,
);

const verify = new pg.Client({ connectionString: dbUrl });
await verify.connect();
const reapplied = (
  await verify.query(`select to_regclass('app_private.jobs') is not null as jobs,
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'worker_api') as worker_fns`)
).rows[0];
await verify.end();
check(
  'G3 present again after re-apply',
  reapplied.jobs && reapplied.worker_fns === 8,
  JSON.stringify(reapplied),
);

console.table(results);
const failed = results.filter((r) => !r.pass).length;
console.log(`${String(results.length - failed)} passed, ${String(failed)} failed`);
process.exitCode = failed === 0 ? 0 : 1;
