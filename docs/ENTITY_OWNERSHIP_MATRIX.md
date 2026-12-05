# Entity ownership matrix (Phase 2.8)

The source of truth is `ENTITY_OWNERSHIP` in `src/domain/rules/tenancy.ts`, and this table mirrors it. A test (`commands/tenancy.test.ts`) fails if any workspace collection is missing from the classification.

**Classes**

- **organization:** belongs to one organization.
- **user:** belongs to a person, across organizations.
- **global:** the same for everyone.
- **derived:** computed from records and never stored.

**Ownership**

- **explicit:** the row is owned by the organization directly.
- **inherited:** owned through its parent.

**Sensitivity** runs from public through internal and confidential to secret.

**Read and write** columns give the cloud authorization: the least role, or the mechanism. Locally the single operator is owner. AI employees read through their scoped reader and write only through the gateway (Phase 1.8 grants plus approval).

| Entity                 | Class        | Parent       | Ownership | Sensitivity  | Read                                          | Write                                            | Notes                                                               |
| ---------------------- | ------------ | ------------ | --------- | ------------ | --------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------- |
| organization           | organization | —            | explicit  | internal     | any active member                             | owner (name, slug); platform (status)            | The aggregate root and tenant boundary.                             |
| departments            | organization | organization | explicit  | internal     | any active member                             | admin                                            |                                                                     |
| employees              | organization | organization | explicit  | internal     | any active member; employees via own reader   | admin                                            | AI employees are workforce resources, not users or members.         |
| projects               | organization | organization | explicit  | confidential | any active member; employees per grant        | manager; employees through the gateway           |                                                                     |
| tasks                  | organization | projects     | inherited | confidential | any active member; employees per grant        | manager; employees through the gateway           |                                                                     |
| meetings               | organization | organization | explicit  | confidential | any active member; employees per grant        | manager                                          |                                                                     |
| activity               | organization | organization | explicit  | confidential | any active member                             | append-only, by commands                         | History: may reference entities deleted since.                      |
| notifications          | organization | organization | explicit  | internal     | the founder today; the recipient in the cloud | commands; the notifier                           | Cloud: per-recipient delivery state of an organization-owned event. |
| accessProfiles         | organization | employees    | inherited | confidential | admin                                         | admin                                            |                                                                     |
| approvals              | organization | executions   | inherited | confidential | manager                                       | manager decides; the requester may withdraw      |                                                                     |
| executions             | organization | employees    | inherited | confidential | manager                                       | the execution pipeline only                      |                                                                     |
| agentConfigs           | organization | employees    | inherited | confidential | admin                                         | admin                                            | Never holds credentials (refused by validation).                    |
| messages               | organization | organization | explicit  | confidential | the founder today; participants in the cloud  | commands; employees through the gateway          |                                                                     |
| plans                  | organization | organization | explicit  | confidential | any active member                             | manager                                          |                                                                     |
| settings               | organization | organization | inherited | internal     | any active member                             | admin                                            |                                                                     |
| runs                   | organization | employees    | inherited | confidential | manager                                       | the runtime (the executor holding the job lease) | Own store; also inherits from its linked plan or meeting.           |
| deliverables           | organization | runs         | inherited | confidential | manager                                       | the runtime, once                                | Embedded in the run; employee text is untrusted content.            |
| providerConfigurations | organization | organization | explicit  | **secret**   | admin (metadata only; never the secret)       | admin                                            | Today: the local provider service. Secrets never in the client.     |
| memberships            | organization | organization | explicit  | confidential | any active member (names, roles); admin       | admin; owner for owner changes                   | Designed; cloud only.                                               |
| users                  | user         | —            | none      | confidential | the user; co-members (display name)           | the user; the identity provider                  | Designed; a user may belong to many organizations.                  |
| officeLayout           | global       | —            | none      | public       | everyone                                      | application releases                             |                                                                     |
| evaluationRecords      | global       | —            | none      | internal     | developers                                    | the benchmark                                    | `docs/evaluation`: synthetic sandbox data, never customer data.     |
| derivedViews           | derived      | —            | none      | confidential | as the records they derive from               | never stored                                     | Workload, run insight, reports, events, usage summaries.            |

## Reference edges (what must stay inside the organization)

`REFERENCES` in `tenancy.ts` lists every reference a record makes. The tenant boundary checks each one, as does the workspace integrity check (`findForeignReferences`).

**Live references** must resolve in the resulting state:

| Collection     | References                                                |
| -------------- | --------------------------------------------------------- |
| departments    | `leadId`                                                  |
| employees      | `departmentId`, `currentTaskId`                           |
| tasks          | `projectId`, `departmentId`, `assigneeId`, `dependencies` |
| meetings       | `participantIds`, `projectId`                             |
| accessProfiles | `employeeId`                                              |
| approvals      | `requesterId`, `executionId`                              |
| executions     | `actorId`, `approvalId`                                   |
| agentConfigs   | `employeeId`                                              |
| messages       | `from` and `to`, when they are employees                  |
| plans          | `assignments.employeeId`, `assignments.departmentId`      |

**History references** must resolve when introduced, either in the resulting state or in the previous one (a record of a deletion). After that, they may go stale:

- activity: `projectId`, `taskId`, `employeeId`, `meetingId`;
- notifications: `relatedEntityId`;
- meetings: `followUpTaskIds`;
- plans: `projectId`, `assignments.taskId`.

## Cloud mapping

> **Phase 2.9 preparation revision (2026-12-05).** The cloud mapping distinguishes live structure, immutable execution evidence, audit records and notification/activity history. Only live references get foreign keys; history may outlive what it mentions. The retention classes and the exception list are in `PHASE_2_9_PLAN.md` §2, and the catalog test fails if a live reference lacks its foreign key or an unlisted reference has none.

- Every organization-class table has `organization_id NOT NULL` and primary key `(organization_id, id)`.
- Every live reference becomes a composite foreign key `(organization_id, ref_id) → parent(organization_id, id)`. A row cannot point into another organization even if application code is wrong.
- History references are plain columns. The organization check happens at write time (layer 5) and through RLS.
- The `users` and `memberships` tables are the only ones keyed by user. `memberships` holds `(organization_id, user_id, role, status)`.
