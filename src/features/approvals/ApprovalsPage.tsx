import { CheckCircle2, ShieldCheck, XCircle } from 'lucide-react';
import { useEffect, useId, useMemo, useState, type SyntheticEvent } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { ROUTES } from '@/app/navigation';
import { commands, previewApproval } from '@/commands';
import { Link } from 'react-router';
import { cn } from '@/components/cn';
import type { ProjectId, TaskId } from '@/domain/ids';
import { EntityRef } from '@/features/runs/EntityRef';
import { PROJECT_STATUS, TASK_STATUS } from '@/features/common/presentation';
import { systemClock } from '@/services/clock';
import { Avatar } from '@/components/Avatar';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Dialog } from '@/components/Dialog';
import { EmptyState } from '@/components/EmptyState';
import { Textarea } from '@/components/Field';
import { Page } from '@/components/Page';
import { Tabs } from '@/components/Tabs';
import { RelativeTime } from '@/components/time';
import { toast } from '@/components/toast/toastStore';
import type { DomainError } from '@/domain/errors';
import { USER_ACTOR, type ApprovalRequest, type WorkspaceState } from '@/domain/types';
import { errorTitle } from '@/features/common/commandFeedback';
import { useWorkspace } from '@/stores/workspace';
import { describeInput } from './describeInput';
import { ExecutionLog } from './ExecutionLog';
import { APPROVAL_STATUS } from './statusLabels';
import { approvalStatusAt, awaitsDecision } from '@/domain/rules/runs';
import { useApprovalNow } from '@/features/common/approvalNow';
import { useRuns } from '@/stores/runs';
import { PERMISSIONS } from '@/domain/types';
import { toolLabel } from '@/features/agents/runPresentation';
import { toolForAction } from '@/app/agentRuntime';

type Tab = 'requests' | 'log';

/**
 * The founder's control room for AI employees: requests that need a decision,
 * past decisions, and the execution log of everything employees asked to do.
 */
export function ApprovalsPage() {
  const workspace = useWorkspace((state) => state);
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab: Tab = requested === 'log' ? requested : 'requests';
  // R7.7: what the founder can still decide; a request past its expiry is listed as expired.
  const now = useApprovalNow();
  const pending = workspace.approvals.filter((approval) => awaitsDecision(approval, now));
  const decided = [...workspace.approvals]
    .filter((approval) => !awaitsDecision(approval, now))
    .sort((a, b) => (b.decidedAt ?? b.createdAt).localeCompare(a.decidedAt ?? a.createdAt));

  // Phase 2.6: runs have their own page; the old tab link still works.
  if (requested === 'runs') return <Navigate to={ROUTES.runs} replace />;
  return (
    <Page
      title="Approvals"
      description="What AI employees asked to do. Actions that need you wait here until you decide; everything else they request is recorded in the execution log."
    >
      <div className="max-w-4xl">
        <Tabs
          label="Approvals"
          value={tab}
          onChange={(id) => {
            setParams(id === 'requests' ? {} : { tab: id }, { replace: true });
          }}
          tabs={[
            {
              id: 'requests',
              label: `Requests · ${String(pending.length)} waiting`,
              content:
                tab === 'requests' ? (
                  <Requests pending={pending} decided={decided} workspace={workspace} />
                ) : null,
            },
            {
              id: 'log',
              label: `Execution log · ${String(workspace.executions.length)}`,
              content: tab === 'log' ? <ExecutionLog workspace={workspace} /> : null,
            },
          ]}
        />
      </div>
    </Page>
  );
}

