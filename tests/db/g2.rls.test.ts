import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { connect, localStack } from './localStack';
import { addMember, insertPopulatedOrganization, populatedWorkspace } from './fixtures';
import { realUser, verifyAccessToken, type RealUser } from './realUsers';

/*
 * Phase 2.9 gate G2: row level security and isolation, with TWO REAL ORGANIZATIONS and
 * REAL, VERIFIED JWTs from the local GoTrue.
 *
 * The API path is reproduced faithfully: a token is verified with jose (signature,
 * issuer, audience, expiry), its claims are set transaction-locally in
 * `request.jwt.claims`, and the session switches to app_api, as the G4 API will.
 * Every application table × {select, insert, update, delete} × {org A, org B} is
 * checked for 15 principals, each op in its own savepoint. Expected outcomes are
 * derived from the policy floors below, never from observed behaviour.
 * Run: npm run supabase:start && npm run test:db
 */

type Floor = 'viewer' | 'member' | 'manager' | 'admin' | 'owner';
type Rule = Floor | 'none' | 'own';
interface TableRule {
  readonly select: Rule;
  readonly insert: Rule;
  readonly update: Rule;
  readonly delete: Rule;
}
const RANK: Record<Floor, number> = { viewer: 0, member: 1, manager: 2, admin: 3, owner: 4 };
const all = (read: Rule, write: Rule): TableRule => ({
  select: read,
  insert: write,
  update: write,
  delete: write,
});
const readOnly = (read: Rule): TableRule => ({
  select: read,
  insert: 'none',
  update: 'none',
  delete: 'none',
});

/** The designed floors (migration 20261205130000 and the privilege matrix). */
const RULES: Readonly<Record<string, TableRule>> = {
  departments: all('viewer', 'member'),
  employees: all('viewer', 'member'),
  projects: all('viewer', 'member'),
  tasks: all('viewer', 'member'),
  task_dependencies: all('viewer', 'member'),
  meetings: all('viewer', 'member'),
  meeting_participants: all('viewer', 'member'),
  activity: all('viewer', 'member'),
  notifications: all('viewer', 'member'),
  access_profiles: all('viewer', 'admin'),
  approvals: all('viewer', 'member'),
  executions: all('viewer', 'member'),
  agent_configs: all('viewer', 'admin'),
  messages: all('viewer', 'member'),
  plans: all('viewer', 'member'),
  plan_assignments: all('viewer', 'member'),
  organization_settings: all('viewer', 'admin'),
  runs: all('manager', 'manager'),
  provider_configurations: all('admin', 'admin'),
  organizations: { select: 'viewer', insert: 'none', update: 'member', delete: 'none' },
  memberships: readOnly('viewer'),
  profiles: readOnly('own'),
  invitations: readOnly('admin'),
  usage_records: readOnly('admin'),
  credentials_meta: readOnly('admin'),
  command_log: { select: 'own', insert: 'own', update: 'none', delete: 'none' },
  event_outbox: { select: 'none', insert: 'member', update: 'none', delete: 'none' },
};

type Org = 'A' | 'B';
interface Principal {
  readonly label: string;
  readonly dbRole: 'app_api' | 'anon' | 'authenticated' | 'app_worker';
  /**
   * Whose verified claims are set (a user label), or the special values 'none' (no
   * claims) and 'forged-role' (aOwner's claims with a non-user token role).
   */
  readonly claims: string;
}

let client: pg.Client;
let users: Record<string, RealUser>;
const orgId: Record<Org, string> = { A: '', B: '' };
/** Memberships per org: user label → [role, status]. */
const MEMBERS: Record<Org, Record<string, [Floor, string]>> = {
  A: {
    aOwner: ['owner', 'active'],
    aAdmin: ['admin', 'active'],
    aManager: ['manager', 'active'],
    aMember: ['member', 'active'],
    aViewer: ['viewer', 'active'],
    aSuspended: ['manager', 'suspended'],
    aRemoved: ['admin', 'removed'],
    aInvited: ['member', 'invited'],
  },
  B: { bOwner: ['owner', 'active'] },
};
const OWNER_OF: Record<Org, string> = { A: 'aOwner', B: 'bOwner' };

