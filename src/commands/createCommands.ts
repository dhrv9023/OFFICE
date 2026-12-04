import { localContext, type AuthorizationContext } from '@/domain/rules/authorization';
import { checkChangeBoundary } from '@/domain/rules/tenancy';
import type { Clock } from '@/domain/clock';
import type { DomainResult } from '@/domain/errors';
import type { ApprovalId, EmployeeId, ExecutionId, IdGenerator, RunId } from '@/domain/ids';
import { checkRunUpdate, validateRunInWorkspace } from '@/domain/rules/runs';
import { err, ok } from '@/domain/result';
import {
  isTerminalRunStatus,
  RUN_LIMITS,
  type Actor,
  type ActionType,
  type Execution,
  type RequestedAction,
  type Run,
  type WorkspaceState,
} from '@/domain/types';
import {
  approveRequest,
  cancelRequest,
  expireApprovals,
  rejectRequest,
  requestAction,
  retryExecution,
  type ActionRequest,
  type DecisionInput,
  type DecisionOutcome,
  type ExecutionOutcome,
} from './execution';
import { createReader, type Reader } from './reads';
import { ACTION_HANDLERS, authorizeAction } from './registry';
import * as coordination from './handlers/coordination';
import type { CommandHandler } from './types';

/** The minimal store surface commands need. Lets tests run against plain memory. */
export interface WorkspaceStorePort {
  getState(): WorkspaceState;
  /** Replaces the whole state in one step. */
  setState(next: WorkspaceState): void;
}

/**
 * This tab's run records (Phase 2.3: their own store, not part of the workspace).
 * Lets tests run against plain memory.
 */
export interface RunCachePort {
  getState(): readonly Run[];
  setState(next: readonly Run[]): void;
}

/** A run cache in plain memory (tests, and anything without a separate run store). */
export function createRunCache(initial: readonly Run[] = []): RunCachePort {
  let runs = initial;
  return {
    getState: () => runs,
    setState: (next) => {
      runs = next;
    },
  };
}

export interface CommandDependencies {
  readonly store: WorkspaceStorePort;
  /** Agent runs (Phase 2.3). Defaults to a cache in plain memory. */
  readonly runs?: RunCachePort;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /**
   * Whether the workspace may be changed right now. When it returns false every
   * command is rejected with `workspace_unavailable` — this is what keeps commands
   * from touching a workspace that has not finished loading. Defaults to always.
   */
  readonly isAvailable?: () => boolean;
  /**
   * Phase 2.8: who is asking, for which organization. Defaults to the local
   * context (the browser's operator; AI employees; the system). A server
   * supplies a context built from a verified session and membership instead.
   */
  readonly resolveContext?: (actor: Actor, state: WorkspaceState) => AuthorizationContext;
}

/**
 * The application's write API. Every method takes the acting Actor first, then the
 * command input, and returns a Result. There is no other way to change business
 * state: every call is authorized (identity, status, permission, scope, approval
 * policy) before its handler runs, whoever calls it.
 */
export type Commands = ReturnType<typeof createCommands>['commands'];

/** What an AI employee's runner is given: actions bound to that employee's identity. */
export interface AgentGateway {
  readonly employeeId: EmployeeId;
  request(
    action: RequestedAction,
    options: { requestId: string; reason?: string },
  ): DomainResult<ExecutionOutcome>;
  retry(executionId: ExecutionId, requestId: string): DomainResult<ExecutionOutcome>;
  cancel(approvalId: DecisionInput['approvalId']): DomainResult<DecisionOutcome>;
  /** The recorded outcome of one of this employee's own executions (null for anyone else's). */
  statusOf(executionId: ExecutionId): Pick<Execution, 'status' | 'error'> | null;
  /** The approval request behind one of this employee's own executions, if any. */
  approvalFor(executionId: ExecutionId): ApprovalId | null;
  /**
   * This employee's own executions whose request ID starts with `prefix`, oldest
   * first (Phase 2.3: recovery lists actions a run submitted after its last saved
   * step). Read-only; never anyone else's.
   */
  recordedFor(
    prefix: string,
  ): readonly Pick<
    Execution,
    'id' | 'action' | 'summary' | 'status' | 'error' | 'target' | 'result' | 'requestId'
  >[];
}

/**
 * Binds the pure handlers to a store. Executing a command reads the current
 * state, authorizes the actor, runs the handler and — only if it succeeded —
 * commits the complete next state in a single `setState`. A refused or rejected
 * command leaves the store untouched.
 */