function Requests({
  pending,
  decided,
  workspace,
}: {
  pending: readonly ApprovalRequest[];
  decided: readonly ApprovalRequest[];
  workspace: WorkspaceState;
}) {
  const [deciding, setDeciding] = useState<{
    approval: ApprovalRequest;
    verdict: 'approve' | 'reject';
  } | null>(null);
  // R4: `?request=apr_…` (from "Needs you") brings that request into view and
  // gives it focus, a frame later so the sheet's own focus handling goes first.
  const [params] = useSearchParams();
  const requested = params.get('request');
  useEffect(() => {
    if (!requested) return;
    const frame = requestAnimationFrame(() => {
      const card = document.getElementById(`request-${requested}`);
      if (!card) return;
      // Focusing scrolls it into view.
      card.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [requested]);
  return (
    <div className="flex flex-col gap-10">
      <section aria-labelledby="pending-heading">
        <h2 id="pending-heading" className="mb-3 text-base font-semibold">
          Waiting for you <span className="font-normal text-muted">· {pending.length}</span>
        </h2>
        {pending.length === 0 ? (
          <EmptyState
            compact
            icon={ShieldCheck}
            title="Nothing to decide"
            description="When an AI employee proposes an action that needs you, it waits here and nothing happens until you decide."
          />
        ) : (
          <ul className="flex flex-col gap-3">
            {pending.map((approval) => (
              <li
                key={approval.id}
                id={`request-${approval.id}`}
                tabIndex={-1}
                aria-label={approval.summary}
                className={cn(
                  'rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-focus',
                  approval.id === requested && 'ring-2 ring-warning/60',
                )}
              >
                <RequestCard
                  approval={approval}
                  workspace={workspace}
                  onDecide={(verdict) => {
                    setDeciding({ approval, verdict });
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="decided-heading">
        <h2 id="decided-heading" className="mb-3 text-base font-semibold">
          Decided <span className="font-normal text-muted">· {decided.length}</span>
        </h2>
        {decided.length === 0 ? (
          <p className="text-sm text-muted">No decisions yet.</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {decided.map((approval) => (
              <li key={approval.id}>
                <RequestCard approval={approval} workspace={workspace} />
              </li>
            ))}
          </ul>
        )}
      </section>

      {deciding ? (
        <DecisionDialog
          key={deciding.approval.id + deciding.verdict}
          approval={deciding.approval}
          verdict={deciding.verdict}
          workspace={workspace}
          onClose={() => {
            setDeciding(null);
          }}
        />
      ) : null}
    </div>
  );
}

function RequestCard({
  approval,
  workspace,
  onDecide,
}: {
  approval: ApprovalRequest;
  workspace: WorkspaceState;
  onDecide?: (verdict: 'approve' | 'reject') => void;
}) {
  const requester = workspace.employees[approval.requesterId];
  const department = requester ? workspace.departments[requester.departmentId] : undefined;
  const shown = approvalStatusAt(approval, useApprovalNow());
  const status = APPROVAL_STATUS[shown];
  const lines = describeInput(approval.action.input, workspace);
  return (
    <Card className="p-4 sm:p-5">
      <div className="flex items-start gap-3">
        {requester ? (
          <Avatar avatarId={requester.avatarId} color={department?.color} size="md" />
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="font-medium">{approval.summary}</p>
            <Badge tone={status.tone}>{status.label}</Badge>
          </div>
          <p className="mt-0.5 text-sm text-muted">
            Requested by {requester?.name ?? approval.requesterId} ·{' '}
            <RelativeTime iso={approval.createdAt} />
            {shown === 'pending' ? (
              <>
                {' '}
                · expires <RelativeTime iso={approval.expiresAt} />
              </>
            ) : null}
          </p>
        </div>
      </div>
      <RequestOrigin approval={approval} />
      {shown === 'pending' ? <BeforeYouDecide approval={approval} workspace={workspace} /> : null}
      <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-muted">Their reason</dt>
          <dd className="mt-0.5">
            {approval.reason || <span className="text-muted">None given</span>}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Why it needs you</dt>
          <dd className="mt-0.5">{approval.policyReason}</dd>
        </div>
      </dl>
      {lines.length > 0 ? (
        <div className="mt-4 rounded-lg border border-line bg-surface-raised p-3">
          <p className="text-xs font-medium text-muted">Proposed change</p>
          <dl className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
            {lines.map((line) => (
              <div key={line.label} className="contents">
                <dt className="text-muted">{line.label}</dt>
                <dd className="break-words">{line.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
      {shown !== 'pending' ? (
        <p className="mt-3 text-sm text-muted">
          {status.label}
          {approval.decidedAt ? (
            <>
              {' '}
              · <RelativeTime iso={approval.decidedAt} />
            </>
          ) : null}
          {approval.decisionNote ? <> · “{approval.decisionNote}”</> : null}
        </p>
      ) : onDecide ? (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            variant="primary"
            icon={CheckCircle2}
            onClick={() => {
              onDecide('approve');
            }}
          >
            Approve…
          </Button>
          <Button
            icon={XCircle}
            onClick={() => {
              onDecide('reject');
            }}
          >
            Reject…
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

function DecisionDialog({
  approval,
  verdict,
  workspace,
  onClose,
}: {
  approval: ApprovalRequest;
  verdict: 'approve' | 'reject';
  workspace: WorkspaceState;
  onClose: () => void;
}) {
  const [note, setNote] = useState('');
  const [error, setError] = useState<DomainError | null>(null);
  // R7.7: the record as it is now: it may expire, or be decided in another tab, while this is open.
  const now = useApprovalNow();
  const current = workspace.approvals.find((item) => item.id === approval.id);
  const status = current ? approvalStatusAt(current, now) : null;
  const formId = useId();
  const requester = workspace.employees[approval.requesterId]?.name ?? 'the employee';
  const lines = useMemo(
    () => describeInput(approval.action.input, workspace),
    [approval, workspace],
  );

  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    const run = verdict === 'approve' ? commands.approveRequest : commands.rejectRequest;
    const result = run(USER_ACTOR, { approvalId: approval.id, note });
    if (!result.ok) {
      setError(result.error);
      return;
    }
    const { approval: decided } = result.value;
    if (decided.status === 'expired') {
      toast.error(
        'Not applied: the request expired',
        'Nobody decided in time, so it can never run.',
      );
    } else if (decided.status === 'stale') {
      toast.error('Not applied: the request is out of date', decided.decisionNote);
    } else if (decided.status === 'approved') {
      toast.success('Approved and applied', approval.summary);
    } else {
      toast.success('Request rejected', `${approval.summary}. Nothing was changed.`);
    }
    onClose();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      role="alertdialog"
      title={verdict === 'approve' ? 'Approve this request?' : 'Reject this request?'}
      description={
        verdict === 'approve'
          ? `${approval.summary}. It runs now, as ${requester}, if nothing it depends on has changed since the request. Otherwise it is marked out of date and nothing is applied.`
          : `${approval.summary}. Nothing will change. ${requester} can ask again later.`
      }
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            type="submit"
            form={formId}
            variant={verdict === 'approve' ? 'primary' : 'danger'}
            disabled={status !== 'pending'}
          >
            {verdict === 'approve' ? 'Approve and apply' : 'Reject'}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="flex flex-col gap-3">
        {status !== 'pending' ? (
          <p
            role="alert"
            className="rounded-lg border border-line bg-surface-raised px-3.5 py-2.5 text-sm"
          >
            {status === 'expired'
              ? 'This request has expired, so it can no longer be decided. Nothing was changed.'
              : status === null
                ? 'This request no longer exists.'
                : `This request is already decided: ${APPROVAL_STATUS[status].label.toLowerCase()}.`}
          </p>
        ) : null}
        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-danger/35 bg-danger/10 px-3.5 py-2.5 text-sm"
          >
            <p className="font-medium text-danger">{errorTitle(error)}</p>
            <p className="mt-0.5 text-muted">{error.message}</p>
          </div>
        ) : null}
        {lines.length > 0 ? (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-lg border border-line bg-surface-raised p-3 text-sm">
            {lines.map((line) => (
              <div key={line.label} className="contents">
                <dt className="text-muted">{line.label}</dt>
                <dd className="break-words">{line.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        <Textarea
          label="Note"
          hint={`Optional. Kept with the decision${verdict === 'reject' ? ' so the employee knows why' : ''}.`}
          value={note}
          data-autofocus
          onChange={(event) => {
            setNote(event.target.value);
          }}
        />
      </form>
    </Dialog>
  );
}

/**
 * Where a request came from (Phase 2.4): the assignment and plan step, or a Talk
 * conversation, plus the tool and the permission it uses. Read from the run
 * record and the tool registry, so it says what the employee was doing and
 * what kind of change this is, separate from any chat message.
 */
function RequestOrigin({ approval }: { approval: ApprovalRequest }) {
  // A stored run record (a stable reference): selecting a new object here would
  // re-render forever. The step is derived outside the selector.
  const run = useRuns((runs) =>
    runs.find(
      (item) =>
        item.pendingExecutionIds.includes(approval.executionId) ||
        item.steps.some((step) => step.executionId === approval.executionId),
    ),
  );
  const origin = run
    ? {
        run,
        step: run.plan?.steps.find((item) => item.executionIds.includes(approval.executionId)),
      }
    : undefined;
  const tool = toolForAction(approval.action.type);
  const permission =
    tool?.permission && tool.permission in PERMISSIONS
      ? PERMISSIONS[tool.permission as keyof typeof PERMISSIONS].label
      : null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
      <Badge tone="warning">Changes business data</Badge>
      {origin ? (
        <span className="break-words">
          {origin.run.origin === 'message' ? 'From a Talk conversation' : 'Assignment'}
          {origin.run.origin === 'instruction' ? `: “${origin.run.instruction.slice(0, 120)}”` : ''}
          {origin.step ? ` · step “${origin.step.title}”` : ''}
        </span>
      ) : null}
      {tool ? <span>Tool: {toolLabel(tool.name)}</span> : null}
      {permission ? <span>Permission: {permission}</span> : null}
    </div>
  );
}

/**
 * Phase 2.6: what approving would do right now, checked read-only with the same
 * rules as the approval itself (target unchanged, requester still permitted,
 * not expired), the target as it is now, and the evidence the employee had
 * gathered before proposing. Approval never overrides a failed check.
 */
function BeforeYouDecide({
  approval,
  workspace,
}: {
  approval: ApprovalRequest;
  workspace: WorkspaceState;
}) {
  const preview = previewApproval(workspace, approval, systemClock.now());
  const run = useRuns((runs) =>
    runs.find(
      (item) =>
        item.pendingExecutionIds.includes(approval.executionId) ||
        item.steps.some((step) => step.executionId === approval.executionId),
    ),
  );
  const proposedAt =
    run?.steps.findIndex((step) => step.executionId === approval.executionId) ?? -1;
  const reads = run
    ? run.steps
        .slice(0, proposedAt < 0 ? undefined : proposedAt)
        .filter((step) => step.kind === 'read' && step.status === 'ok')
    : [];
  const targetId = approval.target.id;
  const task = targetId ? workspace.tasks[targetId as TaskId] : undefined;
  const project = targetId ? workspace.projects[targetId as ProjectId] : undefined;
  const now = task
    ? `Task, now ${TASK_STATUS[task.status].label.toLowerCase()}`
    : project
      ? `Project, now ${PROJECT_STATUS[project.status].label.toLowerCase()}`
      : targetId
        ? 'No longer exists'
        : 'Something new (nothing existing is changed)';
  return (
    <div className="mt-4 rounded-lg border border-line p-3 text-sm" aria-label="Before you decide">
      <p className="text-xs font-medium text-muted">Before you decide</p>
      <dl className="mt-1.5 grid gap-x-6 gap-y-2 sm:grid-cols-2">
        <div className="min-w-0">
          <dt className="text-xs text-muted">Target</dt>
          <dd className="mt-0.5 break-words">
            {targetId ? <EntityRef id={targetId} /> : approval.target.label}
            <span className="block text-xs text-muted">{now}</span>
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted">If you approve now</dt>
          <dd
            className={cn(
              'mt-0.5 break-words',
              preview.applicable ? 'text-success' : 'text-warning',
            )}
          >
            {preview.applicable
              ? `It applies: unchanged since the request, and ${workspace.employees[approval.requesterId]?.name ?? 'the employee'} still holds the permission.`
              : preview.message}
          </dd>
        </div>
        <div className="min-w-0 sm:col-span-2">
          <dt className="text-xs text-muted">Evidence gathered before proposing</dt>
          <dd className="mt-0.5 break-words">
            {run ? (
              <>
                {reads.length === 0
                  ? 'Nothing was read first. '
                  : `Read ${[...new Set(reads.map((step) => toolLabel(step.name).toLowerCase()))].join(', ')} first. `}
                <Link
                  to={`${ROUTES.runs}/${run.id}`}
                  className="rounded-sm font-medium text-accent-strong hover:underline"
                >
                  Open the run
                </Link>
              </>
            ) : (
              'No run record found for this request.'
            )}
          </dd>
        </div>
      </dl>
    </div>
  );
}
