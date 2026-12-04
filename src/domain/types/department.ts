import type { DepartmentId, EmployeeId, RoomId } from '../ids';

export interface Department {
  readonly id: DepartmentId;
  readonly name: string;
  readonly description: string;
  /** Hex colour (`#rrggbb`) identifying the department in the UI and the office. */
  readonly color: string;
  /** The department's room in the office layout. */
  readonly roomId: RoomId;
  /** Phase 2.7: what the department is working towards (founder-set; may be empty). */
  readonly objective: string;
  /** Phase 2.7: the employee who leads it (a member), or null. */
  readonly leadId: EmployeeId | null;
}
