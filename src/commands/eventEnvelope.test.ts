import { describe, expect, it } from 'vitest';
import type { OrganizationId } from '@/domain/ids';
import { USER_ACTOR } from '@/domain/types';
import { DEPT, EMP } from '@/test/factories';
import { createHarness, unwrap } from '@/test/harness';
import {
  acceptEnvelopes,
  envelopeActivity,
  envelopeWorkforceEvent,
  kindOfId,
} from '@/domain/rules/events';

/* Phase 2.8: the event envelope over the existing audit log and workforce events. */

const ORG = 'org_a' as OrganizationId;

describe('tenant-safe event envelope (Phase 2.8)', () => {
  it('wraps real audit events with organization, actor, target, correlation and idempotency', () => {
    const h = createHarness();
    const project = unwrap(h.commands.createProject(USER_ACTOR, { name: 'Site' }));
    unwrap(
      h.commands.createTask(USER_ACTOR, {
        projectId: project.id,
        departmentId: DEPT.design,
        title: 'Design',
        assigneeId: EMP.sarah,
      }),
    );
    const envelopes = h.state().activity.map((event) => envelopeActivity(ORG, event));
    expect(envelopes.length).toBeGreaterThanOrEqual(2);
    for (const envelope of envelopes) {
      expect(envelope.organizationId).toBe(ORG);
      expect(envelope.actor).toEqual({ kind: 'user', id: 'user' });
      expect(envelope.correlationId).toBe(project.id);
      expect(envelope.idempotencyKey).toBe(`${ORG}:activity:${envelope.id}`);
    }
    const created = envelopes.find((envelope) => envelope.type === 'task.created');
    expect(created?.target?.kind).toBe('task');
    // Re-wrapping the same event gives the same envelope (stable keys).
    expect(h.state().activity.map((event) => envelopeActivity(ORG, event))).toEqual(envelopes);
  });

  it('wraps workforce events with their stable dedupe key', () => {
    const envelope = envelopeWorkforceEvent(
      ORG,
      {
        key: 'plan-draft:cpl_1',
        type: 'info',
        title: 'A coordination plan is ready for review',
        message: '…',
        relatedEntityId: 'cpl_1',
      },
      '2026-12-04T00:00:00.000Z',
    );
    expect(envelope).toMatchObject({
      type: 'workforce.plan-draft',
      target: { kind: 'plan', id: 'cpl_1' },
      idempotencyKey: `${ORG}:workforce:plan-draft:cpl_1`,
      actor: { kind: 'system' },
    });
  });

  it('a consumer refuses another organization’s events and drops redeliveries', () => {
    const h = createHarness();
    unwrap(h.commands.createProject(USER_ACTOR, { name: 'Site' }));
    const [event] = h.state().activity;
    if (!event) throw new Error('no event');
    const mine = envelopeActivity(ORG, event);
    const theirs = envelopeActivity('org_b', event);
    expect(acceptEnvelopes(ORG, [mine, theirs], new Set())).toMatchObject({
      ok: false,
      error: { code: 'tenant_boundary' },
    });
    expect(acceptEnvelopes(ORG, [mine, mine], new Set())).toMatchObject({
      ok: true,
      value: [mine],
    });
    expect(acceptEnvelopes(ORG, [mine], new Set([mine.idempotencyKey]))).toEqual({
      ok: true,
      value: [],
    });
  });

  it('derives target kinds from id prefixes', () => {
    expect(kindOfId('task_1')).toBe('task');
    expect(kindOfId('run_x')).toBe('run');
    expect(kindOfId('nonsense')).toBe('unknown');
  });
});
