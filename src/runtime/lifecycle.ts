/*
 * The run lifecycle lives in the domain (durable runs, schema v6); the runtime
 * uses exactly the same table, so stored records and live runs can never disagree.
 */
export {
  ACTIVE_RUN_STATUSES as ACTIVE_STATES,
  canChangeRunStatus as canTransition,
  isTerminalRunStatus as isTerminal,
  RUN_STATUS_TRANSITIONS as RUN_TRANSITIONS,
  RUN_STATUSES as RUN_STATES,
  type RunStatus as RunState,
} from '@/domain/types';
