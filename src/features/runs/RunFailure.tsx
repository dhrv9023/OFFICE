import { RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { agentRuntime } from '@/app/agentRuntime';
import { ROUTES } from '@/app/navigation';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { toast } from '@/components/toast/toastStore';
import { classifyRunFailure } from '@/domain/rules/runInsight';
import type { Run } from '@/domain/types';
import { useRuns } from '@/stores/runs';
import { useWorkspace } from '@/stores/workspace';
import { EntityRef } from './EntityRef';

/**
 * Why an assignment did not complete (Phase 2.6): what happened, which
 * operation failed, what is already done (from execution records), what is
 * still waiting, whether continuing is safe, and what to do next. Continuing
 * starts a linked run; the runtime refuses any repeat of a confirmed action.
 */
export function RunFailure({ run }: { run: Run }) {
  const executions = useWorkspace((state) => state.executions);
  const continuation = useRuns((runs) => runs.find((item) => item.continuesRunId === run.id));
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const failure = classifyRunFailure(run, executions);
  if (!failure) return null;

  const continueRun = () => {
    setBusy(true);
    void agentRuntime.continueRun(run.id).then((result) => {
      setBusy(false);
      if (!result.ok) {
        toast.error('Not continued', result.error.message);
        return;
      }
      if (result.repeated) toast.info('Already continued', 'Opening the run that continues it.');
      else
        toast.success(
          'Continuing',
          'A new run picks up the assignment. Nothing already done is repeated.',
        );
      void navigate(`${ROUTES.runs}/${result.run.id}`);
    });
  };

  return (
    <section
      aria-label="Why it stopped"
      className="rounded-lg border border-line bg-surface-raised p-3 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">Why it stopped</h3>
        <Badge tone="danger">{failure.label}</Badge>
      </div>
      <dl className="mt-2 grid gap-x-6 gap-y-2 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <dt className="text-xs text-muted">What happened</dt>
          <dd className="mt-0.5 break-words">{failure.what}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Operation</dt>
          <dd className="mt-0.5 break-words">{failure.operation}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Still waiting for you</dt>
          <dd className="mt-0.5">
            {failure.pending === 0 ? 'Nothing' : `${String(failure.pending)} proposal(s)`}
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-xs text-muted">Already done (confirmed by execution records)</dt>
          <dd className="mt-0.5">
            {failure.succeeded.length === 0 ? (
              'Nothing was changed.'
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
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-xs text-muted">Is continuing safe?</dt>
          <dd className="mt-0.5 break-words">
            {failure.retry.safe
              ? 'Yes: a continuation re-reads the workspace, asks you again for every change, and cannot repeat anything listed above. '
              : 'Not recommended. '}
            {failure.retry.note}
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-xs text-muted">What you can do</dt>
          <dd className="mt-0.5">
            <ul className="list-disc pl-4">
              {failure.next.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </dd>
        </div>
      </dl>
      {continuation ? (
        <p className="mt-3 text-xs">
          Continued in{' '}
          <Link
            to={`${ROUTES.runs}/${continuation.id}`}
            className="rounded-sm font-medium text-accent-strong hover:underline"
          >
            {continuation.id}
          </Link>
          .
        </p>
      ) : failure.retry.kind !== 'none' ? (
        <Button size="sm" icon={RotateCcw} className="mt-3" onClick={continueRun} disabled={busy}>
          {failure.retry.kind === 'fix_first'
            ? 'Continue (after fixing the cause)'
            : 'Continue assignment'}
        </Button>
      ) : null}
    </section>
  );
}