const PRINCIPALS: readonly Principal[] = [
  ...[
    'aOwner',
    'aAdmin',
    'aManager',
    'aMember',
    'aViewer',
    'aSuspended',
    'aRemoved',
    'aInvited',
    'outsider',
    'bOwner',
  ].map((label): Principal => ({ label, dbRole: 'app_api', claims: label })),
  { label: 'no claims', dbRole: 'app_api', claims: 'none' },
  { label: 'service-role claims naming aOwner', dbRole: 'app_api', claims: 'forged-role' },
  { label: 'anon', dbRole: 'anon', claims: 'none' },
  { label: 'authenticated (aOwner token)', dbRole: 'authenticated', claims: 'aOwner' },
  { label: 'app_worker (aOwner claims)', dbRole: 'app_worker', claims: 'aOwner' },
];

type Outcome = 'visible' | 'filtered' | 'allowed' | 'rls' | 'privilege' | `error:${string}`;

function expected(principal: Principal, table: string, op: keyof TableRule, org: Org): Outcome {
  if (principal.dbRole !== 'app_api') return 'privilege';
  const rule = RULES[table]?.[op];
  if (rule === undefined) throw new Error(`No rule for ${table}.${op}`);
  if (rule === 'none') return 'privilege';
  const subject =
    principal.claims === 'none' || principal.claims === 'forged-role' ? null : principal.claims;
  const membership = subject ? MEMBERS[org][subject] : undefined;
  const activeRank = membership?.[1] === 'active' ? RANK[membership[0]] : -1;
  let passes: boolean;
  if (rule === 'own') {
    if (table === 'profiles') {
      // The profile in scope is the org owner's: visible to the owner and to active co-members.
      passes = subject === OWNER_OF[org] || activeRank >= 0;
    } else {
      // command_log rows in scope were written by the org owner: only they read/append them.
      passes = subject === OWNER_OF[org] && activeRank >= (op === 'select' ? 0 : RANK.member);
    }
  } else {
    passes = activeRank >= RANK[rule];
  }
  if (op === 'select') return passes ? 'visible' : 'filtered';
  if (op === 'insert') return passes ? 'allowed' : 'rls';
  return passes ? 'allowed' : 'filtered';
}

interface TableShape {
  readonly name: string;
  readonly insertColumns: string[];
  readonly updateColumn: string;
  scope(org: Org): { sql: string; param: string };
  row: Record<Org, unknown>;
}

const SCOPE_COLUMN = (table: string) =>
  table === 'organizations' ? 'id' : table === 'profiles' ? 'user_id' : 'organization_id';

async function tableShapes(): Promise<TableShape[]> {
  const tables = await client.query<{ name: string; columns: string[] }>(`
    select c.relname as name,
           array(select a.attname::text from pg_attribute a
                  where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attidentity = ''
                  order by a.attnum) as columns
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'app' and c.relkind = 'r' order by 1`);
  const shapes: TableShape[] = [];
  for (const { name, columns } of tables.rows) {
    const scopeColumn = SCOPE_COLUMN(name);
    const scopeValue = (org: Org) =>
      name === 'profiles' ? present(users[OWNER_OF[org]]).id : orgId[org];
    const row = {} as Record<Org, unknown>;
    for (const org of ['A', 'B'] as const) {
      const result = await client.query<{ row: unknown }>(
        `select to_jsonb(t) as row from app.${name} t where ${scopeColumn} = $1 limit 1`,
        [scopeValue(org)],
      );
      row[org] = present(result.rows[0], `a fixture row in app.${name} for org ${org}`).row;
    }
    shapes.push({
      name,
      insertColumns: columns,
      updateColumn:
        name === 'organizations'
          ? 'revision'
          : name === 'profiles'
            ? 'display_name'
            : 'organization_id',
      scope: (org) => ({ sql: `${scopeColumn} = $1`, param: scopeValue(org) }),
      row,
    });
  }
  return shapes;
}

