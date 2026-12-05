// Phase 2.9 PREPARATION probes against the LOCAL Supabase stack (`npx supabase start`).
//
//   node scripts/supabase/preparation-probes.mjs
//
// What this is: reproducible evidence for the pre-implementation report. It checks
// the stock Supabase privileges that shape the design, and demonstrates the lease /
// Vault building blocks with STAND-IN roles, schemas and tables.
// What this is NOT: the application schema, a migration, or proof of the final role
// configuration. Every object it creates lives inside ONE transaction that is
// ROLLED BACK; afterwards it verifies that nothing remains. Secrets are fake markers.
// Connection details come from `supabase status -o env`, are held in memory only, and
// are never printed.

import { execSync } from 'node:child_process';
import pg from 'pg';

function localStatus() {
  // A fixed command string (no user input), so no argument escaping is involved.
  const out = execSync('npx supabase status -o env', {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const env = {};
  for (const line of out.split(/\r?\n/)) {
    const at = line.indexOf('=');
    if (at > 0)
      env[line.slice(0, at).trim()] = line
        .slice(at + 1)
        .trim()
        .replace(/^"|"$/g, '');
  }
  const url = env.DB_URL ?? '';
  if (!/^postgres(ql)?:\/\/[^@]+@(127\.0\.0\.1|localhost):\d+\//.test(url)) {
    throw new Error('Refusing to run: DB_URL is missing or not a loopback (local stack) URL.');
  }
  return {
    dbUrl: url,
    apiUrl: env.API_URL ?? '',
    anonKey: env.ANON_KEY ?? env.PUBLISHABLE_KEY ?? '',
  };
}

const results = [];
const record = (id, name, pass, detail) =>
  results.push({ id, name, result: pass ? 'PASS' : 'FAIL', detail });

const { dbUrl, apiUrl, anonKey } = localStatus();
const c = new pg.Client({ connectionString: dbUrl });
await c.connect();

/** Runs one statement under a savepoint; returns { ok, rows, code }. */
async function attempt(sql, params = []) {
  await c.query('savepoint p');
  try {
    const r = await c.query(sql, params);
    await c.query('release savepoint p');
    return { ok: true, rows: r.rows, code: null };
  } catch (error) {
    await c.query('rollback to savepoint p');
    return { ok: false, rows: [], code: error.code };
  }
}
async function as(role, sql, params = []) {
  await c.query(`set local role ${role}`);
  try {
    return await attempt(sql, params);
  } finally {
    await c.query('reset role');
  }
}
const value = (r) => (r.ok && r.rows[0] ? Object.values(r.rows[0])[0] : undefined);

// ── Stack health ────────────────────────────────────────────────────────────
const version = await c.query('select version() v');
record(
  'H1',
  'PostgreSQL accepts connections',
  /PostgreSQL 1\d/.test(version.rows[0].v),
  version.rows[0].v.split(' on ')[0],
);
for (const [id, path] of [
  ['H2', '/auth/v1/health'],
  ['H3', '/rest/v1/'],
]) {
  const res = await fetch(apiUrl + path, { headers: { apikey: anonKey } });
  record(id, `HTTP ${path}`, res.status === 200, `status ${String(res.status)}`);
}

// ── Stock privileges (read-only catalog checks) ─────────────────────────────
const defaults =
  await c.query(`select pg_get_userbyid(d.defaclrole) grantor, d.defaclobjtype t, array_to_string(d.defaclacl, ' ') acl
  from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace where n.nspname = 'public'`);
const publicTrap =
  defaults.rows.some((r) => r.t === 'r' && /authenticated=arwd/.test(r.acl)) &&
  defaults.rows.some((r) => r.t === 'f' && /anon=X/.test(r.acl));
record(
  'P1',
  'public schema default privileges grant anon/authenticated DML + EXECUTE (the trap)',
  publicTrap,
  'design rule: no application object in public',
);
const vaultUsage =
  await c.query(`select r.rolname, has_schema_privilege(r.oid, 'vault', 'USAGE') u from pg_roles r
  where r.rolname in ('anon','authenticated','authenticator','service_role','postgres') order by 1`);
const usage = Object.fromEntries(vaultUsage.rows.map((r) => [r.rolname, r.u]));
record(
  'P2',
  'browser roles have no USAGE on schema vault',
  !usage.anon && !usage.authenticated && !usage.authenticator,
  JSON.stringify(usage),
);
const bypass = await c.query(
  `select rolname, rolbypassrls from pg_roles where rolname in ('postgres','service_role')`,
);
record(
  'P3',
  'postgres and service_role bypass RLS (privileged; never in API/worker env)',
  bypass.rows.length === 2 && bypass.rows.every((r) => r.rolbypassrls),
  JSON.stringify(bypass.rows),
);

// ── Stand-in demonstration (ONE transaction, rolled back) ───────────────────
await c.query('begin');
await c.query(`create role probe_api nologin; create role probe_worker nologin; create role probe_secret_owner nologin;
  grant probe_api, probe_worker, probe_secret_owner to postgres`);
await c.query(`grant usage on schema vault to probe_secret_owner;
  grant select on vault.decrypted_secrets to probe_secret_owner;
  grant execute on function vault._crypto_aead_det_decrypt(bytea, bytea, bigint, bytea, bytea) to probe_secret_owner`);
await c.query(`create schema probe_private; create schema probe_worker_api;
  revoke all on schema probe_private, probe_worker_api from public;
  grant usage on schema probe_private to probe_secret_owner;
  grant usage, create on schema probe_worker_api to probe_secret_owner;
  grant usage on schema probe_worker_api to probe_worker`);
await c.query(`create table probe_private.creds(org text, ref text, secret_id uuid);
  create table probe_private.jobs(id text primary key, org text, token_hash bytea, generation bigint, expires_at timestamptz, status text)`);
const secretA = await c.query(`select vault.create_secret($1, 'probe_cred_a') id`, [
  'probe-fake-secret-ORG-A',
]);
const secretB = await c.query(`select vault.create_secret($1, 'probe_cred_b') id`, [
  'probe-fake-secret-ORG-B',
]);
record(
  'V1',
  'Vault stores ciphertext, not the plaintext',
  value(
    await attempt(`select secret <> $2 from vault.secrets where id = $1`, [
      secretA.rows[0].id,
      'probe-fake-secret-ORG-A',
    ]),
  ) === true,
  '',
);
await c.query(`insert into probe_private.creds values ('A','cred_a',$1), ('B','cred_b',$2)`, [
  secretA.rows[0].id,
  secretB.rows[0].id,
]);
await c.query(`insert into probe_private.jobs values
  ('job_a', 'A', extensions.digest('tok-a', 'sha256'), 2, clock_timestamp() + interval '60 s', 'leased'),
  ('job_expired', 'A', extensions.digest('tok-x', 'sha256'), 1, clock_timestamp() - interval '1 s', 'leased'),
  ('job_cancelled', 'A', extensions.digest('tok-c', 'sha256'), 1, clock_timestamp() + interval '60 s', 'cancelled')`);
await c.query(
  `grant select on probe_private.creds, probe_private.jobs to probe_secret_owner; grant usage on schema extensions to probe_secret_owner`,
);
const owner = await c.query(
  `select rolsuper, rolbypassrls from pg_roles where rolname = 'probe_secret_owner'`,
);
record(
  'S1',
  'stand-in function owner is neither superuser nor BYPASSRLS',
  owner.rows[0].rolsuper === false && owner.rows[0].rolbypassrls === false,
  '',
);
await c.query('set local role probe_secret_owner');
const created =
  await attempt(`create function probe_worker_api.resolve(p_job text, p_token text, p_generation bigint, p_ref text)
  returns text language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select d.decrypted_secret from probe_private.jobs j
    join probe_private.creds cr on cr.org = j.org and cr.ref = p_ref
    join vault.decrypted_secrets d on d.id = cr.secret_id
   where j.id = p_job and j.token_hash = extensions.digest(p_token, 'sha256') and j.generation = p_generation
     and j.status = 'leased' and j.expires_at > clock_timestamp() $$`);
await c.query('reset role');
record(
  'S2',
  'narrow owner can own a lease-checked resolver in a private schema',
  created.ok,
  created.code ?? '',
);
await c.query(`revoke execute on function probe_worker_api.resolve(text, text, bigint, text) from public;
  grant execute on function probe_worker_api.resolve(text, text, bigint, text) to probe_worker`);
const resolve = (role, job, token, generation, ref) =>
  as(role, `select probe_worker_api.resolve($1, $2, $3, $4) v`, [job, token, generation, ref]);
record(
  'S3',
  'worker stand-in: valid lease → own org secret',
  value(await resolve('probe_worker', 'job_a', 'tok-a', 2, 'cred_a')) === 'probe-fake-secret-ORG-A',
  '',
);
record(
  'S4',
  'worker stand-in: fabricated token → nothing',
  value(await resolve('probe_worker', 'job_a', 'f'.repeat(64), 2, 'cred_a')) === null,
  '',
);
record(
  'S5',
  'worker stand-in: valid token, wrong job → nothing',
  value(await resolve('probe_worker', 'job_expired', 'tok-a', 2, 'cred_a')) === null,
  '',
);
record(
  'S6',
  'worker stand-in: expired lease (database clock) → nothing',
  value(await resolve('probe_worker', 'job_expired', 'tok-x', 1, 'cred_a')) === null,
  '',
);
record(
  'S7',
  'worker stand-in: stale lease generation → nothing',
  value(await resolve('probe_worker', 'job_a', 'tok-a', 1, 'cred_a')) === null,
  '',
);
record(
  'S8',
  'worker stand-in: cancelled job → nothing',
  value(await resolve('probe_worker', 'job_cancelled', 'tok-c', 1, 'cred_a')) === null,
  '',
);
record(
  'S9',
  'worker stand-in: other organization’s credential → nothing',
  value(await resolve('probe_worker', 'job_a', 'tok-a', 2, 'cred_b')) === null,
  '',
);
const forged = await as(
  'probe_worker',
  `select set_config('app.job_org', 'B', true) g, set_config('request.jwt.claims', '{"sub":"someone"}', true) h,
          probe_worker_api.resolve('job_a', 'tok-a', 2, 'cred_b') v`,
);
record(
  'S10',
  'worker stand-in: forged app.job_org / jwt claims change nothing',
  forged.ok && forged.rows[0].v === null,
  '',
);
for (const [id, role] of [
  ['S11', 'probe_api'],
  ['S12', 'authenticated'],
  ['S13', 'anon'],
  ['S14', 'service_role'],
]) {
  const r = await resolve(role, 'job_a', 'tok-a', 2, 'cred_a');
  record(
    id,
    `${role}: cannot execute the resolver`,
    !r.ok && r.code === '42501',
    r.code ?? 'executed!',
  );
}
for (const [id, sql] of [
  ['S15', 'select count(*) from probe_private.jobs'],
  ['S16', `update probe_private.jobs set status = 'queued'`],
  ['S17', 'select count(*) from vault.decrypted_secrets'],
  ['S18', 'select count(*) from vault.secrets'],
]) {
  const r = await as('probe_worker', sql);
  record(id, `worker stand-in denied: ${sql}`, !r.ok && r.code === '42501', r.code ?? 'allowed!');
}
const apiVault = await as('probe_api', 'select count(*) from vault.decrypted_secrets');
record(
  'S19',
  'API stand-in cannot read decrypted secrets',
  !apiVault.ok && apiVault.code === '42501',
  apiVault.code ?? 'allowed!',
);

// The public-schema trap, demonstrated: a function created in public is callable
// by `authenticated` even after REVOKE ... FROM PUBLIC (default privileges).
await c.query(`create function public.probe_trap() returns int language sql as $$ select 1 $$;
  revoke execute on function public.probe_trap() from public`);
const trap = await as('authenticated', 'select public.probe_trap() v');
record(
  'P4',
  'trap demonstrated: authenticated still executes a public function after REVOKE FROM PUBLIC',
  trap.ok && value(trap) === 1,
  'design rule: nothing in public; explicit revokes per role',
);

// Leak checks: literals are normalised in pg_stat_statements.
await attempt(`select vault.create_secret('probe-fake-LITERAL-marker', 'probe_literal')`);
const statements = await attempt(
  `select count(*)::int n from extensions.pg_stat_statements where query like '%probe-fake-%'`,
);
record(
  'L1',
  'pg_stat_statements does not retain literal secret text',
  value(statements) === 0,
  String(value(statements)),
);
const errParams = await c.query(
  `select setting from pg_settings where name = 'log_parameter_max_length_on_error'`,
);
record(
  'L2',
  'bound parameters are not logged on error (log_parameter_max_length_on_error = 0)',
  errParams.rows[0].setting === '0',
  '',
);

await c.query('rollback');
const leftovers = await c.query(`select
  (select count(*) from vault.secrets where name like 'probe%')::int secrets,
  (select count(*) from pg_namespace where nspname like 'probe%')::int schemas,
  (select count(*) from pg_roles where rolname like 'probe%')::int roles,
  (select count(*) from pg_proc where proname like 'probe%')::int functions`);
const left = leftovers.rows[0];
record(
  'R1',
  'rollback left nothing behind',
  Object.values(left).every((n) => n === 0),
  JSON.stringify(left),
);
await c.end();

console.table(results);
const failed = results.filter((r) => r.result === 'FAIL').length;
console.log(
  `${String(results.length - failed)} passed, ${String(failed)} failed, ${String(results.length)} total (stand-in evidence; not the final schema).`,
);
process.exitCode = failed === 0 ? 0 : 1;
