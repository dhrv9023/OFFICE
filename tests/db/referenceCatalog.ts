import { REFERENCES, WORKSPACE_COLLECTIONS } from '@/domain/rules/tenancy';

/*
 * Phase 2.9 G1: how every reference in src/domain/rules/tenancy.ts REFERENCES is
 * stored in PostgreSQL. The drift test (g1.schema.test.ts) fails when:
 *  - REFERENCES can produce a field that is not classified here (a new reference
 *    must be classified on purpose);
 *  - a classified field is no longer produced by REFERENCES (stale entry);
 *  - a LIVE reference lacks its composite, deferrable foreign key;
 *  - a HISTORY reference column has a foreign key.
 * The classification mirrors docs/PHASE_2_9_PLAN.md §2.
 */

export interface LiveReference {
  readonly class: 'live';
  readonly table: string;
  readonly column: string;
  readonly references: string;
}
export interface HistoryReference {
  readonly class: 'history';
  /** Where the value lives: a plain column without a foreign key, or the body only. */
  readonly storage: { readonly table: string; readonly column: string } | 'body';
  readonly reason: string;
}
export type ReferenceStorage = LiveReference | HistoryReference;

const live = (table: string, column: string, references: string): LiveReference => ({
  class: 'live',
  table,
  column,
  references,
});
const history = (storage: HistoryReference['storage'], reason: string): HistoryReference => ({
  class: 'history',
  storage,
  reason,
});

/** Key: `${collection}.${field}` exactly as REFERENCES names the field. */
export const REFERENCE_STORAGE: Readonly<Record<string, ReferenceStorage>> = {
  'departments.leadId': live('departments', 'lead_id', 'employees'),
  'employees.departmentId': live('employees', 'department_id', 'departments'),
  'employees.currentTaskId': live('employees', 'current_task_id', 'tasks'),
  'tasks.projectId': live('tasks', 'project_id', 'projects'),
  'tasks.departmentId': live('tasks', 'department_id', 'departments'),
  'tasks.assigneeId': live('tasks', 'assignee_id', 'employees'),
  'tasks.dependencies': live('task_dependencies', 'depends_on_task_id', 'tasks'),
  'meetings.participantIds': live('meeting_participants', 'employee_id', 'employees'),
  'meetings.projectId': live('meetings', 'project_id', 'projects'),
  'meetings.followUpTaskIds': history('body', 'follow-up tasks may be deleted after the meeting'),
  'activity.projectId': history({ table: 'activity', column: 'project_id' }, 'audit history'),
  'activity.taskId': history({ table: 'activity', column: 'task_id' }, 'audit history'),
  'activity.employeeId': history({ table: 'activity', column: 'employee_id' }, 'audit history'),
  'activity.meetingId': history({ table: 'activity', column: 'meeting_id' }, 'audit history'),
  'notifications.relatedEntityId': history(
    { table: 'notifications', column: 'related_entity_id' },
    'notification history; any entity kind',
  ),
  'accessProfiles.employeeId': live('access_profiles', 'employee_id', 'employees'),
  'approvals.requesterId': live('approvals', 'requester_id', 'employees'),
  'approvals.executionId': live('approvals', 'execution_id', 'executions'),
  'executions.actorId': live('executions', 'actor_id', 'employees'),
  'executions.approvalId': live('executions', 'approval_id', 'approvals'),
  'agentConfigs.employeeId': live('agent_configs', 'employee_id', 'employees'),
  'messages.from': live('messages', 'from_employee_id', 'employees'),
  'messages.to': live('messages', 'to_employee_id', 'employees'),
  'plans.projectId': history(
    { table: 'plans', column: 'project_id' },
    'a plan outlives its project',
  ),
  'plans.assignments.employeeId': live('plan_assignments', 'employee_id', 'employees'),
  'plans.assignments.departmentId': live('plan_assignments', 'department_id', 'departments'),
  'plans.assignments.taskId': history(
    { table: 'plan_assignments', column: 'task_id' },
    'a launched assignment outlives its task',
  ),
};

/**
 * Structural foreign keys that are not REFERENCES edges: a join row belongs to its
 * parent, a run to its employee, a provider configuration to its credential.
 */
export const STRUCTURAL_FOREIGN_KEYS: readonly LiveReference[] = [
  live('task_dependencies', 'task_id', 'tasks'),
  live('meeting_participants', 'meeting_id', 'meetings'),
  live('plan_assignments', 'plan_id', 'plans'),
  live('runs', 'employee_id', 'employees'),
  live('provider_configurations', 'credential_ref', 'credentials_meta'),
];

/**
 * Every field REFERENCES can produce, found by probing each collection's function
 * with objects whose every property is a string, an array of strings, or an array
 * of such objects. No knowledge of the fields is needed, so new ones are found.
 */
export function discoverReferenceFields(): Set<string> {
  const found = new Set<string>();
  const scalar = new Proxy({}, { get: () => 'probe_value' });
  const shapes: unknown[] = [
    scalar,
    new Proxy({}, { get: () => ['probe_value'] }),
    new Proxy({}, { get: () => [scalar] }),
  ];
  for (const collection of WORKSPACE_COLLECTIONS) {
    const fn = REFERENCES[collection];
    for (const shape of shapes) {
      for (const reference of fn(shape as Record<string, unknown>)) {
        found.add(`${collection}.${reference.field}`);
      }
    }
  }
  return found;
}