function present<T>(value: T | null | undefined, what = 'value'): T {
  if (value === null || value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

/** Runs `op` as the principal inside a savepoint that is always rolled back. */
async function attempt(
  principal: Principal,
  op: () => Promise<pg.QueryResult>,
): Promise<pg.QueryResult | { error: { code: string; message: string } }> {
  await client.query('savepoint op');
  try {
    if (principal.claims === 'forged-role') {
      const claims = { ...present(users.aOwner).claims, role: 'service_role' };
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify(claims),
      ]);
    } else if (principal.claims !== 'none') {
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify(present(users[principal.claims], principal.claims).claims),
      ]);
    }
    await client.query(`set local role ${principal.dbRole}`);
    return await op();
  } catch (error) {
    const { code = '?', message = '' } = error as { code?: string; message?: string };
    return { error: { code, message } };
  } finally {
    await client.query('rollback to savepoint op');
  }
}

function classify(
  op: keyof TableRule,
  result: pg.QueryResult | { error: { code: string; message: string } },
): Outcome {
  if ('error' in result) {
    if (result.error.code === '42501')
      return result.error.message.includes('row-level security') ? 'rls' : 'privilege';
    if (op === 'insert' && result.error.code === '23505') return 'allowed'; // passed RLS, hit the unique key
    return `error:${result.error.code}`;
  }
  if (op === 'select') return (result.rows[0] as { n: number }).n > 0 ? 'visible' : 'filtered';
  if (op === 'insert') return 'allowed';
  return (result.rowCount ?? 0) > 0 ? 'allowed' : 'filtered';
}

async function fixtures() {
  const state = { A: populatedWorkspace('a'), B: populatedWorkspace('b') };
  orgId.A = state.A.organization.id;
  orgId.B = state.B.organization.id;
  await insertPopulatedOrganization(client, state.A, present(users.aOwner).id);
  await insertPopulatedOrganization(client, state.B, present(users.bOwner).id);
  for (const org of ['A', 'B'] as const) {
    for (const [label, [role, status]] of Object.entries(MEMBERS[org])) {
      if (label === OWNER_OF[org]) continue;
      await addMember(client, orgId[org], present(users[label]).id, role, status);
    }
  }
  for (const user of Object.values(users)) {
    await client.query(`insert into app.profiles (user_id, display_name) values ($1, $2)`, [
      user.id,
      user.email,
    ]);
  }
}

beforeAll(async () => {
  client = await connect();
  const labels = [
    'aOwner',
    'aAdmin',
    'aManager',
    'aMember',
    'aViewer',
    'aSuspended',
    'aRemoved',
    'aInvited',
    'outsider',
    'bOwner',
  ];
  users = {};
  for (const label of labels) users[label] = await realUser(label);
});
afterAll(async () => {
  await client.end();
});

describe('G2: real JWTs are verified before any subject reaches the database', () => {
  it('accepts the real tokens and refuses a tampered or wrong-audience token', async () => {
    const token = present(users.aOwner).accessToken;
    await expect(verifyAccessToken(token)).resolves.toMatchObject({
      sub: present(users.aOwner).id,
      role: 'authenticated',
    });
    const [header, payload, signature] = token.split('.') as [string, string, string];
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as Record<
      string,
      unknown
    >;
    const forged = `${header}.${Buffer.from(JSON.stringify({ ...claims, sub: present(users.bOwner).id })).toString('base64url')}.${signature}`;
    await expect(verifyAccessToken(forged)).rejects.toThrow();
    const { jwtVerify, createRemoteJWKSet } = await import('jose');
    const { apiUrl } = localStack();
    await expect(
      jwtVerify(token, createRemoteJWKSet(new URL(`${apiUrl}/auth/v1/.well-known/jwks.json`)), {
        issuer: `${apiUrl}/auth/v1`,
        audience: 'some-other-audience',
      }),
    ).rejects.toThrow();
  });
});

