import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { createCommands } from '@/commands/createCommands';
import { createSequentialIdGenerator } from '@/domain/ids';
import { claimOrganization } from '@/domain/rules/organization';
import { diffWorkspace, WORKSPACE_COLLECTIONS } from '@/domain/rules/tenancy';
import { createSeedWorkspace } from '@/domain/seed';
import { USER_ACTOR, type WorkspaceState } from '@/domain/types';
import { DEPT, EMP } from '@/test/factories';
import { createTestClock, present, unwrap } from '@/test/harness';
import { connect, localStack } from './localStack';
import {
  discoverReferenceFields,
  REFERENCE_STORAGE,
  STRUCTURAL_FOREIGN_KEYS,
  type LiveReference,
} from './referenceCatalog';
import {
  applyChangeSetRows,
  COLLECTION_TABLES,
  entitiesOf,
  insertWorkspace,
  ORDERED_TABLES,
  readCollection,
} from './workspaceRows';

/*
 * Phase 2.9 gate G1 (schema, roles, catalog), the parts that need TypeScript or HTTP:
 *   §4.8 every LIVE reference has its composite deferrable FK; HISTORY references have none;
 *   §4.9 PostgREST exposes no application schema (W2);
 *   real command handlers' change sets are accepted by the schema, and what the
 *   schema must refuse (cross-organization or dangling live references, column/body
 *   drift, key material) is refused.
 * Every test runs in a transaction that is ROLLED BACK. Commit-time (deferred) checks
 * are forced with SET CONSTRAINTS ALL IMMEDIATE.
 * Run: npm run supabase:start && npm run test:db
 */

let client: pg.Client;
beforeAll(async () => {
  client = await connect();
});
afterAll(async () => {
  await client.end();
});

interface ForeignKey {
  readonly table: string;
  readonly columns: string[];
  readonly referencedTable: string;
  readonly referencedColumns: string[];
  readonly deferrable: boolean;
  readonly deferred: boolean;
}

async function applicationForeignKeys(): Promise<ForeignKey[]> {
  const result = await client.query<ForeignKey>(`
    select c.conrelid::regclass::text as "table",
           array(select a.attname::text from unnest(c.conkey) with ordinality k(n, i)
                  join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n order by k.i) as columns,
           c.confrelid::regclass::text as "referencedTable",
           array(select a.attname::text from unnest(c.confkey) with ordinality k(n, i)
                  join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.n order by k.i) as "referencedColumns",
           c.condeferrable as deferrable, c.condeferred as deferred
      from pg_constraint c join pg_namespace n on n.oid = c.connamespace
     where c.contype = 'f' and n.nspname = 'app'`);
  return result.rows;
}

const isLiveForeignKey = (fk: ForeignKey, ref: LiveReference) =>
  fk.table === `app.${ref.table}` &&
  fk.referencedTable === `app.${ref.references}` &&
  fk.columns.join() === `organization_id,${ref.column}` &&
  fk.referencedColumns.join() ===
    (ref.references === 'credentials_meta'
      ? 'organization_id,credential_ref'
      : 'organization_id,id');

