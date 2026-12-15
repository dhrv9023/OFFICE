import { useEffect, useMemo, useRef } from 'react';
import { EmployeeCard } from '@/features/employees/EmployeeCard';
import type { EmployeeId } from '@/domain/ids';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { selectEmployeeSummaries } from '@/stores/selectors';
import { useWorkspace } from '@/stores/workspace';

/**
 * R5: the employee card over the office in the stacked layout (below 1024 px),
 * where the inspector is under the office and would need scrolling:
 *  - below 640 px (phones in portrait): a bottom sheet over the lower part;
 *  - 640–1023 px (tablets, phones held sideways, where the office is short): docked
 *    at the right, and its edge is reported so the camera keeps the selected
 *    person centred in the part that is still visible.
 * Not modal: the office beside it stays usable (drag, pinch, tap someone else).
 * It never moves the camera by itself. Subscribes to the workspace only while shown.
 */
export function EmployeeCardSheet({
  employeeId,
  onClose,
  onCoverLeft,
}: {
  employeeId: EmployeeId;
  onClose: () => void;
  /** Left edge (viewport px) of the part of the office the card covers at the right, or null. */
  onCoverLeft: (left: number | null) => void;
}) {
  const workspace = useWorkspace((state) => state);
  const member = useMemo(
    () => selectEmployeeSummaries(workspace).find((item) => item.employee.id === employeeId),
    [workspace, employeeId],
  );
  const dockedRight = useMediaQuery('(min-width: 640px)', false);
  const panel = useRef<HTMLDivElement>(null);
  const shown = member !== undefined;

  useEffect(() => {
    const element = panel.current;
    if (!shown || !dockedRight || !element) {
      onCoverLeft(null);
      return;
    }
    const report = () => {
      onCoverLeft(element.getBoundingClientRect().left);
    };
    report();
    window.addEventListener('resize', report);
    return () => {
      window.removeEventListener('resize', report);
      onCoverLeft(null);
    };
  }, [shown, dockedRight, onCoverLeft]);

  if (!member) return null;
  return (
    <div
      ref={panel}
      role="dialog"
      aria-modal="false"
      aria-label={`${member.employee.name}, employee card`}
      data-card-sheet={dockedRight ? 'right' : 'bottom'}
      className="absolute inset-x-0 bottom-0 z-10 max-h-[60%] animate-rise-in overflow-y-auto overscroll-contain rounded-t-2xl border-t border-line bg-surface shadow-overlay sm:inset-y-0 sm:right-0 sm:left-auto sm:max-h-none sm:w-80 sm:rounded-none sm:border-t-0 sm:border-l"
    >
      <EmployeeCard member={member} workspace={workspace} variant="sheet" onClose={onClose} />
    </div>
  );
}