describe('G2: isolation matrix (every table × operation × organization × principal)', () => {
  let shapes: TableShape[];
  const tally = { checks: 0, mismatches: [] as string[] };

  beforeAll(async () => {
    await client.query('begin');
    await fixtures();
    shapes = await tableShapes();
  });
  afterAll(async () => {
    await client.query('rollback');
    console.log(
      `[G2] isolation matrix: ${String(tally.checks)} checks, ${String(tally.mismatches.length)} mismatches`,
    );
  });

  it('covers every application table with a rule', () => {
    expect(shapes.map((s) => s.name).sort()).toEqual(Object.keys(RULES).sort());
  });

  for (const principal of PRINCIPALS) {
    it(`enforces the designed outcome for ${principal.label}`, async () => {
      const mismatches: string[] = [];
      for (const shape of shapes) {
        for (const org of ['A', 'B'] as const) {
          const scope = shape.scope(org);
          const ops: Record<keyof TableRule, () => Promise<pg.QueryResult>> = {
            select: () =>
              client.query(`select count(*)::int as n from app.${shape.name} where ${scope.sql}`, [
                scope.param,
              ]),
            insert: () =>
              client.query(
                `insert into app.${shape.name} (${shape.insertColumns.join(', ')})
                 select ${shape.insertColumns.join(', ')} from jsonb_populate_record(null::app.${shape.name}, $1::jsonb)`,
                [JSON.stringify(shape.row[org])],
              ),
            update: () =>
              client.query(
                `update app.${shape.name} set ${shape.updateColumn} = ${shape.updateColumn} where ${scope.sql}`,
                [scope.param],
              ),
            delete: () =>
              client.query(`delete from app.${shape.name} where ${scope.sql}`, [scope.param]),
          };
          for (const op of ['select', 'insert', 'update', 'delete'] as const) {
            const want = expected(principal, shape.name, op, org);
            const got = classify(op, await attempt(principal, ops[op]));
            tally.checks += 1;
            if (got !== want)
              mismatches.push(`${shape.name}.${op} @${org}: expected ${want}, got ${got}`);
          }
        }
      }
      tally.mismatches.push(...mismatches);
      expect(mismatches).toEqual([]);
    });
  }
});

describe('G2: an organization that is not active is read-only', () => {
  it('lets members read but not write while the organization is suspended', async () => {
    await client.query('begin');
    try {
      await fixtures();
      await client.query(`update app.organizations set status = 'suspended' where id = $1`, [
        orgId.A,
      ]);
      const owner: Principal = { label: 'aOwner', dbRole: 'app_api', claims: 'aOwner' };
      const read = await attempt(owner, () =>
        client.query(`select count(*)::int as n from app.tasks where organization_id = $1`, [
          orgId.A,
        ]),
      );
      expect(classify('select', read)).toBe('visible');
      const write = await attempt(owner, () =>
        client.query(
          `update app.tasks set organization_id = organization_id where organization_id = $1`,
          [orgId.A],
        ),
      );
      expect(classify('update', write)).toBe('filtered');
      const bump = await attempt(owner, () =>
        client.query(`update app.organizations set revision = revision + 1 where id = $1`, [
          orgId.A,
        ]),
      );
      expect(classify('update', bump)).toBe('filtered');
    } finally {
      await client.query('rollback');
    }
  });
});

