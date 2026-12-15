import { ShieldAlert } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router';
import type { ModalNoticeProps } from '@/components/modalNoticeContext';
import { awaitsDecision } from '@/domain/rules/runs';
import { useApprovalNow } from '@/features/common/approvalNow';
import { useWorkspace } from '@/stores/workspace';
import { ROUTES } from '../navigation';

/**
 * R5 (#25): shown inside every modal while requests wait for the founder, so a
 * pending approval is never hidden behind a dialog or the task drawer.
 *
 *  - Task drawer and ordinary dialogs: "Close and review" closes this modal the
 *    same way its own close button does (nothing is saved, nothing is decided),
 *    then opens the Approvals page. The decision is still made there, with its
 *    own confirmation; no approval dialog ever opens on top of another modal.
 *  - Confirmations: the notice only informs. A confirmation is answered first.
 *
 * The count comes from the approval records. Not shown on the Approvals page
 * itself (its own dialogs are the decisions).
 */
export function PendingApprovalsNotice({ kind, requestClose }: ModalNoticeProps) {
  const now = useApprovalNow();
  const pending = useWorkspace(
    (state) => state.approvals.filter((approval) => awaitsDecision(approval, now)).length,
  );
  const { pathname } = useLocation();
  const navigate = useNavigate();
  if (pending === 0 || pathname === ROUTES.approvals) return null;
  const text =
    pending === 1
      ? 'A request is waiting for your decision.'
      : `${String(pending)} requests are waiting for your decision.`;
  return (
    <div
      role="status"
      data-modal-notice={kind}
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-t-[inherit] border-b border-warning/30 bg-warning/10 px-4 py-2 text-sm"
    >
      <ShieldAlert className="size-4 shrink-0 text-warning" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        {text}
        {kind === 'confirmation' ? ' It stays in Needs you until you decide.' : ''}
      </span>
      {kind !== 'confirmation' && requestClose ? (
        <button
          type="button"
          onClick={() => {
            requestClose();
            void navigate(ROUTES.approvals);
          }}
          className="inline-flex min-h-8 items-center rounded-md px-2 text-sm font-medium text-accent-strong hover:underline pointer-coarse:min-h-11"
        >
          Close and review
        </button>
      ) : null}
    </div>
  );
}
