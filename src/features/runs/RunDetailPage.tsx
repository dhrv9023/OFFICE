import { ArrowLeft } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { ROUTES } from '@/app/navigation';
import { Badge } from '@/components/Badge';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { Page } from '@/components/Page';
import { RelativeTime } from '@/components/time';
import type { RunId } from '@/domain/ids';
import { runContext } from '@/domain/rules/runContext';
import { classifyRunFailure } from '@/domain/rules/runInsight';
import { RUN_LIMITS, type Run } from '@/domain/types';
import { PlanView } from '@/features/agents/PlanView';
import { STEP_KIND, stepShown, toolLabel } from '@/features/agents/runPresentation';
import { waitsOnExpired } from '@/domain/rules/runs';
import { useApprovalNow } from '@/features/common/approvalNow';
import { useRuns } from '@/stores/runs';
import { useWorkspace } from '@/stores/workspace';
import { EntityRef } from './EntityRef';
import { RunActivity } from './RunActivity';
import { RunContext } from './RunContext';
import { RunFailure } from './RunFailure';
import { useRunRecovery } from './recoveryActions';
import { RunReport } from './RunReport';
import { REPORT_ID } from './reportLink';

/**
 * One run, for the founder (Phase 2.6): what it is doing or why it stopped,
 * what the employee SAID, kept apart from what the system actually EXECUTED
 * (from the execution and approval records, with entity IDs), its plan, every
 * recorded step, and a diagnostic view of the conversation without raw
 * provider payloads.
 */
