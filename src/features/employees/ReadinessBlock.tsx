import { CircleAlert, CircleCheck, Info } from 'lucide-react';
import { Button } from '@/components/Button';
import { cn } from '@/components/cn';
import type { Readiness, ReadinessAction } from './employeeState';

const LOOK = {
  ready: { icon: CircleCheck, tone: 'text-success', border: 'border-line' },
  ready_with_notes: { icon: Info, tone: 'text-warning', border: 'border-line' },
  not_ready: { icon: CircleAlert, tone: 'text-danger', border: 'border-danger/40' },
} as const;

/**
 * The one readiness summary of an employee's profile (R5): whether they can
 * receive AI work, why not, and what the founder can do about each point. It is
 * a statement about setup and workload, never about quality.
 */
export function ReadinessBlock({
  readiness,
  onAction,
  id,
}: {
  readiness: Readiness;
  onAction: (action: ReadinessAction) => void;
  id?: string;
}) {
  const look = LOOK[readiness.verdict];
  const Icon = look.icon;
  return (
    <section
      id={id}
      tabIndex={-1}
      aria-label="Readiness"
      data-readiness={readiness.verdict}
      className={cn('rounded-xl border bg-card p-4 outline-none', look.border)}
    >
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <Icon className={cn('size-4 shrink-0', look.tone)} aria-hidden="true" />
        {readiness.headline}
      </h2>
      {readiness.items.length > 0 ? (
        <ul className="mt-3 flex flex-col gap-3">
          {readiness.items.map((item) => (
            <li
              key={item.key}
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-sm"
            >
              <span className="min-w-0 flex-1 basis-48">
                <span className="sr-only">{item.level === 'blocker' ? 'Missing: ' : 'Note: '}</span>
                {item.text}
              </span>
              {item.action && item.actionLabel ? (
                <Button
                  size="sm"
                  className="pointer-coarse:min-h-11"
                  onClick={() => {
                    if (item.action) onAction(item.action);
                  }}
                >
                  {item.actionLabel}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-3 text-xs text-subtle">
        Ready means set up to run, not that results are always right. Everything they propose is
        checked against their access, and sensitive actions wait for you.
      </p>
    </section>
  );
}
