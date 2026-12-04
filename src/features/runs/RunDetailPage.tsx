import { ArrowLeft } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { ROUTES } from '@/app/navigation';
import { Badge } from '@/components/Badge';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { Page } from '@/components/Page';
import { RelativeTime } from '@/components/time';
import type { RunId } from '@/domain/ids';
import { claimedChanges } from '@/domain/rules/claims';
import { executionEntityIds } from '@/domain/rules/runInsight';
import type { Execution, Run } from '@/domain/types';
import { PlanView } from '@/features/agents/PlanView';
import { STEP_KIND, STEP_STATUS, toolLabel } from '@/features/agents/runPresentation';
import { APPROVAL_STATUS } from '@/features/approvals/statusLabels';
import { useRuns } from '@/stores/runs';
import { useWorkspace } from '@/stores/workspace';
import { EntityRef } from './EntityRef';
import { RunActivity } from './RunActivity';
import { RunFailure } from './RunFailure';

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

  if (!run) {
    return (
      <Page title="Run">
        <EmptyState
          icon={ArrowLeft}
          title="Run not found"
          description="It may have been removed with older history, or the link is wrong."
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
        <RunFailure run={run} />

        <Card className="p-4">
          <RunActivity run={run} />
        </Card>

        <div className="grid gap-4 lg:grid-cols-2">
          <Said run={run} />
          <Executed run={run} />
        </div>

        {run.plan ? (
          <Card className="p-4">
            <h2 className="text-sm font-semibold">Plan</h2>
            <PlanView plan={run.plan} />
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
                    <Badge tone={STEP_STATUS[step.status].tone} className="ml-auto">
                      {STEP_STATUS[step.status].label}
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

/** What the employee said: their own words, with unverified change claims flagged. */
function Said({ run }: { run: Run }) {
  const executions = useWorkspace((state) => state.executions);
  const deliverable = run.deliverable;
  const text = deliverable
    ? [deliverable.summary, ...deliverable.findings, ...deliverable.recommendations].join('\n')
    : run.result;
  const changed = executions.some(
    (execution) => execution.requestId.startsWith(`${run.id}:`) && execution.status === 'succeeded',
  );
  // With no confirmed change at all, any claim of one is not backed by the records.
  const unverified = changed ? [] : claimedChanges(text);
  return (
    <Card className="p-4">
      <h2 className="text-sm font-semibold">What the employee said</h2>
      <p className="mt-0.5 text-xs text-muted">
        Their own words. They prove nothing on their own; compare with what was executed.
      </p>
      {deliverable?.author === 'runtime' ? (
        <p className="mt-2 text-xs text-muted">
          The employee did not write a report; Project HQ wrote this because the run ended early.
        </p>
      ) : null}
      {text.trim() === '' ? (
        <p className="mt-3 text-sm text-muted">Nothing yet.</p>
      ) : deliverable ? (
        <div className="mt-3 flex flex-col gap-2 text-sm">
          {deliverable.objective ? (
            <p>
              <span className="text-xs text-muted">Objective · </span>
              {deliverable.objective}
            </p>
          ) : null}
          <p className="whitespace-pre-wrap break-words">{deliverable.summary}</p>
          <Items title="Findings" items={deliverable.findings} />
          <Items title="Recommendations" items={deliverable.recommendations} />
          <Items title="Outstanding" items={deliverable.outstanding} />
        </div>
      ) : (
        <p className="mt-3 text-sm whitespace-pre-wrap break-words">{run.result}</p>
      )}
      {unverified.length > 0 ? (
        <div
          role="note"
          className="mt-3 rounded-md border border-danger/35 bg-danger/10 p-2.5 text-xs"
        >
          <p className="font-medium text-danger">Not verified</p>
          <p className="mt-0.5">
            This report claims a change, but no change by this run is in the execution records:
          </p>
          <ul className="mt-1 list-disc pl-4">
            {unverified.map((claim) => (
              <li key={claim} className="break-words">
                “{claim}”
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Card>
  );
}

const FAILED = new Set(['failed', 'denied', 'rejected', 'expired', 'cancelled']);

/** What the system executed: this run's actions from the execution and approval records. */
function Executed({ run }: { run: Run }) {
  const executions = useWorkspace((state) => state.executions);
  const approvals = useWorkspace((state) => state.approvals);
  const own: readonly Execution[] = executions.filter(
    (execution) =>
      execution.requestId.startsWith(`${run.id}:`) && execution.action.type !== 'sendMessage',
  );
  const approved = own.filter((execution) =>
    approvals.some((item) => item.executionId === execution.id && item.status === 'approved'),
  ).length;
  const counts = [
    ['Proposed', own.length],
    ['Approved by you', approved],
    ['Executed', own.filter((execution) => execution.status === 'succeeded').length],
    ['Waiting', own.filter((execution) => execution.status === 'awaiting_approval').length],
    ['Not done', own.filter((execution) => FAILED.has(execution.status)).length],
  ] as const;
  return (
    <Card className="p-4">
      <h2 className="text-sm font-semibold">What the system executed</h2>
      <p className="mt-0.5 text-xs text-muted">From the execution and approval records.</p>
      <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm" aria-label="Action counts">
        {counts.map(([label, count]) => (
          <div key={label} className="flex gap-1.5">
            <dt className="text-muted">{label}</dt>
            <dd className="font-medium">{count}</dd>
          </div>
        ))}
      </dl>
      {own.length === 0 ? (
        <p className="mt-3 text-sm text-muted">No changes were proposed, so nothing was changed.</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-2.5" aria-label="Actions">
          {own.map((execution) => {
            const approval = approvals.find((item) => item.executionId === execution.id);
            const status = STEP_STATUS[execution.status];
            return (
              <li key={execution.id} className="min-w-0 text-sm">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={status.tone}>{status.label}</Badge>
                  <span className="break-words">{execution.summary}</span>
                </div>
                <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted">
                  {approval ? (
                    <span>Approval: {APPROVAL_STATUS[approval.status].label.toLowerCase()}</span>
                  ) : (
                    <span>No approval needed</span>
                  )}
                  {execution.status === 'succeeded'
                    ? executionEntityIds(execution).map((id) => <EntityRef key={id} id={id} />)
                    : null}
                  {execution.error ? (
                    <span className="text-danger">{execution.error.message}</span>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function Items({ title, items }: { title: string; items: readonly string[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <p className="text-xs font-medium text-muted">{title}</p>
      <ul className="mt-0.5 list-disc pl-4">
        {items.map((item, index) => (
          <li key={`${title}-${String(index)}`} className="break-words">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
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