export function RunDetailPage() {
  const { runId } = useParams();
  const run = useRuns((runs) => runs.find((item) => item.id === (runId as RunId)));
  const employee = useWorkspace((state) => (run ? state.employees[run.employeeId] : undefined));
  const continuation = useRuns((runs) => runs.find((item) => item.continuesRunId === runId));
  const { hash } = useLocation();
  const approvals = useWorkspace((state) => state.approvals);
  const now = useApprovalNow();
  const expired = run !== undefined && waitsOnExpired(run, approvals, now);
  const found = run !== undefined;

  // R7.6: a link to the report lands on it. After the sheet has taken the focus (SheetHost).
  useEffect(() => {
    if (!found || hash !== `#${REPORT_ID}`) return;
    const frame = requestAnimationFrame(() => {
      const report = document.getElementById(REPORT_ID);
      report?.scrollIntoView({ block: 'start' });
      report?.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [found, hash, runId]);

  if (!run) {
    return (
      <Page title="Run">
        <EmptyState
          icon={ArrowLeft}
          title="Run not found"
          description={`It may have been removed with older history (the latest ${String(RUN_LIMITS.kept)} runs are kept), or the link is wrong. Nothing is rebuilt from other records.`}
        />
        <Link
          to={ROUTES.runs}
          className="mt-4 inline-block rounded-sm text-sm font-medium text-accent-strong hover:underline"
        >
          All runs
        </Link>
      </Page>
    );
  }

  return (
    <Page
      title={employee ? `${employee.name}’s run` : 'Run'}
      description={run.instruction}
      eyebrow={
        <Link
          to={ROUTES.runs}
          className="inline-flex items-center gap-1 rounded-sm text-sm font-medium text-accent-strong hover:underline"
        >
          <ArrowLeft className="size-3.5" aria-hidden="true" /> All runs
        </Link>
      }
    >
      <div className="flex max-w-5xl flex-col gap-6">
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
          <code className="font-mono">{run.id}</code>
          <span>
            {run.origin === 'message'
              ? 'From Talk'
              : run.origin === 'retry'
                ? 'Action retry'
                : 'Assignment'}
          </span>
          {run.providerId ? (
            <span>
              {run.providerId} · {run.model}
            </span>
          ) : null}
          <span>
            Started <RelativeTime iso={run.startedAt} />
          </span>
          {run.endedAt ? (
            <span>
              Ended <RelativeTime iso={run.endedAt} />
            </span>
          ) : null}
          {run.continuesRunId ? (
            <span>
              Continues <EntityRef id={run.continuesRunId} />
            </span>
          ) : null}
          {continuation ? (
            <span>
              Continued by <EntityRef id={continuation.id} />
            </span>
          ) : null}
        </p>

        {/* Why it stopped comes first: it is what the founder opens a failed run for. */}
        <FailureInspection run={run} />

        <Card className="p-4">
          <RunActivity run={run} />
        </Card>

        <RunReport run={run} variant="page" />
        <WorkContext run={run} />

        {run.plan ? (
          <Card className="p-4">
            <h2 className="text-sm font-semibold">Plan</h2>
            <PlanView plan={run.plan} requestExpired={expired} />
          </Card>
        ) : null}

        <Card className="p-4">
          <h2 className="text-sm font-semibold">
            Steps and tool calls{' '}
            <span className="font-normal text-muted">· {run.steps.length}</span>
          </h2>
          {run.steps.length === 0 ? (
            <p className="mt-2 text-sm text-muted">Nothing recorded yet.</p>
          ) : (
            <ol className="mt-3 flex flex-col gap-2 border-l border-line pl-3" aria-label="Steps">
              {run.steps.map((step, index) => (
                <li key={`${step.at}-${String(index)}`} className="min-w-0 text-sm">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-muted">{STEP_KIND[step.kind]}</span>
                    <span className="text-xs font-medium">{toolLabel(step.name)}</span>
                    <span className="text-xs text-muted">
                      <RelativeTime iso={step.at} />
                    </span>
                    <Badge tone={stepShown(run, step, expired).tone} className="ml-auto">
                      {stepShown(run, step, expired).label}
                    </Badge>
                  </div>
                  {step.input ? (
                    <p className="mt-0.5 text-xs break-words text-muted">{step.input}</p>
                  ) : null}
                  {step.outcome ? (
                    <p className="mt-0.5 text-xs break-words">{step.outcome}</p>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
        </Card>

        <Diagnostics run={run} />
      </div>
    </Page>
  );
}

/**
 * R7.5: why a run that did not finish stopped, what it was for, and what can be done.
 * Derived while rendering from the records, so it is never out of step with them.
 */
function FailureInspection({ run }: { run: Run }) {
  const workspace = useWorkspace((state) => state);
  const runs = useRuns((all) => all);
  const found = useRunRecovery(run);
  const context = useMemo(
    () => (found ? runContext(run, workspace, runs) : null),
    [run, found, workspace, runs],
  );
  if (!found || !context) return null;
  return (
    <>
      <RunFailure run={run} failure={found.failure} recovery={found.recovery} />
      <RunContext run={run} context={context} />
    </>
  );
}

/**
 * R7.6: what a finished run's report was for. A run that did not finish shows this above,
 * beside why it stopped; a one-off instruction or a conversation is linked to nothing.
 */
function WorkContext({ run }: { run: Run }) {
  const workspace = useWorkspace((state) => state);
  const runs = useRuns((all) => all);
  const context = useMemo(
    () =>
      (run.link !== null || run.origin === 'retry') &&
      classifyRunFailure(run, workspace.executions) === null
        ? runContext(run, workspace, runs)
        : null,
    [run, workspace, runs],
  );
  return context ? <RunContext run={run} context={context} /> : null;
}

/**
 * The conversation as the runtime kept it, for diagnosis. Closed by default.
 * Provider payloads (`raw`) are never shown; text is capped. Keys never reach
 * a run record (the provider service holds them; recording refuses anything
 * that looks like one).
 */
function Diagnostics({ run }: { run: Run }) {
  const cap = (text: string) => (text.length > 600 ? `${text.slice(0, 600)}…` : text);
  return (
    <details className="rounded-lg border border-line p-4 text-sm">
      <summary className="cursor-pointer font-semibold">
        Diagnostics: the conversation ({run.transcript.length} messages)
      </summary>
      <ol className="mt-3 flex flex-col gap-2">
        {run.transcript.map((message, index) => (
          <li key={String(index)} className="min-w-0 rounded-md bg-surface-raised p-2 text-xs">
            <p className="font-medium text-muted">
              {message.role === 'user'
                ? 'To the model'
                : message.role === 'assistant'
                  ? 'Model'
                  : 'Tool results'}
            </p>
            {message.role === 'tool' ? (
              <ul className="mt-1 flex flex-col gap-1">
                {message.results.map((result) => (
                  <li key={result.callId} className="break-words">
                    <span className="font-medium">{result.name}</span>:{' '}
                    {cap(JSON.stringify(result.content))}
                  </li>
                ))}
              </ul>
            ) : (
              <>
                {message.content ? (
                  <p className="mt-1 whitespace-pre-wrap break-words">{cap(message.content)}</p>
                ) : null}
                {message.role === 'assistant' && message.calls.length > 0 ? (
                  <ul className="mt-1 flex flex-col gap-1">
                    {message.calls.map((item) => (
                      <li key={item.id} className="break-words font-mono">
                        {item.name}({cap(JSON.stringify(item.args))})
                      </li>
                    ))}
                  </ul>
                ) : null}
              </>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}
