import type { DomainError, DomainResult } from '../errors';
import type { EmployeeId } from '../ids';
import { err } from '../result';
import type { ActionType } from '../types/access';
import { SYSTEM_ACTOR, USER_ACTOR, type Actor } from '../types/actor';
import {
  LEAST_ROLE_FOR,
  roleAtLeast,
  type OrganizationId,
  type OrganizationMembership,
  type OrganizationRole,
} from '../types/organization';
import type { WorkspaceState } from '../types/workspace';
import { authorize, type Authorization } from './access';

/*
 * Authorization (Phase 2.8): five separate questions, never one boolean.
 *
 *   1. identity     Who is asking? (a principal of a known kind)
 *   2. membership   Do they belong to the organization whose data this is, and
 *                   is the request aimed at that organization? (a forged or
 *                   stale organization is refused here)
 *   3. role         Is their organization role enough for this operation?
 *                   (humans only; an AI employee has no role)
 *   4. permission   For an AI employee: do their grants allow it, in scope?
 *      + approval   ...and does it need the founder first? (Phase 1.8 floor)
 *   5. ownership    Does the result stay inside the organization? Checked on
 *                   the resulting change set, after the handler (rules/tenancy.ts).
 *
 * LOCAL TODAY: the only human principal is the local operator: the person at
 * this browser, unauthenticated, acting as owner of this browser's own
 * workspace. That is not identity and not security: anyone at the browser is
 * the operator. Cloud: the server builds the context from a verified session
 * and the membership row; the database enforces the same boundary with RLS.
 * Client-side checks are never the security boundary.
 */

export type Principal =
  /** The person at this browser (local mode). Not authenticated. */
  | { readonly kind: 'local_operator' }
  /** An authenticated user (cloud; the server verifies the session). */
  | {
      readonly kind: 'user';
      readonly userId: string;
      /** Their membership of the requested organization, or null if none. */
      readonly membership: OrganizationMembership | null;
    }
  /** An AI employee, through the gateway. Governed by its grants, not by a role. */
  | { readonly kind: 'employee'; readonly employeeId: EmployeeId }
  /** Housekeeping (expiring approvals). */
  | { readonly kind: 'system' };

export interface AuthorizationContext {
  readonly principal: Principal;
  /** The organization the request is aimed at (cloud: from the route, never trusted alone). */
  readonly organizationId: OrganizationId;
}

/** The local context for an actor of the existing command API. */
export function localContext(
  actor: Actor,
  state: Pick<WorkspaceState, 'organization'>,
): AuthorizationContext {
  const principal: Principal =
    actor.kind === 'user'
      ? { kind: 'local_operator' }
      : actor.kind === 'agent'
        ? { kind: 'employee', employeeId: actor.employeeId }
        : { kind: 'system' };
  return { principal, organizationId: state.organization.id };
}

const denied = (layer: 'identity' | 'membership' | 'role', message: string): DomainError => ({
  code: 'not_authorized',
  layer,
  message,
});

/** The role a principal acts with in the requested organization, or null. */
export function effectiveRole(principal: Principal): OrganizationRole | null {
  if (principal.kind === 'local_operator') return 'owner';
  if (principal.kind === 'user') return principal.membership?.role ?? null;
  return null;
}

const actorOf = (principal: Principal): Actor =>
  principal.kind === 'employee'
    ? { kind: 'agent', employeeId: principal.employeeId }
    : principal.kind === 'system'
      ? SYSTEM_ACTOR
      : USER_ACTOR;

/**
 * Layers 1–4 for one operation (4 = permissions; the command layer then applies
 * the approval requirement they report). Layer 5 (ownership of the result) needs the
 * handler's output: the command layer checks it after running the handler.
 */
export function authorizeRequest(
  context: AuthorizationContext,
  state: WorkspaceState,
  type: ActionType,
  input: unknown,
): DomainResult<Authorization> {
  const { principal } = context;
  // 1. Identity.
  if (principal.kind === 'user' && principal.userId.trim() === '') {
    return err(denied('identity', 'The request has no authenticated user.'));
  }
  // 2. Membership, and the organization the data belongs to.
  if (context.organizationId !== state.organization.id) {
    return err(
      denied(
        'membership',
        'The request is aimed at another organization than this data belongs to.',
      ),
    );
  }
  if (principal.kind === 'user') {
    const membership = principal.membership;
    if (membership?.organizationId !== context.organizationId) {
      return err(denied('membership', 'You are not a member of this organization.'));
    }
    if (membership.status !== 'active') {
      return err(denied('membership', `Your membership is ${membership.status}.`));
    }
  }
  // An AI employee's membership is being an employee of THIS workspace: the
  // Phase 1.8 actor check (layer 4) refuses any other one as an invalid actor.
  // 3. Role (humans).
  const role = effectiveRole(principal);
  if (principal.kind === 'user' || principal.kind === 'local_operator') {
    const least = LEAST_ROLE_FOR[type];
    if (role === null || !roleAtLeast(role, least)) {
      return err(
        denied('role', `This needs the ${least} role or higher; you are ${role ?? 'no member'}.`),
      );
    }
  }
  // 4. Permissions (the existing Phase 1.8 rules, unchanged). The approval
  // requirement they report is applied by the command layer (authorizeAction).
  return authorize(state, actorOf(principal), type, input);
}