describe('G2: every live organization keeps an active owner (checked at commit)', () => {
  const commitCheck = async () => {
    await client.query('set constraints all immediate');
    await client.query('set constraints all deferred');
  };
  const scenario = async (run: () => Promise<unknown>) => {
    await client.query('begin');
    try {
      await fixtures();
      await commitCheck();
      await client.query('savepoint s');
      await run();
      await commitCheck();
      return 'ok';
    } catch (error) {
      return (error as { code?: string }).code ?? 'error';
    } finally {
      await client.query('rollback');
    }
  };
  const ownerOfA = () => present(users.aOwner).id;

  it('refuses demoting, suspending or removing the only owner', async () => {
    expect(
      await scenario(() =>
        client.query(
          `update app.memberships set role = 'admin' where organization_id = $1 and user_id = $2`,
          [orgId.A, ownerOfA()],
        ),
      ),
    ).toBe('P0402');
    expect(
      await scenario(() =>
        client.query(
          `update app.memberships set status = 'suspended' where organization_id = $1 and user_id = $2`,
          [orgId.A, ownerOfA()],
        ),
      ),
    ).toBe('P0402');
    expect(
      await scenario(() =>
        client.query(`delete from app.memberships where organization_id = $1 and user_id = $2`, [
          orgId.A,
          ownerOfA(),
        ]),
      ),
    ).toBe('P0402');
  });

  it('allows a transfer (new owner first) and an organization being deleted', async () => {
    expect(
      await scenario(async () => {
        await client.query(
          `update app.memberships set role = 'owner' where organization_id = $1 and user_id = $2`,
          [orgId.A, present(users.aAdmin).id],
        );
        await client.query(
          `update app.memberships set role = 'admin' where organization_id = $1 and user_id = $2`,
          [orgId.A, ownerOfA()],
        );
      }),
    ).toBe('ok');
    expect(
      await scenario(async () => {
        await client.query(`update app.organizations set status = 'deleted' where id = $1`, [
          orgId.A,
        ]);
        await client.query(`delete from app.memberships where organization_id = $1`, [orgId.A]);
      }),
    ).toBe('ok');
  });

  it('refuses a new organization without an owner', async () => {
    expect(
      await scenario(() =>
        client.query(
          `insert into app.organizations (id, name, slug) values ('org_g2_ownerless', 'X', 'g2-ownerless')`,
        ),
      ),
    ).toBe('P0402');
  });
});

describe('G2: PostgREST gives a real user no application data (W2)', () => {
  it('refuses every application path with a real user token', async () => {
    const { apiUrl, anonKey } = localStack();
    const token = present(users.aOwner).accessToken;
    const results: string[] = [];
    for (const [path, headers] of [
      ['/rest/v1/tasks', {}],
      ['/rest/v1/memberships', { 'Accept-Profile': 'app' }],
      ['/rest/v1/organizations', { 'Accept-Profile': 'app' }],
      ['/rest/v1/rpc/is_member', { 'Content-Profile': 'app' }],
    ] as const) {
      const response = await fetch(`${apiUrl}${path}`, {
        method: path.includes('/rpc/') ? 'POST' : 'GET',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...headers,
        },
        ...(path.includes('/rpc/')
          ? { body: JSON.stringify({ p_org: orgId.A || 'org_x', p_min_role: 'viewer' }) }
          : {}),
      });
      await response.text();
      results.push(`${path} ${String(response.status)}`);
      expect(response.status, path).not.toBe(200);
      expect([404, 406]).toContain(response.status);
    }
    expect(results).toHaveLength(4);
  });
});

describe('G2: the matrix detects broken policies (mutation test, rolled back)', () => {
  it('flags a cross-organization leak and an over-broad write grant', async () => {
    await client.query('begin');
    try {
      await fixtures();
      // Mutation 1: a policy that lets app_api read every organization's tasks.
      await client.query(
        `create policy g2_mutant_leak on app.tasks for select to app_api using (true)`,
      );
      // Mutation 2: let app_api insert memberships freely.
      await client.query(`grant insert on app.memberships to app_api`);
      await client.query(
        `create policy g2_mutant_join on app.memberships for insert to app_api with check (true)`,
      );
      const outsider = present(PRINCIPALS.find((p) => p.label === 'outsider'));
      const viewer = present(PRINCIPALS.find((p) => p.label === 'aViewer'));
      const leak = classify(
        'select',
        await attempt(outsider, () =>
          client.query(`select count(*)::int as n from app.tasks where organization_id = $1`, [
            orgId.A,
          ]),
        ),
      );
      expect(expected(outsider, 'tasks', 'select', 'A')).toBe('filtered');
      expect(leak).toBe('visible'); // the matrix would report this mismatch
      const join = classify(
        'insert',
        await attempt(viewer, () =>
          client.query(
            `insert into app.memberships (organization_id, user_id, role, status) values ($1, $2, 'owner', 'active')`,
            [orgId.B, present(users.aViewer).id],
          ),
        ),
      );
      expect(expected(viewer, 'memberships', 'insert', 'B')).toBe('privilege');
      expect(join).toBe('allowed'); // the matrix would report this mismatch too
    } finally {
      await client.query('rollback');
    }
  });
});
