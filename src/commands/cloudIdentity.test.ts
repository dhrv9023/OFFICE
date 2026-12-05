import { describe, expect, it } from 'vitest';
import { createCommands } from '@/commands/createCommands';
import { createSequentialIdGenerator } from '@/domain/ids';
import {
  localContext,
  type AuthorizationContext,
  type Principal,
} from '@/domain/rules/authorization';
import { claimOrganization } from '@/domain/rules/organization';
import { createSeedWorkspace } from '@/domain/seed';
import { USER_ACTOR, type Actor, type WorkspaceState } from '@/domain/types';
import { createTestClock } from '@/test/harness';

/*
 * Phase 2.9 preparation: the cloud must never run a human's command as the
 * browser's `local_operator` (the unauthenticated owner of a local workspace).
 *
 * `createCommands` defaults `resolveContext` to `localContext`, which maps every
 * `user` actor to `local_operator`. That default is correct for local mode and
 * fatal for a server. These tests pin, on the existing command layer:
 *   1. the hazard: without an injected resolver a human is the owner;
 *   2. with an injected resolver, the default is never consulted: a verified
 *      viewer is refused what the local operator would be allowed;
 *   3. an injected resolver that cannot produce a verified identity fails the
 *      command explicitly and changes nothing (no silent fallback);
 *   4. a user principal without a membership row is refused.
 * The server-side factory that makes the resolver mandatory does not exist yet;
 * its contract test is documented in docs/PHASE_2_9_WORKER_SECURITY_DESIGN.md §9
 * as NOT YET EXECUTABLE.
 */

const claimed = (): WorkspaceState =>
  claimOrganization(createSeedWorkspace(), () => 'org_cloud_identity', '2026-12-05T00:00:00.000Z');

function commandLayer(
  resolveContext?: (actor: Actor, state: WorkspaceState) => AuthorizationContext,
) {
  let state = claimed();
  const seen: Principal['kind'][] = [];
  const store = {
    getState: () => state,
    setState: (next: WorkspaceState) => {
      state = next;
    },
  };
  const bound = createCommands({
    store,
    clock: createTestClock(),
    ids: createSequentialIdGenerator(),
    ...(resolveContext
      ? {
          resolveContext: (actor: Actor, current: WorkspaceState) => {
            const context = resolveContext(actor, current);
            seen.push(context.principal.kind);
            return context;
          },
        }
      : {}),
  });
  return { commands: bound.commands, state: () => state, seen };
}

const verifiedUser =
  (role: 'viewer' | 'manager', membership = true) =>
  (_actor: Actor, state: WorkspaceState): AuthorizationContext => ({
    organizationId: state.organization.id,
    principal: {
      kind: 'user',
      userId: 'user_verified',
      membership: membership
        ? {
            organizationId: state.organization.id,
            userId: 'user_verified',
            role,
            status: 'active',
            joinedAt: '2026-12-01T00:00:00.000Z',
          }
        : null,
    },
  });

describe('cloud identity never falls back to local_operator (Phase 2.9 preparation)', () => {
  it('the default resolver makes every human the local operator (the hazard the server must avoid)', () => {
    const state = claimed();
    expect(localContext(USER_ACTOR, state).principal.kind).toBe('local_operator');
    // Under the default, a manager-level command succeeds with no identity at all.
    expect(commandLayer().commands.createProject(USER_ACTOR, { name: 'Site' }).ok).toBe(true);
  });

  it('an injected verified viewer is refused what the local operator would be allowed', () => {
    const layer = commandLayer(verifiedUser('viewer'));
    const before = layer.state();
    expect(layer.commands.createProject(USER_ACTOR, { name: 'Site' })).toMatchObject({
      ok: false,
      error: { code: 'not_authorized', layer: 'role' },
    });
    expect(layer.state()).toBe(before);
    // The injected resolver was consulted, and it never produced local_operator.
    expect(layer.seen).toEqual(['user']);
  });

  it('an injected verified manager is allowed, still as a user principal', () => {
    const layer = commandLayer(verifiedUser('manager'));
    expect(layer.commands.createProject(USER_ACTOR, { name: 'Site' }).ok).toBe(true);
    expect(layer.seen).not.toContain('local_operator');
  });

  it('a resolver without a verified identity fails explicitly and changes nothing', () => {
    const layer = commandLayer(() => {
      throw new Error('No verified identity for this request.');
    });
    const before = layer.state();
    expect(() => layer.commands.createProject(USER_ACTOR, { name: 'Site' })).toThrow(
      'No verified identity',
    );
    expect(layer.state()).toBe(before);
  });

  it('a user principal without a membership row is refused at the membership layer', () => {
    const layer = commandLayer(verifiedUser('manager', false));
    expect(layer.commands.createProject(USER_ACTOR, { name: 'Site' })).toMatchObject({
      ok: false,
      error: { code: 'not_authorized', layer: 'membership' },
    });
  });
});