describe('G1 §4.8: foreign keys match the TypeScript reference classification', () => {
  it('classifies every field REFERENCES can produce, and nothing else', () => {
    const discovered = [...discoverReferenceFields()].sort();
    expect(discovered).toEqual(Object.keys(REFERENCE_STORAGE).sort());
  });

  it('gives every live reference a composite (organization_id, ref) foreign key, deferrable initially deferred', async () => {
    const fks = await applicationForeignKeys();
    const live = [
      ...Object.values(REFERENCE_STORAGE).filter((r): r is LiveReference => r.class === 'live'),
      ...STRUCTURAL_FOREIGN_KEYS,
    ];
    const missing = live.filter((ref) => !fks.some((fk) => isLiveForeignKey(fk, ref)));
    expect(missing).toEqual([]);
    const notDeferred = fks.filter(
      (fk) => fk.columns.length > 1 && !(fk.deferrable && fk.deferred),
    );
    expect(notDeferred).toEqual([]);
  });

  it('gives history references no foreign key', async () => {
    const fks = await applicationForeignKeys();
    for (const ref of Object.values(REFERENCE_STORAGE)) {
      if (ref.class !== 'history' || ref.storage === 'body') continue;
      const { table, column } = ref.storage;
      expect(
        fks.filter((fk) => fk.table === `app.${table}` && fk.columns.includes(column)),
        `${table}.${column}`,
      ).toEqual([]);
    }
  });

  it('has no foreign key beyond the classified ones, tenant ownership and auth.users', async () => {
    const fks = await applicationForeignKeys();
    const live = [
      ...Object.values(REFERENCE_STORAGE).filter((r): r is LiveReference => r.class === 'live'),
      ...STRUCTURAL_FOREIGN_KEYS,
    ];
    const unexpected = fks.filter(
      (fk) =>
        !live.some((ref) => isLiveForeignKey(fk, ref)) &&
        !(fk.referencedTable === 'app.organizations' && fk.columns.join() === 'organization_id') &&
        fk.referencedTable !== 'auth.users',
    );
    expect(unexpected).toEqual([]);
  });

  it('stores every workspace collection in its own tenant table', async () => {
    const tables = await client.query<{ name: string }>(
      `select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'app' and c.relkind = 'r'`,
    );
    const names = tables.rows.map((row) => row.name);
    for (const collection of WORKSPACE_COLLECTIONS) {
      expect(names, collection).toContain(COLLECTION_TABLES[collection].table);
    }
  });
});

