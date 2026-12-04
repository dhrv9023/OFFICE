import { StatusIndicator } from '@/components/StatusIndicator';
import type { EmployeeId } from '@/domain/ids';
import type { EmployeeWorkStatus } from '@/domain/types';
import { displayStatus } from './presentation';
import { useAgentPresence } from './useAgentPresence';

/**
 * An employee's status in a roster (Phase 2.6): an AI run in progress, waiting
 * for the founder, or suspended access, else the task-derived status. Pulses
 * only while they are actually working.
 */
export function EmployeeStatus({
  employeeId,
  status,
  variant,
  className,
}: {
  employeeId: EmployeeId;
  status: EmployeeWorkStatus;
  variant?: 'pill';
  className?: string;
}) {
  const agentOf = useAgentPresence();
  const shown = displayStatus(status, agentOf(employeeId));
  return (
    <StatusIndicator
      tone={shown.tone}
      label={shown.label}
      pulse={shown.working}
      {...(variant ? { variant } : {})}
      {...(className ? { className } : {})}
    />
  );
}
