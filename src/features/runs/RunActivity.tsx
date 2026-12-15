import { Link } from 'react-router';
import { ROUTES } from '@/app/navigation';
import { Badge } from '@/components/Badge';
import { RelativeTime } from '@/components/time';
import { describeRunActivity, runBudget, type BudgetLine } from '@/domain/rules/runInsight';
import { waitsOnExpired } from '@/domain/rules/runs';
import type { Run } from '@/domain/types';
import { useApprovalNow } from '@/features/common/approvalNow';
import { useWorkspace } from '@/stores/workspace';
import {
  formatDuration,
  formatTokens,
  REQUEST_EXPIRED,
  RUN_PHASE,
  stepShown,
  toolLabel,
} from '@/features/agents/runPresentation';

/**
 * What a run is doing, from its record (Phase 2.6): the phase, the plan step,
 * the last recorded operation and when, why it is waiting, and the budget used
 * against the limits that apply now. No percentages of "progress": a plan's
 * steps are counted, and that is all the record knows.
 */
export function RunActivity({ run }: { run: Run }) {
  const config = useWorkspace((state) => state.agentConfigs[run.employeeId]);
  const activity = describeRunActivity(run);
  const approvals = useWorkspace((state) => state.approvals);
  const expired = waitsOnExpired(run, approvals, useApprovalNow());
  const phase = expired ? REQUEST_EXPIRED : RUN_PHASE[activity.phase];
  const budget = runBudget(run, config);
  const last = run.steps.at(-1);
  return (
    <section aria-label="Current activity" className="flex flex-col gap-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={phase.tone}>
          {activity.live ? (
            <span
              className="mr-1 inline-block size-1.5 animate-pulse rounded-full bg-current motion-reduce:animate-none"
              aria-hidden="true"
            />
          ) : null}
          {phase.label}
        </Badge>
        <span className="text-xs text-muted">
          Last activity <RelativeTime iso={activity.lastActivityAt} />
        </span>
      </div>

      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
        <Fact label="Plan step">
          {activity.currentStep ? (
            <>
              {activity.currentStep.title}{' '}
              <span className="text-muted">({activity.currentStep.id})</span>
            </>
          ) : activity.stepsTotal > 0 ? (
            'None in progress'
          ) : run.origin === 'instruction' ? (
            'No plan yet'
          ) : (
            'No plan (a conversation)'
          )}
        </Fact>
        <Fact label="Steps">
          {activity.stepsTotal > 0
            ? `${String(activity.stepsDone)} done · ${String(activity.stepsTotal - activity.stepsDone)} ${activity.live ? 'left' : 'not done'} of ${String(activity.stepsTotal)}`
            : '—'}
        </Fact>
        <Fact label="Last recorded operation">
          {last ? (
            <>
              {toolLabel(last.name)}{' '}
              <span className="text-muted">
                · {stepShown(run, last, expired).label.toLowerCase()} ·{' '}
                <RelativeTime iso={last.at} />
              </span>
            </>
          ) : (
            'Nothing yet'
          )}
        </Fact>
        <Fact label="Waiting for">
          {expired
            ? 'Nothing from you: the request expired, and the run is about to end.'
            : (activity.waitingReason ??
              (activity.live
                ? 'The model’s next reply (nothing else is pending)'
                : 'Nothing: the run has ended'))}
          {run.pendingExecutionIds.length > 0 && !expired ? (
            <>
              {' '}
              <Link
                to={ROUTES.approvals}
                className="rounded-sm font-medium text-accent-strong hover:underline"
              >
                Decide
              </Link>
            </>
          ) : null}
        </Fact>
      </dl>

      <div>
        <p className="text-xs font-medium text-muted">Budget used · limits that apply now</p>
        <ul className="mt-1 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2" aria-label="Budget">
          <BudgetItem label="Model turns" line={budget.turns} format={String} />
          <BudgetItem label="Tool calls" line={budget.toolCalls} format={String} />
          <BudgetItem label="Tokens" line={budget.tokens} format={formatTokens} />
          <BudgetItem label="Working time" line={budget.activeMs} format={formatDuration} />
          {budget.costUsd ? (
            <BudgetItem
              label="Cost"
              line={budget.costUsd}
              format={(value) => `$${value.toFixed(4)}`}
            />
          ) : null}
        </ul>
      </div>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 break-words">{children}</dd>
    </div>
  );
}

function BudgetItem({
  label,
  line,
  format,
}: {
  label: string;
  line: BudgetLine;
  format: (value: number) => string;
}) {
  const left = line.limit === null ? null : Math.max(0, line.limit - line.used);
  const exhausted = left === 0;
  return (
    <li className="flex flex-wrap justify-between gap-x-2">
      <span className="text-muted">{label}</span>
      <span className={exhausted ? 'font-medium text-danger' : undefined}>
        {format(line.used)}
        {line.limit === null
          ? ' · no limit'
          : ` of ${format(line.limit)} · ${format(left ?? 0)} left`}
      </span>
    </li>
  );
}
