import { RotateCcw } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { ROUTES } from '@/app/navigation';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { RelativeTime } from '@/components/time';
import { isFailedRun, type FailureResolution } from '@/domain/rules/failureResolution';
import type { FailureBasis, RunFailure as Failure } from '@/domain/rules/runInsight';
import type { ActionRetry, RunRecovery } from '@/domain/rules/runRecovery';
import type { Run } from '@/domain/types';
import { RUN_STATUS, STEP_STATUS, toolLabel } from '@/features/agents/runPresentation';
import { useWorkspace } from '@/stores/workspace';
import { EntityRef } from './EntityRef';
import { lastAction, useContinue, useRetryAction } from './recoveryActions';

/**
 * Why an assignment did not complete (Phase 2.6; R7.5): what is recorded and how it
 * was recognised, what is already done, whether the work still needs the founder,
 * and the existing recovery actions that apply now. A cause the record does not
 * identify is called unknown; nothing is guessed.
 */
export function RunFailure({
  run,
  failure,
  recovery,
}: {
  run: Run;
  failure: Failure;
  recovery: RunRecovery;
}) {
  const unknown = failure.category === 'unknown';
  const failed = isFailedRun(run);
  return (
    <section
      aria-label="Why it stopped"
      data-failure-category={failure.category}
      className="rounded-lg border border-line bg-surface-raised p-4 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">Why it stopped</h2>
        <Badge tone={RUN_STATUS[run.status].tone}>{RUN_STATUS[run.status].label}</Badge>
        <Badge tone={unknown || !failed ? 'neutral' : 'danger'}>{failure.label}</Badge>
        {run.endedAt ? (
          <span className="text-xs text-muted">
            <RelativeTime iso={run.endedAt} />
          </span>
        ) : null}
      </div>
      {failed ? <Resolution settled={recovery.settled} /> : null}

      <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2">
        <Fact label={unknown ? 'What is recorded' : 'What happened'} wide>
          {failure.what}
          {unknown ? (
            <p className="mt-1 text-muted">
              The record does not identify a specific cause, so none is suggested here.
            </p>
          ) : null}
        </Fact>
        <Fact label="How this is known">{basisText(failure.basis)}</Fact>
        <Fact label="Operation">{failure.operation}</Fact>
        {run.plan ? <Fact label="Its own steps">{stepsText(run)}</Fact> : null}
        <Fact label="Still waiting for you">
          {failure.pending === 0 ? 'Nothing' : `${String(failure.pending)} proposal(s)`}
        </Fact>
        <Fact label="Already done (confirmed by execution records)" wide>
          {failure.succeeded.length === 0 ? (
            'No change is confirmed.'
          ) : (
            <ul className="flex flex-col gap-1">
              {failure.succeeded.map((item) => (
                <li key={item.executionId} className="break-words">
                  {item.summary}{' '}
                  {item.entityIds.map((id) => (
                    <EntityRef key={id} id={id} />
                  ))}
                </li>
              ))}
            </ul>
          )}
        </Fact>
      </dl>
      <Recovery run={run} failure={failure} recovery={recovery} />
    </section>
  );
}

function Fact({
  label,
  wide = false,
  children,
}: {
  label: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={wide ? 'min-w-0 sm:col-span-2' : 'min-w-0'}>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 break-words">{children}</dd>
    </div>
  );
}

function basisText(basis: FailureBasis): ReactNode {
  const code = (value: string) => (
    <code className="font-mono text-xs break-all">{value || '(empty)'}</code>
  );
  switch (basis.kind) {
    case 'error_code':
      return <>The run’s recorded error: {code(basis.code)}</>;
    case 'error_message':
      return (
        <>Judged from the wording of the provider’s message; the code is only {code(basis.code)}</>
      );
    case 'step':
      return `Its last unsuccessful recorded step: ${toolLabel(basis.name)} (${STEP_STATUS[basis.status].label.toLowerCase()})`;
    case 'unrecognised_error':
      return <>An error is recorded, but it names no known cause: {code(basis.code)}</>;
    case 'ended_early':
      return 'The run ended without an error, before its work was complete.';
    case 'nothing_recorded':
      return 'No error and no failed step are recorded.';
  }
}

function stepsText(run: Run): string {
  const steps = run.plan?.steps ?? [];
  const count = (...statuses: string[]) =>
    steps.filter((step) => statuses.includes(step.status)).length;
  const done = count('completed');
  const failed = count('failed');
  const skipped = count('skipped');
  return [
    `${String(done)} of ${String(steps.length)} completed`,
    failed > 0 ? `${String(failed)} failed` : null,
    skipped > 0 ? `${String(skipped)} skipped` : null,
    steps.length - done - failed - skipped > 0
      ? `${String(steps.length - done - failed - skipped)} not done`
      : null,
  ]
    .filter(Boolean)
    .join(', ');
}

