import { useMemo, type ReactNode } from 'react';
import { Link } from 'react-router';
import { employeeProfilePath } from '@/app/navigation';
import { Badge } from '@/components/Badge';
import { RelativeTime } from '@/components/time';
import { runReport, type ReportAction, type RunReport as Report } from '@/domain/rules/runReport';
import { isTerminalRunStatus, type Run } from '@/domain/types';
import { DELIVERABLE_STATUS, STEP_STATUS } from '@/features/agents/runPresentation';
import { APPROVAL_STATUS } from '@/features/approvals/statusLabels';
import { useApprovalNow } from '@/features/common/approvalNow';
import { useWorkspace } from '@/stores/workspace';
import { EntityRef } from './EntityRef';
import { REPORT_ID, REPORT_RETENTION } from './reportLink';

const titleOf = (run: Run) =>
  run.deliverable ? 'Deliverable' : run.origin === 'message' ? 'Reply' : 'Report';

/**
 * R7.6: the one view of a run's result, on its page and in every run card: what the
 * employee SAID beside what the system actually EXECUTED. The words prove nothing on
 * their own; the actions come from the records (domain/rules/runReport.ts). The two sit
 * side by side when there is room in their container, not merely on a wide screen.
 */
export function RunReport({ run, variant }: { run: Run; variant: 'page' | 'card' }) {
  const executions = useWorkspace((state) => state.executions);
  const approvals = useWorkspace((state) => state.approvals);
  const employee = useWorkspace((state) => state.employees[run.employeeId]);
  const now = useApprovalNow();
  const report = useMemo(
    () => runReport(run, executions, approvals, now),
    [run, executions, approvals, now],
  );
  const page = variant === 'page';
  const Title = page ? 'h2' : 'h4';
  const title = titleOf(run);
  return (
    <section
      id={page ? REPORT_ID : undefined}
      aria-label={title}
      tabIndex={page ? -1 : undefined}
      className={
        page
          ? '@container scroll-mt-4 rounded-lg focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-focus'
          : '@container mt-3'
      }
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Title className={page ? 'text-base font-semibold' : 'text-sm font-semibold'}>
          {title}
        </Title>
        {report.status ? (
          <>
            <Badge tone={DELIVERABLE_STATUS[report.status].tone}>
              {DELIVERABLE_STATUS[report.status].label}
            </Badge>
            <span className="text-xs text-muted">from the plan and the records</span>
          </>
        ) : null}
      </div>
      {page ? (
        <p className="mt-1 text-xs text-muted">
          {employee ? (
            <>
              <Link
                to={employeeProfilePath(employee.id)}
                className="rounded-sm font-medium text-accent-strong hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
              >
                {employee.name}
              </Link>
              , {employee.role}
            </>
          ) : (
            run.employeeId
          )}
          {report.writtenAt ? (
            <>
              {' '}
              · written <RelativeTime iso={report.writtenAt} />
            </>
          ) : null}
        </p>
      ) : null}
      <div className="mt-2 grid gap-4 @2xl:grid-cols-2">
        <Said run={run} report={report} page={page} />
        <Executed run={run} actions={report.actions} page={page} />
      </div>
      {page ? <p className="mt-2 text-xs text-muted">{REPORT_RETENTION}</p> : null}
    </section>
  );
}

function Panel({
  title,
  note,
  page,
  children,
}: {
  title: string;
  note: string;
  page: boolean;
  children: ReactNode;
}) {
  const Title = page ? 'h3' : 'h5';
  return (
    <section
      className={
        page
          ? 'min-w-0 rounded-xl border border-line bg-card p-4 shadow-card'
          : 'min-w-0 rounded-md bg-surface-raised p-2.5'
      }
    >
      <Title className={page ? 'text-sm font-semibold' : 'text-xs font-semibold'}>{title}</Title>
      <p className="mt-0.5 text-xs text-muted">{note}</p>
      {children}
    </section>
  );
}

