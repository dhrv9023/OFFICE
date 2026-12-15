import { StatusIndicator } from '@/components/StatusIndicator';
import type { EmployeeId } from '@/domain/ids';
import { useWorkforceActivity } from './useWorkforceActivity';
import { shownActivity } from './workforceActivity';

/**
 * An employee's status in a roster. R7.3: the same state as their office marker
 * (the R7.1 rule): "Working" only while an AI run executes, which is also the
 * only time the dot pulses.
 */
export function EmployeeStatus({
  employeeId,
  variant,
  className,
}: {
  employeeId: EmployeeId;
  variant?: 'pill';
  className?: string;
}) {
  const shown = shownActivity(useWorkforceActivity().get(employeeId));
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
