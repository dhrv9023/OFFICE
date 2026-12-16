import { Search, Users, UserX } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Avatar } from '@/components/Avatar';
import { cn } from '@/components/cn';
import { EmptyState } from '@/components/EmptyState';
import type { EmployeeId } from '@/domain/ids';
import { useWorkforceActivity } from '@/features/common/useWorkforceActivity';
import { activityCounts, shownActivity } from '@/features/common/workforceActivity';
import { selectEmployeeSummaries } from '@/stores/selectors';
import { useWorkspace } from '@/stores/workspace';
import { ROUTES } from '../navigation';
import { useShowInOffice } from '../useShowInOffice';
import { HudPanel } from './HudPanel';

const DOT = {
  accent: 'bg-accent',
  secondary: 'bg-secondary',
  danger: 'bg-danger',
  warning: 'bg-warning',
  neutral: 'bg-subtle',
  info: 'bg-info',
  success: 'bg-success',
} as const;

/**
 * People (R4): everyone in the workspace with their live status. Choosing
 * someone shows them in the office (their details open and the camera moves to
 * them, R3), from any page: an open sheet gives way to the office. The camera is
 * not touched by opening or closing the panel itself.
 */
export function PeopleControl({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <HudPanel
      label="People"
      open={open}
      onOpenChange={onOpenChange}
      trigger={
        <>
          <Users className="size-4 shrink-0" aria-hidden="true" />
          <span className="hidden @[21rem]/hud:inline">People</span>
        </>
      }
    >
      {(close) => <PeopleList close={close} />}
    </HudPanel>
  );
}

function PeopleList({ close }: { close: (returnFocus?: boolean) => void }) {
  // Subscribed only while the panel is open.
  const workspace = useWorkspace((state) => state);
  // R7.3: the R7.1 rule, shared with the office (same words as its markers).
  const activity = useWorkforceActivity();
  const showInOffice = useShowInOffice();
  const [query, setQuery] = useState('');
  const team = useMemo(
    () =>
      selectEmployeeSummaries(workspace).map((member) => ({
        ...member,
        shown: shownActivity(activity.get(member.employee.id)),
      })),
    [workspace, activity],
  );
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? team.filter(({ employee, department }) =>
        [employee.name, employee.role, department?.name ?? '']
          .join(' ')
          .toLowerCase()
          .includes(needle),
      )
    : team;
  const counts = activityCounts(
    activity,
    team.map((member) => member.employee.id),
  );
  // "Working" counts AI runs executing; assigned work without a run is counted apart.
  const working = counts.working;
  const assigned = counts.byState.assigned;

  const choose = (employeeId: EmployeeId) => {
    showInOffice(employeeId);
    close(true);
  };

  return (
    <>
      <div className="border-b border-line px-4 pt-3 pb-3">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-sm font-semibold">People</h2>
          <p className="text-xs text-subtle tabular-nums">
            {team.length === 0
              ? 'No one yet'
              : `${String(working)} of ${String(team.length)} working${assigned > 0 ? ` · ${String(assigned)} assigned` : ''}`}
          </p>
        </div>
        {team.length > 0 ? (
          <label className="relative mt-2.5 block">
            <span className="sr-only">Find a person</span>
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-subtle"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
              placeholder="Name, role or department"
              className="h-9 w-full rounded-lg border border-line bg-surface pr-2.5 pl-8.5 text-sm text-content placeholder:text-subtle focus:border-focus focus:outline-none pointer-coarse:h-11"
            />
          </label>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {team.length === 0 ? (
          <EmptyState
            compact
            headingLevel={3}
            icon={UserX}
            title="No employees in this workspace"
            description="The people of an imported or new workspace appear here."
          />
        ) : shown.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-muted">
            No one matches “{query.trim()}”.
          </p>
        ) : (
          <ul aria-label="Employees" className="divide-y divide-line">
            {shown.map(({ employee, department, currentTask, shown: status }) => (
              <li key={employee.id}>
                <button
                  type="button"
                  onClick={() => {
                    choose(employee.id);
                  }}
                  aria-label={`${employee.name}, ${employee.role}. ${status.label}. Show in the office`}
                  className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none"
                >
                  <span className="relative shrink-0">
                    <Avatar avatarId={employee.avatarId} color={department?.color} size="md" />
                    <span
                      aria-hidden="true"
                      className={cn(
                        'absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-popover',
                        DOT[status.tone],
                      )}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{employee.name}</span>
                    <span className="block truncate text-xs text-muted">
                      {currentTask ? currentTask.title : employee.role}
                    </span>
                  </span>
                  <span className="max-w-[9rem] shrink-0 truncate text-right text-xs text-muted">
                    {status.label}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5">
        <Link
          to={ROUTES.employees}
          onClick={() => {
            close(false);
          }}
          className="inline-flex min-h-8 items-center text-xs font-medium text-accent-strong hover:underline pointer-coarse:min-h-11"
        >
          All employees and departments
        </Link>
        <span className="text-xs text-subtle">Choosing someone shows them in the office</span>
      </div>
    </>
  );
}