/* ───────── Does it still need the founder? (the R7.1 rule) ───────── */

function Resolution({ settled }: { settled: FailureResolution | null }) {
  return (
    <p className="mt-2" data-resolution={settled?.kind ?? 'unresolved'}>
      <span className="font-medium">{settled ? 'Resolved since.' : 'Not resolved.'}</span>{' '}
      {settled ? (
        <>
          <SettledBy settled={settled} /> The failure below stays on record.
        </>
      ) : (
        'No later record shows this work finished, moved or called off.'
      )}
    </p>
  );
}

function SettledBy({ settled }: { settled: FailureResolution }) {
  const employees = useWorkspace((state) => state.employees);
  switch (settled.kind) {
    case 'continued':
      return (
        <>
          Continued in{' '}
          <Link
            to={`${ROUTES.runs}/${settled.runId}`}
            className="rounded-sm font-medium break-all text-accent-strong hover:underline"
          >
            {settled.runId}
          </Link>
          .
        </>
      );
    case 'plan_cancelled':
      return 'Its plan was cancelled.';
    case 'plan_closed':
      return 'Its plan was closed.';
    case 'reassigned':
      return `The work now belongs to ${employees[settled.employeeId]?.name ?? 'someone else'}.`;
    case 'task_completed':
      return 'Its task is done.';
    case 'task_cancelled':
      return 'Its task was cancelled.';
    case 'meeting_ended':
      return 'The meeting it prepared for has ended.';
  }
}

/* ───────── Existing recovery actions ───────── */

function Recovery({
  run,
  failure,
  recovery,
}: {
  run: Run;
  failure: Failure;
  recovery: RunRecovery;
}) {
  const { settled, canContinue, continueUnavailable, retries } = recovery;
  const { busy, continueRun } = useContinue(run, { follow: true });
  return (
    <section aria-label="What you can do" className="mt-4 border-t border-line pt-3">
      <h3 className="text-sm font-semibold">What you can do</h3>
      {settled ? (
        <p className="mt-1">
          <SettledBy settled={settled} />{' '}
          {settled.kind === 'continued'
            ? 'Follow the work there; this run is not started again.'
            : 'Nothing is offered here, so finished or cancelled work is not done again.'}
        </p>
      ) : null}
      {canContinue ? (
        <div className="mt-2 flex flex-col gap-2">
          <div>
            <p className="text-xs text-muted">Is continuing safe?</p>
            <p className="mt-0.5 break-words">
              {failure.retry.note} A new run reads the workspace again and goes through the same
              checks and approvals; a proposal that exactly repeats something confirmed above is
              refused. Continuing does not fix the cause.
            </p>
          </div>
          <ul className="list-disc pl-4">
            {failure.next.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <Button
            size="sm"
            icon={RotateCcw}
            className="self-start pointer-coarse:h-11"
            onClick={continueRun}
            disabled={busy}
          >
            {failure.retry.kind === 'fix_first'
              ? 'Continue (after fixing the cause)'
              : 'Continue assignment'}
          </Button>
        </div>
      ) : continueUnavailable ? (
        <p className="mt-1 break-words">
          <span className="font-medium">Continuing is not available.</span> {continueUnavailable}
        </p>
      ) : null}
      {retries.length > 0 ? (
        <div className="mt-3">
          <p className="text-xs text-muted">Failed actions</p>
          <ul className="mt-1 flex flex-col gap-2.5" aria-label="Failed actions">
            {retries.map((retry) => (
              <RetryItem key={retry.executionId} run={run} retry={retry} />
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function RetryItem({ run, retry }: { run: Run; retry: ActionRetry }) {
  const { busy, retryAction } = useRetryAction(run);
  const outcome = retry.retriedBy ? lastAction(retry.retriedBy)?.status : null;
  return (
    <li className="min-w-0" data-failed-action={retry.executionId}>
      <p className="break-words">{retry.summary}</p>
      {retry.error ? <p className="text-xs break-words text-muted">{retry.error}</p> : null}
      {retry.retriedBy ? (
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs">
          Retried{outcome ? `: ${STEP_STATUS[outcome].label.toLowerCase()}` : ''}
          <EntityRef id={retry.retriedBy.id} />
        </p>
      ) : retry.unavailable ? (
        <p className="mt-0.5 text-xs text-muted">Retry is not available. {retry.unavailable}</p>
      ) : (
        <Button
          size="sm"
          icon={RotateCcw}
          className="mt-1 pointer-coarse:h-11"
          disabled={busy}
          aria-label={`Retry this action: ${retry.summary}`}
          onClick={() => {
            retryAction(retry.executionId);
          }}
        >
          Retry this action
        </Button>
      )}
    </li>
  );
}