export function createCommands({
  store,
  clock,
  ids,
  isAvailable,
  runs: runCache = createRunCache(),
  resolveContext = localContext,
}: CommandDependencies) {
  /**
   * Layer 5 of authorization (Phase 2.8): the result of a write must stay inside
   * the organization. Checked on the entity-level changes the handler made; a
   * violation applies nothing.
   */
  const withinOrganization = (previous: WorkspaceState, next: WorkspaceState) => {
    const violations = checkChangeBoundary(previous, next);
    return violations.length === 0
      ? null
      : err({
          code: 'tenant_boundary' as const,
          message: violations.map((violation) => violation.message).join(' '),
        });
  };
  const unavailable = () =>
    err({
      code: 'workspace_unavailable' as const,
      message: 'The workspace is not ready yet. Wait for it to finish loading and try again.',
    });

  const bind =
    <Input, Output>(type: ActionType, handler: CommandHandler<Input, Output>) =>
    (actor: Actor, input: Input): DomainResult<Output> => {
      if (isAvailable && !isAvailable()) return unavailable();
      const state = store.getState();
      // The security boundary: no handler runs for an actor who may not do this,
      // and an agent cannot skip a required approval by calling the command directly.
      const authorized = authorizeAction(
        state,
        actor,
        type,
        input,
        false,
        resolveContext(actor, state),
      );
      if (!authorized.ok) return authorized;
      const outcome = handler(state, input, { actor, clock, ids });
      if (!outcome.ok) return outcome;
      const outside = withinOrganization(state, outcome.value.state);
      if (outside) return outside;
      store.setState(outcome.value.state);
      return ok(outcome.value.value);
    };

  /** Commits an executor outcome. Duplicates change nothing. */
  const settle = <T extends { state: WorkspaceState; duplicate?: boolean }>(
    result: DomainResult<T>,
  ): DomainResult<T> => {
    if (result.ok && result.value.duplicate !== true) {
      // AI employees' requests stay inside the organization too (layer 5).
      const outside = withinOrganization(store.getState(), result.value.state);
      if (outside) return outside;
      store.setState(result.value.state);
    }
    return result;
  };

  const decision =
    (type: ActionType, run: typeof approveRequest) =>
    (actor: Actor, input: DecisionInput): DomainResult<DecisionOutcome> => {
      if (isAvailable && !isAvailable()) return unavailable();
      const state = store.getState();
      const authorized = authorizeAction(
        state,
        actor,
        type,
        input,
        false,
        resolveContext(actor, state),
      );
      if (!authorized.ok) return authorized;
      const outcome = run(state, input, { actor, clock, ids });
      if (!outcome.ok) return outcome;
      const outside = withinOrganization(state, outcome.value.state);
      if (outside) return outside;
      store.setState(outcome.value.state);
      return ok(outcome.value.value);
    };

  const h = ACTION_HANDLERS;
  const commands = {
    createProject: bind('createProject', h.createProject),
    updateProject: bind('updateProject', h.updateProject),
    deleteProject: bind('deleteProject', h.deleteProject),
    createTask: bind('createTask', h.createTask),
    updateTask: bind('updateTask', h.updateTask),
    assignTask: bind('assignTask', h.assignTask),
    changeTaskStatus: bind('changeTaskStatus', h.changeTaskStatus),
    deleteTask: bind('deleteTask', h.deleteTask),
    renameEmployee: bind('renameEmployee', h.renameEmployee),
    scheduleMeeting: bind('scheduleMeeting', h.scheduleMeeting),
    updateMeeting: bind('updateMeeting', h.updateMeeting),
    startMeeting: bind('startMeeting', h.startMeeting),
    completeMeeting: bind('completeMeeting', h.completeMeeting),
    cancelMeeting: bind('cancelMeeting', h.cancelMeeting),
    markNotificationRead: bind('markNotificationRead', h.markNotificationRead),
    markAllNotificationsRead: (actor: Actor) =>
      bind('markAllNotificationsRead', h.markAllNotificationsRead)(actor, undefined),
    updateAccessProfile: bind('updateAccessProfile', h.updateAccessProfile),
    sendMessage: bind('sendMessage', h.sendMessage),
    updateAgentConfig: bind('updateAgentConfig', h.updateAgentConfig),
    approveRequest: decision('approveRequest', approveRequest),
    rejectRequest: decision('rejectRequest', rejectRequest),
    cancelRequest: decision('cancelRequest', cancelRequest),
    updateWorkspaceSettings: bind('updateWorkspaceSettings', h.updateWorkspaceSettings),
    // Phase 2.7: coordinated work. Founder-only (workforce.coordinate / notification.manage);
    // deliberately NOT business actions, so no AI employee can request them through the gateway.
    createPlan: bind('createPlan', coordination.createPlan),
    updatePlan: bind('updatePlan', coordination.updatePlan),
    launchPlan: bind('launchPlan', coordination.launchPlan),
    cancelPlan: bind('cancelPlan', coordination.cancelPlan),
    closePlan: bind('closePlan', coordination.closePlan),
    reassignAssignment: bind('reassignAssignment', coordination.reassignAssignment),
    updateDepartment: bind('updateDepartment', coordination.updateDepartment),
    recordMeetingDecision: bind('recordMeetingDecision', coordination.recordMeetingDecision),
    setMeetingObjective: bind('setMeetingObjective', coordination.setMeetingObjective),
    addMeetingFollowUp: bind('addMeetingFollowUp', coordination.addMeetingFollowUp),
    notify: bind('notify', coordination.notify),
    dismissNotification: bind('dismissNotification', coordination.dismissNotification),
    /** Closes approvals nobody decided in time (founder or system). Never applies anything. */
    expireApprovals: (actor: Actor) =>
      bind(
        'expireApprovals',
        expireApprovals as CommandHandler<undefined, { expired: readonly ApprovalId[] }>,
      )(actor, undefined),
  } as const;

  /**
   * The execution pipeline for AI employees: records every request (allowed,
   * denied, failed or awaiting approval) and applies only what is authorized.
   */
  const executor = {
    request(request: ActionRequest): DomainResult<ExecutionOutcome> {
      if (isAvailable && !isAvailable()) return unavailable();
      return settle(requestAction(store.getState(), request, { clock, ids }));
    },
    retry(executionId: ExecutionId, requestId: string): DomainResult<ExecutionOutcome> {
      if (isAvailable && !isAvailable()) return unavailable();
      return settle(retryExecution(store.getState(), { executionId, requestId }, { clock, ids }));
    },
  };

  /**
   * The only handle an AI employee's runner should receive: identity is fixed
   * here by the application, so the runner cannot claim to be someone else, and
   * it exposes neither the raw commands nor workspace import, export or reset.
   */
  const gatewayFor = (employeeId: EmployeeId): AgentGateway =>
    Object.freeze({
      employeeId,
      request: (action: RequestedAction, options: { requestId: string; reason?: string }) =>
        executor.request({
          employeeId,
          action,
          requestId: options.requestId,
          reason: options.reason,
        }),
      retry: (executionId: ExecutionId, requestId: string) => {
        const original = store.getState().executions.find((item) => item.id === executionId);
        if (original && original.actorId !== employeeId) {
          return err({
            code: 'permission_denied' as const,
            permission: 'execution.retry',
            message: 'An employee can only retry their own requests.',
          });
        }
        return executor.retry(executionId, requestId);
      },
      cancel: (approvalId: DecisionInput['approvalId']) =>
        commands.cancelRequest({ kind: 'agent', employeeId }, { approvalId }),
      statusOf: (executionId: ExecutionId) => {
        const execution = store
          .getState()
          .executions.find((item) => item.id === executionId && item.actorId === employeeId);
        return execution ? { status: execution.status, error: execution.error } : null;
      },
      approvalFor: (executionId: ExecutionId) => {
        const execution = store
          .getState()
          .executions.find((item) => item.id === executionId && item.actorId === employeeId);
        return execution?.approvalId ?? null;
      },
      recordedFor: (prefix: string) =>
        store
          .getState()
          .executions.filter(
            (item) => item.actorId === employeeId && item.requestId.startsWith(prefix),
          )
          .map(({ id, action, summary, status, error, target, result, requestId }) => ({
            id,
            action,
            summary,
            status,
            error,
            target,
            result,
            requestId,
          })),
    });

  /**
   * Scoped reads for one AI employee (Phase 2.0): explicit read permissions,
   * frozen views, no store access. Identity is fixed here, like the gateway.
   */
  const readerFor = (employeeId: EmployeeId): Reader =>
    createReader(() => store.getState(), employeeId);

  /**
   * The run recorder (Phase 2.1): how the application's agent runtime keeps its
   * durable run records. Like the executor, it is a validated writer handed only
   * to the runtime's composition root, never to a model or a gateway. A record
   * must pass the run rules and a valid lifecycle change, or nothing is written.
   */
  const runRecorder = {
    newId: (): RunId => ids.next('run'),
    record(run: Run): DomainResult<Run> {
      if (isAvailable && !isAvailable()) return unavailable();
      const current = runCache.getState();
      const previous = current.find((item) => item.id === run.id);
      const change = checkRunUpdate(previous, run);
      if (!change.ok) return change;
      // Checked against the business workspace: the employee exists and every
      // pending action is in the execution history (Phase 2.3: separate stores).
      const valid = validateRunInWorkspace(run, store.getState());
      if (!valid.ok) return valid;
      let runs = previous
        ? current.map((item) => (item.id === run.id ? run : item))
        : [...current, run];
      // Keep the newest; drop the oldest finished runs first. Active runs are never dropped.
      while (runs.length > RUN_LIMITS.kept) {
        const index = runs.findIndex((item) => isTerminalRunStatus(item.status));
        if (index === -1) break;
        runs = runs.filter((_, position) => position !== index);
      }
      runCache.setState(runs);
      return ok(run);
    },
    /** Read-only lookups for the runtime (recovery after a reload). */
    get: (runId: RunId): Run | undefined => runCache.getState().find((item) => item.id === runId),
    list: (): readonly Run[] => runCache.getState(),
  };

  return { commands, executor, gatewayFor, readerFor, runRecorder };
}
