import type { ReactNode } from 'react';
import { Avatar } from '@/components/Avatar';
import { cn } from '@/components/cn';
import type { EmployeeSummary } from '@/stores/selectors';
import type { EmployeeNow } from './employeeState';

const DOT = {
  neutral: 'bg-subtle',
  accent: 'bg-accent',
  secondary: 'bg-secondary',
  info: 'bg-info',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
} as const;

/**
 * The one identity area for an employee (R5), used by the card and the profile:
 * who they are, their role and department, and what they are doing right now
 * (from `employeeNow`: "Working now" only while a real run is in progress).
 */
export function EmployeeHeader({
  member,
  now,
  variant,
  titleId,
  trailing,
}: {
  member: EmployeeSummary;
  now: EmployeeNow;
  /** `profile`: the page heading (h1). `card`: a section heading (h2). */
  variant: 'card' | 'profile';
  titleId?: string;
  /** Shown at the end of the first line (e.g. a close button). */
  trailing?: ReactNode;
}) {
  const { employee, department } = member;
  const Heading = variant === 'profile' ? 'h1' : 'h2';
  return (
    <div className="flex items-start gap-3">
      <Avatar
        avatarId={employee.avatarId}
        color={department?.color}
        size={variant === 'profile' ? 'xl' : 'lg'}
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <Heading
            id={titleId}
            className={cn(
              'leading-snug font-semibold break-words',
              variant === 'profile' ? 'text-xl tracking-[-0.012em]' : 'text-base',
            )}
          >
            {employee.name}
          </Heading>
          {trailing}
        </div>
        <p className="text-sm text-muted">
          {employee.role}
          {department ? ` · ${department.name}` : ''}
        </p>
        <p className="mt-1.5 flex items-start gap-2 text-sm" data-employee-now={now.kind}>
          <span
            aria-hidden="true"
            className={cn('mt-1.5 size-2 shrink-0 rounded-full', DOT[now.tone])}
          />
          <span className="min-w-0">
            <span className="font-medium">{now.label}</span>
            {now.detail ? <span className="text-muted"> · {now.detail}</span> : null}
          </span>
        </p>
        {/* R7.3: what else applies, so a secondary reason is never hidden by the main one. */}
        {now.also.length > 0 ? (
          <p className="mt-0.5 pl-4 text-xs text-muted" data-employee-also="">
            Also: {now.also.join(', ')}
          </p>
        ) : null}
      </div>
    </div>
  );
}
