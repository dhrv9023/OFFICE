import { ID_PREFIXES, type EntityKind, type OrganizationId } from '../ids';
import type { ActivityEvent, ActivityEventType } from '../types/activity';
import { err, ok, type Result } from '../result';
import type { WorkforceEvent } from './workforceEvents';

/*
 * The tenant-safe event envelope (Phase 2.8). NOT a second event system: the
 * audit log (ActivityEvent) and the founder's attention events (WorkforceEvent)
 * stay what they are. The envelope is how either leaves the workspace (an
 * outbox row, a webhook, a realtime channel), with what a multi-tenant consumer
 * needs: the organization, who did it, to what, a correlation key, and an
 * idempotency key so a redelivery is recognised.
 */

export const EVENT_ENVELOPE_VERSION = 1;

export interface EventEnvelope {
  readonly version: typeof EVENT_ENVELOPE_VERSION;
  /** Unique within the organization (the source event's own id or key). */
  readonly id: string;
  readonly organizationId: OrganizationId;
  readonly source: 'activity' | 'workforce';
  readonly type: ActivityEventType | `workforce.${string}`;
  readonly actor: { readonly kind: 'user' | 'system' | 'employee'; readonly id: string };
  readonly target: { readonly kind: EntityKind | 'unknown'; readonly id: string } | null;
  readonly occurredAt: string;
  /** Groups the events of one piece of work (a project, a meeting, a plan). */
  readonly correlationId: string;
  /** Same event delivered twice → same key. Scoped by organization. */
  readonly idempotencyKey: string;
  readonly summary: string;
}

const PREFIX_TO_KIND = new Map<string, EntityKind>(
  Object.entries(ID_PREFIXES).map(([kind, prefix]) => [prefix, kind as EntityKind]),
);

export function kindOfId(id: string): EntityKind | 'unknown' {
  return PREFIX_TO_KIND.get(id.slice(0, id.indexOf('_'))) ?? 'unknown';
}

const target = (id: string | null) => (id === null ? null : { kind: kindOfId(id), id });

export function envelopeActivity(
  organizationId: OrganizationId,
  event: ActivityEvent,
): EventEnvelope {
  const subject = event.taskId ?? event.meetingId ?? event.projectId ?? event.employeeId;
  return {
    version: EVENT_ENVELOPE_VERSION,
    id: event.id,
    organizationId,
    source: 'activity',
    type: event.eventType,
    actor:
      event.actorId === 'user' || event.actorId === 'system'
        ? { kind: event.actorId, id: event.actorId }
        : { kind: 'employee', id: event.actorId },
    target: target(subject),
    occurredAt: event.timestamp,
    correlationId: event.projectId ?? event.meetingId ?? subject ?? event.id,
    idempotencyKey: `${organizationId}:activity:${event.id}`,
    summary: event.description,
  };
}

export function envelopeWorkforceEvent(
  organizationId: OrganizationId,
  event: WorkforceEvent,
  occurredAt: string,
): EventEnvelope {
  return {
    version: EVENT_ENVELOPE_VERSION,
    id: event.key,
    organizationId,
    source: 'workforce',
    type: `workforce.${event.key.slice(0, event.key.indexOf(':'))}`,
    actor: { kind: 'system', id: 'system' },
    target: target(event.relatedEntityId),
    occurredAt,
    correlationId: event.relatedEntityId ?? event.key,
    idempotencyKey: `${organizationId}:workforce:${event.key}`,
    summary: event.title,
  };
}

/**
 * What a consumer for one organization accepts: only its own events, and each
 * once. Returns the envelopes to deliver; `seen` holds idempotency keys already
 * delivered (cloud: a unique index on the outbox).
 */
export function acceptEnvelopes(
  organizationId: OrganizationId,
  envelopes: readonly EventEnvelope[],
  seen: ReadonlySet<string>,
): Result<EventEnvelope[], { readonly code: 'tenant_boundary'; readonly message: string }> {
  const foreign = envelopes.find((envelope) => envelope.organizationId !== organizationId);
  if (foreign) {
    return err({
      code: 'tenant_boundary',
      message: `Event ${foreign.id} belongs to another organization.`,
    });
  }
  const fresh: EventEnvelope[] = [];
  const keys = new Set(seen);
  for (const envelope of envelopes) {
    if (keys.has(envelope.idempotencyKey)) continue;
    keys.add(envelope.idempotencyKey);
    fresh.push(envelope);
  }
  return ok(fresh);
}
