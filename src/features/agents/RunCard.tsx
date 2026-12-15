import { RotateCcw, Square } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { agentRuntime } from '@/app/agentRuntime';
import { ROUTES } from '@/app/navigation';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { RelativeTime } from '@/components/time';
import { toast } from '@/components/toast/toastStore';
import type { ExecutionId } from '@/domain/ids';
import { waitsOnExpired } from '@/domain/rules/runs';
import { isTerminalRunStatus, type Run } from '@/domain/types';
import { useApprovalNow } from '@/features/common/approvalNow';
import { useActionRetries, useOnce, useRetryAction } from '@/features/runs/recoveryActions';
import { RunReport } from '@/features/runs/RunReport';
import { useWorkspace } from '@/stores/workspace';
import { PlanView } from './PlanView';
import {
  formatDuration,
  formatTokens,
  REQUEST_EXPIRED,
  RUN_STATUS,
  STEP_KIND,
  stepShown,
  toolLabel,
} from './runPresentation';

/**
 * One run, exactly as recorded: its state, its plan (Phase 2.4), each operational
 * step (tool, input, outcome), usage, and its deliverable. The employee's words
 * are labelled as such; the evidence shows what the company actually confirmed.
 */
export function RunCard({
  run,
  employeeName,
  compact = false,
}: {
  run: Run;
  employeeName?: string | undefined;
  compact?: boolean;
}) {
  const [expanded, setExpanded] = useState(!compact);
  const approvals = useWorkspace((state) => state.approvals);
  const now = useApprovalNow();
  const { busy: stopping, start: stopOnce } = useOnce();
  const expired = waitsOnExpired(run, approvals, now);
  const status = expired ? REQUEST_EXPIRED : RUN_STATUS[run.status];
  const ended = isTerminalRunStatus(run.status);
  // Each action counted once, by its latest recorded outcome: steps are
  // append-only, so an approved action's "waiting" step is followed by the
  // founder's decision on the same execution.
  const outcomes = new Map<string, string>();
  for (const step of run.steps) {
    if (step.executionId) outcomes.set(step.executionId, step.status);
  }
  const actions = [...outcomes.values()];
  const confirmed = actions.filter((status) => status === 'succeeded').length;

  // Phase 2.2: the run may be executing in another tab of this workspace.
  const elsewhere =
    run.status !== 'waiting_for_approval' && !ended && !agentRuntime.isExecutingHere(run.id);
  const cancel = () => {
    stopOnce(async () => {
      const result = await agentRuntime.cancel(run.id);
      if (!result.ok) toast.error('Could not stop the run', result.error.message);
      else if (result.forwarded) {
        toast.info(
          'Stop requested',
          'The tab running it will stop it; this view updates when it does.',
        );
      } else toast.success('Run stopped', 'Anything already submitted keeps its recorded outcome.');
    });
  };

  return (
    <article
      aria-label={`Run: ${run.instruction.slice(0, 60)}`}
      className="rounded-lg border border-line bg-card p-3 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={status.tone}>
          {status.live ? (
            <span
              className="mr-1 inline-block size-1.5 animate-pulse rounded-full bg-current motion-reduce:animate-none"
              aria-hidden="true"
            />
          ) : null}
          {status.label}
        </Badge>
        {elsewhere ? <Badge tone="info">In another tab</Badge> : null}
        {run.origin !== 'instruction' ? (
          <Badge>{run.origin === 'message' ? 'From Talk' : 'Retry'}</Badge>
        ) : null}
        <span className="ml-auto text-xs text-muted">
          {employeeName ? `${employeeName} · ` : ''}
          <RelativeTime iso={run.startedAt} />
        </span>
        <Link
          to={`${ROUTES.runs}/${run.id}`}
          className="rounded-sm text-xs font-medium text-accent-strong hover:underline"
        >
          Open run
        </Link>
      </div>
      <p className="mt-2 font-medium break-words">{run.instruction}</p>
      <p className="mt-1 text-xs text-muted">
        {run.providerId ? `${run.providerId} · ${run.model} · ` : ''}
        {String(run.iterations)} model call{run.iterations === 1 ? '' : 's'} ·{' '}
        {formatTokens(run.usage.inputTokens + run.usage.outputTokens)} tokens
        {run.usage.costUsd !== null ? ` · $${run.usage.costUsd.toFixed(4)}` : ''} ·{' '}
        {formatDuration(run.activeMs)} working
        {actions.length > 0 ? ` · ${String(confirmed)} of ${String(actions.length)} confirmed` : ''}
      </p>

      {run.error ? (
        <p role="note" className="mt-2 rounded-md bg-surface-raised px-2.5 py-2 text-xs">
          {run.error.message}
        </p>
      ) : null}

      {run.plan ? <PlanView plan={run.plan} requestExpired={expired} /> : null}

      {compact ? (
        <button
          type="button"
          className="mt-2 rounded-sm text-xs font-medium text-accent-strong hover:underline"
          aria-expanded={expanded}
          onClick={() => {
            setExpanded((value) => !value);
          }}
        >
          {expanded
            ? 'Hide steps'
            : `Show ${String(run.steps.length)} step${run.steps.length === 1 ? '' : 's'}`}
        </button>
      ) : null}

      {expanded && run.steps.length > 0 ? (
        <ol className="mt-3 flex flex-col gap-2 border-l border-line pl-3" aria-label="Steps">
          {run.steps.map((step, index) => (
            <li key={`${step.at}-${String(index)}`} className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-muted">{STEP_KIND[step.kind]}</span>
                <span className="text-xs font-medium">{toolLabel(step.name)}</span>
                <Badge tone={stepShown(run, step, expired).tone} className="ml-auto">
                  {stepShown(run, step, expired).label}
                </Badge>
              </div>
              {step.input ? (
                <p className="mt-0.5 text-xs break-words text-muted">{step.input}</p>
              ) : null}
              {step.outcome ? <p className="mt-0.5 text-xs break-words">{step.outcome}</p> : null}
              {step.executionId ? (
                <div className="mt-1 flex flex-wrap gap-3 text-xs">
                  <Link
                    to={`${ROUTES.approvals}?tab=log&actor=${run.employeeId}`}
                    className="rounded-sm font-medium text-accent-strong hover:underline"
                  >
                    Execution record
                  </Link>
                  {ended && step.kind === 'action' && step.status === 'failed' ? (
                    <StepRetry run={run} executionId={step.executionId} />
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}

      {run.deliverable || run.result ? <RunReport run={run} variant="card" /> : null}

      {!ended ? (
        <Button size="sm" icon={Square} className="mt-3" onClick={cancel} disabled={stopping}>
          {run.status === 'waiting_for_approval' ? 'Cancel and withdraw' : 'Stop'}
        </Button>
      ) : null}
    </article>
  );
}

/**
 * Retry of one failed action, offered exactly when the run's own page offers it (R7.7).
 * Nothing is shown for work that is settled: there is nothing left to retry it for.
 */
function StepRetry({ run, executionId }: { run: Run; executionId: ExecutionId }) {
  const retry = useActionRetries(run).find((item) => item.executionId === executionId);
  const { busy, retryAction } = useRetryAction(run);
  if (!retry) return null;
  if (retry.unavailable) {
    return <span className="text-muted">Retry is not available. {retry.unavailable}</span>;
  }
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1 rounded-sm font-medium text-accent-strong hover:underline disabled:opacity-50"
      disabled={busy}
      onClick={() => {
        retryAction(executionId);
      }}
    >
      <RotateCcw className="size-3" aria-hidden="true" /> Retry
    </button>
  );
}