describe('G1 §4.9: PostgREST exposes no application schema (W2)', () => {
  it('does not list an application schema in the API configuration', () => {
    const config = readFileSync('supabase/config.jsonc', 'utf8');
    const match = /"api"\s*:\s*\{[\s\S]*?"schemas"\s*:\s*\[([^\]]*)\]/.exec(config);
    const schemas = present(match?.[1], 'api.schemas')
      .split(',')
      .map((s) => s.trim().replace(/"/g, ''))
      .filter(Boolean);
    expect(schemas).not.toContain('app');
    expect(
      schemas.some((s) => ['app', 'app_private', 'api_private', 'worker_api'].includes(s)),
    ).toBe(false);
  });

  it('answers no application data over HTTP, with or without a schema profile', async () => {
    const { apiUrl, anonKey } = localStack();
    for (const [path, headers] of [
      ['/rest/v1/tasks', {}],
      ['/rest/v1/organizations', {}],
      ['/rest/v1/tasks', { 'Accept-Profile': 'app' }],
      ['/rest/v1/memberships', { 'Accept-Profile': 'app' }],
    ] as const) {
      const response = await fetch(`${apiUrl}${path}`, {
        headers: { apikey: anonKey, ...headers },
      });
      const text = await response.text();
      expect(
        response.status,
        `${path} ${JSON.stringify(headers)} → ${text.slice(0, 120)}`,
      ).not.toBe(200);
      expect([404, 406]).toContain(response.status);
    }
  });
});

describe('G1: the schema accepts what real command handlers produce', () => {
  beforeEach(async () => {
    await client.query('begin');
  });
  afterEach(async () => {
    await client.query('rollback');
  });

  /** A claimed workspace and the real command layer over it (fixture building only). */
  const organization = (suffix: string) => {
    const claimed = claimOrganization(
      createSeedWorkspace(),
      () => `org_g1_${suffix}_${String(Date.now())}`,
      '2026-12-05T00:00:00.000Z',
    );
    // Slugs are unique per deployment; every local workspace starts as "my-company"
    // (finding for G6: the server must assign the slug on migration).
    let state: WorkspaceState = {
      ...claimed,
      organization: { ...claimed.organization, slug: `g1-${suffix}-${String(Date.now())}` },
    };
    const bound = createCommands({
      store: {
        getState: () => state,
        setState: (next: WorkspaceState) => {
          state = next;
        },
      },
      clock: createTestClock(),
      ids: createSequentialIdGenerator(),
    });
    return { ...bound, state: () => state };
  };

  /**
   * Runs the commit-time (deferred) checks now, then defers again: SET CONSTRAINTS
   * lasts for the rest of the transaction, and later steps rely on deferral.
   */
  const committable = async () => {
    await client.query('set constraints all immediate');
    await client.query('set constraints all deferred');
  };

  it('applies a realistic command history and stores exactly the resulting state', async () => {
    const org = organization('history');
    const id = org.state().organization.id;
    await insertWorkspace(client, org.state());
    await committable();

    let applied = 0;
    const step = async (run: () => void) => {
      const previous = org.state();
      run();
      await applyChangeSetRows(client, id, diffWorkspace(previous, org.state()));
      await committable();
      applied += 1;
    };
    const c = org.commands;
    let projectId = '';
    await step(() => {
      projectId = unwrap(c.createProject(USER_ACTOR, { name: 'Relaunch' })).id;
    });
    let first = '';
    await step(() => {
      first = unwrap(
        c.createTask(USER_ACTOR, {
          projectId: projectId as never,
          departmentId: DEPT.design,
          title: 'Design',
          assigneeId: EMP.sarah,
        }),
      ).id;
    });
    await step(() => {
      unwrap(
        c.createTask(USER_ACTOR, {
          projectId: projectId as never,
          departmentId: DEPT.frontend,
          title: 'Build',
          assigneeId: EMP.ryan,
          dependencies: [first as never],
        }),
      );
    });
    await step(() => {
      unwrap(c.changeTaskStatus(USER_ACTOR, { taskId: first as never, status: 'in_progress' }));
    });
    await step(() => {
      unwrap(
        c.scheduleMeeting(USER_ACTOR, {
          title: 'Kickoff',
          participantIds: [EMP.alex, EMP.sarah],
          roomId: 'room_meeting',
          startsAt: '2026-02-02T10:00',
          durationMinutes: 30,
          projectId: projectId as never,
        }),
      );
    });
    await step(() => {
      unwrap(c.sendMessage(USER_ACTOR, { to: EMP.alex, body: 'Please review the plan.' }));
    });
    await step(() => {
      unwrap(
        c.createPlan(USER_ACTOR, {
          objective: 'Ship the relaunch',
          projectId: projectId as never,
          assignments: [{ id: 'a1', title: 'API', employeeId: EMP.daniel }],
        }),
      );
    });
    // An AI employee's request under the approval floor: approval + execution (a live cycle).
    await step(() => {
      unwrap(c.updateAccessProfile(USER_ACTOR, { employeeId: EMP.alex, status: 'active' }));
    });
    await step(() => {
      unwrap(
        org.gatewayFor(EMP.alex).request(
          {
            type: 'createTask',
            input: { projectId, departmentId: DEPT.management, title: 'Agent task' },
          } as never,
          { requestId: 'g1-request-1' },
        ),
      );
    });
    const approval = present(org.state().approvals.find((a) => a.status === 'pending'));
    await step(() => {
      unwrap(c.approveRequest(USER_ACTOR, { approvalId: approval.id }));
    });
    // Deletions: a task others depend on, then the whole project (tasks cascade in the domain).
    await step(() => {
      unwrap(c.deleteTask(USER_ACTOR, { taskId: first as never }));
    });
    await step(() => {
      unwrap(c.deleteProject(USER_ACTOR, { projectId: projectId as never }));
    });
    await step(() => {
      unwrap(c.updateWorkspaceSettings(USER_ACTOR, { patch: { approvalExpiryMinutes: 90 } }));
    });
    expect(applied).toBe(13);

    // The database now holds exactly the command layer's state.
    for (const collection of WORKSPACE_COLLECTIONS) {
      const stored = await readCollection(client, id, collection);
      const expected = JSON.parse(JSON.stringify(entitiesOf(org.state(), collection))) as unknown[];
      const spec = COLLECTION_TABLES[collection];
      if (ORDERED_TABLES.has(spec.table)) {
        expect(stored, collection).toEqual(expected);
      } else {
        const byKey = (items: unknown[]) =>
          [...(items as Record<string, unknown>[])].sort((a, b) =>
            String(a[spec.key]).localeCompare(String(b[spec.key])),
          );
        expect(byKey(stored), collection).toEqual(byKey(expected));
      }
    }
  });

  it('refuses a live reference into another organization', async () => {
    const a = organization('a');
    const b = organization('b');
    await insertWorkspace(client, a.state());
    await insertWorkspace(client, b.state());
    const foreignProject = unwrap(b.commands.createProject(USER_ACTOR, { name: 'B secret' })).id;
    await client.query(
      `insert into app.projects (organization_id, id, body) values ($1, $2, $3::jsonb)`,
      [
        b.state().organization.id,
        foreignProject,
        JSON.stringify(b.state().projects[foreignProject]),
      ],
    );
    await committable();
    // Org A's task pointing at org B's project id: the composite key (A, id) does not exist.
    const task = {
      id: 'tsk_g1_forged',
      projectId: foreignProject,
      departmentId: DEPT.design,
      assigneeId: null,
    };
    await expect(
      (async () => {
        await client.query('savepoint s');
        await client.query(
          `insert into app.tasks (organization_id, id, project_id, department_id, assignee_id, body)
           values ($1, $2, $3, $4, null, $5::jsonb)`,
          [
            a.state().organization.id,
            task.id,
            task.projectId,
            task.departmentId,
            JSON.stringify(task),
          ],
        );
        await committable();
      })(),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('refuses a committed state with a dangling live reference', async () => {
    const org = organization('dangling');
    const id = org.state().organization.id;
    await insertWorkspace(client, org.state());
    const apply = async (run: () => void) => {
      const previous = org.state();
      run();
      await applyChangeSetRows(client, id, diffWorkspace(previous, org.state()));
    };
    let project = '';
    await apply(() => {
      project = unwrap(org.commands.createProject(USER_ACTOR, { name: 'P' })).id;
    });
    await apply(() => {
      unwrap(
        org.commands.createTask(USER_ACTOR, {
          projectId: project as never,
          departmentId: DEPT.design,
          title: 'T',
        }),
      );
    });
    await committable();
    // Delete the project row but keep its task: the task's live reference dangles.
    await client.query(`delete from app.projects where organization_id = $1 and id = $2`, [
      id,
      project,
    ]);
    await expect(committable()).rejects.toMatchObject({ code: '23503' });
  });

  it('accepts a history reference to an entity that no longer exists', async () => {
    const org = organization('history-ref');
    await insertWorkspace(client, org.state());
    const event = {
      id: 'act_g1_gone',
      projectId: 'prj_deleted_long_ago',
      taskId: null,
      employeeId: null,
      meetingId: null,
    };
    await client.query(
      `insert into app.activity (organization_id, id, project_id, body) values ($1, $2, $3, $4::jsonb)`,
      [org.state().organization.id, event.id, event.projectId, JSON.stringify(event)],
    );
    await expect(committable()).resolves.toBeUndefined();
  });

  it('refuses a reference column that disagrees with the body', async () => {
    const org = organization('drift');
    await insertWorkspace(client, org.state());
    const employee = present(org.state().employees[EMP.sarah], 'a seeded employee');
    const other = employee.departmentId === DEPT.qa ? DEPT.design : DEPT.qa;
    await expect(
      client.query(
        `update app.employees set department_id = $3 where organization_id = $1 and id = $2`,
        [org.state().organization.id, employee.id, other],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('refuses key material in a provider configuration body', async () => {
    const org = organization('keys');
    await insertWorkspace(client, org.state());
    const config = { id: 'pcfg_1', mode: 'byok', credentialRef: null, apiKey: 'not-a-real-key' };
    await expect(
      client.query(
        `insert into app.provider_configurations (organization_id, id, mode, credential_ref, body)
         values ($1, $2, 'byok', null, $3::jsonb)`,
        [org.state().organization.id, config.id, JSON.stringify(config)],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
