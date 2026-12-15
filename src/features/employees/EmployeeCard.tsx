import { ArrowRight, MessageSquare, X } from 'lucide-react';
import { useMemo } from 'react';
import { Link } from 'react-router';
import { deriveAttention } from '@/app/attention';
import { employeeProfilePath, ROUTES } from '@/app/navigation';
import { IconButton } from '@/components/Button';
import { buttonClasses } from '@/components/buttonStyles';
import { cn } from '@/components/cn';
import { useEscapeLayer } from '@/components/overlay';
import type { WorkspaceState } from '@/domain/types';
import { useProviders } from '@/features/agents/useProviders';
import { todayIso } from '@/features/common/presentation';
import { useWorkforceActivity } from '@/features/common/useWorkforceActivity';
import { systemClock } from '@/services/clock';
import { usePreferences } from '@/stores/preferencesStore';
import { useRuns } from '@/stores/runs';
import type { EmployeeSummary } from '@/stores/selectors';
import { EmployeeHeader } from './EmployeeHeader';
import { employeeNow, employeeReadiness } from './employeeState';

/** The provider service is only asked when the profile opens, not for every card. */
const SERVICE_UNKNOWN = { reachable: null, message: null, keyMissing: false } as const;

/**
 * Employee card (R5): the quick glance shown when someone is selected in the
 * office or the People list. Who they are, what they are doing (from real runs),
 * whether they need the founder, and at most three actions: the most useful next
 * step, Talk, and the full profile. It changes nothing by itself and never moves
 * the camera.
 *
 * `docked`: inside the office inspector (desktop). `sheet`: a bottom sheet over
 * the lower part of the office (phones, tablets), with its own close button.
 */
export function EmployeeCard({
  member,
  workspace,
  variant,
  onClose,
}: {
  member: EmployeeSummary;
  workspace: WorkspaceState;
  variant: 'docked' | 'sheet';
  /** Deselects the employee (sheet variant; the docked card uses the inspector's back). */
  onClose?: () => void;
}) {
  const { employee } = member;
  const runs = useRuns((all) => all);
  const seen = usePreferences((state) => state.seenFailedRuns);
  const registry = useProviders();
  // R7.3: the same activity as the office marker and every list.
  const activity = useWorkforceActivity().get(employee.id);
  // Read at render time: a request past its expiry drops out without a timer.
  const attention = deriveAttention(workspace, runs, new Set(seen), systemClock.now()).items.filter(
    (item) => item.employeeId === employee.id,
  );
  const now = useMemo(() => employeeNow(activity, workspace, runs), [workspace, runs, activity]);
  // Not memoised (R7.7): it depends on the time (an expired request no longer waits) and on
  // the model connections, which load into the same registry object after the page.
  const view = {
    now,
    readiness: employeeReadiness(
      employee.id,
      workspace,
      runs,
      todayIso(),
      (id) => registry.get(id) !== undefined,
      SERVICE_UNKNOWN,
    ),
  };
  useEscapeLayer(variant === 'sheet' && onClose !== undefined, onClose ?? (() => undefined));

  const blocker = view.readiness.items.find((item) => item.level === 'blocker');
  const first = attention[0];
  // The most useful next step: what waits for the founder, then what is missing, then work.
  const next = first
    ? first.kind === 'approval'
      ? { label: 'Review request', to: `${ROUTES.approvals}?request=${first.id}` }
      : first.kind === 'failed'
        ? { label: 'Open failed run', to: `${ROUTES.runs}/${first.id}` }
        : { label: 'See blocked work', to: employeeProfilePath(employee.id, 'work') }
    : blocker
      ? { label: 'Set up', to: employeeProfilePath(employee.id, 'overview') }
      : { label: 'Give work', to: employeeProfilePath(employee.id, 'work') };

  const action = 'h-9 flex-1 pointer-coarse:h-11';
  return (
    <section
      aria-labelledby="inspector-title"
      data-employee-card={employee.id}
      className={cn(
        'flex flex-col gap-3 px-5 py-4',
        variant === 'sheet' &&
          'pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1.25rem,env(safe-area-inset-left))]',
      )}
    >
      <EmployeeHeader
        member={member}
        now={view.now}
        variant="card"
        titleId="inspector-title"
        trailing={
          variant === 'sheet' && onClose ? (
            <IconButton
              icon={X}
              label={`Close ${employee.name}`}
              onClick={onClose}
              className="-mt-1.5 -mr-2 pointer-coarse:size-11"
            />
          ) : null
        }
      />

      {first ? (
        <p role="status" className="rounded-lg bg-warning/10 px-3 py-2 text-sm">
          <span className="font-medium">
            {attention.length === 1 ? 'Needs you: ' : `Needs you (${String(attention.length)}): `}
          </span>
          {first.kind === 'approval'
            ? first.title
            : first.kind === 'failed'
              ? first.detail
              : `Blocked: ${first.title}`}
        </p>
      ) : blocker ? (
        <p className="rounded-lg bg-surface-raised px-3 py-2 text-sm text-muted">
          <span className="font-medium text-content">Not set up for AI work: </span>
          {blocker.text}
        </p>
      ) : null}

      <div className="flex gap-2">
        <Link to={next.to} className={cn(buttonClasses('primary'), action)}>
          {next.label}
        </Link>
        <Link
          to={employeeProfilePath(employee.id, 'talk')}
          className={cn(buttonClasses('secondary'), action)}
        >
          <MessageSquare aria-hidden="true" />
          Talk
        </Link>
        <Link
          to={employeeProfilePath(employee.id)}
          aria-label={`Open ${employee.name}'s profile`}
          className={cn(buttonClasses('secondary'), action)}
        >
          Profile
          <ArrowRight aria-hidden="true" />
        </Link>
      </div>
    </section>
  );
}