/** The report, as written, with any claimed change that no record backs. */
function Said({ run, report, page }: { run: Run; report: Report; page: boolean }) {
  const { author, unverified } = report;
  const byEmployee = author !== 'runtime';
  return (
    <Panel
      page={page}
      title="What the employee said"
      note={
        byEmployee
          ? 'Their own words. They prove nothing on their own; compare with what was executed.'
          : run.origin === 'retry'
            ? 'Nothing: this run only retried one action. Project HQ wrote this.'
            : 'The employee did not write a report; Project HQ wrote this because the run ended early.'
      }
    >
      {author === null ? (
        <p className="mt-3 text-sm text-muted">
          {isTerminalRunStatus(run.status) ? 'No report was written.' : 'Nothing yet.'}
        </p>
      ) : (
        <div className="mt-3 flex max-w-measure flex-col gap-2 text-sm">
          {report.objective && page ? (
            <p className="break-words">
              <span className="text-xs text-muted">Objective · </span>
              {report.objective}
            </p>
          ) : null}
          {report.summary.trim() ? (
            <p className="whitespace-pre-wrap break-words">{report.summary}</p>
          ) : null}
          <Items title="Findings" items={report.findings} />
          <Items title="Recommendations" items={report.recommendations} />
          <Items title="Outstanding" items={report.outstanding} />
        </div>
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
            {unverified.map((claim, index) => (
              <li key={`${claim}-${String(index)}`} className="break-words">
                “{claim}”
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Panel>
  );
}

const NOT_DONE = new Set(['failed', 'denied', 'rejected', 'expired', 'cancelled', 'refused']);

/** What the system executed: this run's actions and how each ended. */
function Executed({
  run,
  actions,
  page,
}: {
  run: Run;
  actions: readonly ReportAction[];
  page: boolean;
}) {
  const count = (test: (action: ReportAction) => boolean) => actions.filter(test).length;
  const counts = [
    ['Proposed', actions.length],
    ['Approved by you', count((action) => action.approval === 'approved')],
    ['Executed', count((action) => action.status === 'succeeded')],
    ['Waiting', count((action) => action.status === 'awaiting_approval')],
    ['Not done', count((action) => NOT_DONE.has(action.status))],
  ] as const;
  return (
    <Panel
      page={page}
      title="What the system executed"
      note="From the execution and approval records."
    >
      {actions.length === 0 ? (
        <p className="mt-3 text-sm text-muted">
          {isTerminalRunStatus(run.status)
            ? 'No changes were proposed, so nothing was changed.'
            : 'No changes proposed yet.'}
        </p>
      ) : (
        <>
          {/* A run card counts its confirmed actions in its own header. */}
          {page ? (
            <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm" aria-label="Action counts">
              {counts.map(([label, value]) => (
                <div key={label} className="flex gap-1.5">
                  <dt className="text-muted">{label}</dt>
                  <dd className="font-medium">{value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          <ul className="mt-3 flex flex-col gap-2.5" aria-label="Actions">
            {actions.map((action) => (
              <li
                key={action.executionId}
                className="min-w-0 text-sm"
                data-evidence={action.source}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={STEP_STATUS[action.status].tone}>
                    {STEP_STATUS[action.status].label}
                  </Badge>
                  <span className="min-w-0 break-words">{action.summary}</span>
                </div>
                <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted">
                  {action.approval ? (
                    <span>Approval: {APPROVAL_STATUS[action.approval].label.toLowerCase()}</span>
                  ) : action.source === 'execution' ? (
                    <span>No approval needed</span>
                  ) : null}
                  {action.entityIds.map((id) => (
                    <EntityRef key={id} id={id} />
                  ))}
                  {action.error ? (
                    <span className="min-w-0 break-words text-danger">{action.error}</span>
                  ) : null}
                  {action.source === 'run' ? (
                    <span>From the run’s own steps: the execution record is no longer kept.</span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
}

function Items({ title, items }: { title: string; items: readonly string[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <p className="text-xs font-medium text-muted">{title}</p>
      <ul className="mt-0.5 list-disc pl-4">
        {items.map((item, index) => (
          <li key={`${title}-${String(index)}`} className="whitespace-pre-wrap break-words">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}
