import { Badge } from '@/components/Badge';
import { planStatus } from '@/domain/rules/plans';
import type { ExecutionPlan } from '@/domain/types';
import { PLAN_STATUS, PLAN_STEP_STATUS, REQUEST_EXPIRED, toolLabel } from './runPresentation';

/**
 * An employee's execution plan (Phase 2.4), as recorded: every step with its
 * state, what it may use, whether its changes need you, and how it ended. The
 * plan's status is derived from its steps; nothing here is estimated.
 */
export function PlanView({
  plan,
  requestExpired = false,
}: {
  plan: ExecutionPlan;
  /** R7.7: the request it waits for expired, so it no longer waits for the founder. */
  requestExpired?: boolean;
}) {
  const overall = planStatus(plan);
  const status =
    requestExpired && overall === 'waiting_for_approval' ? REQUEST_EXPIRED : PLAN_STATUS[overall];
  const finished = plan.steps.filter((step) =>
    ['completed', 'failed', 'skipped', 'cancelled'].includes(step.status),
  ).length;
  return (
    <section aria-label="Plan" className="mt-3 rounded-md border border-line p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-xs font-semibold tracking-wide text-muted uppercase">Plan</h4>
        <Badge tone={status.tone}>{status.label}</Badge>
        <span className="ml-auto text-xs text-muted">
          {String(finished)} of {String(plan.steps.length)} step
          {plan.steps.length === 1 ? '' : 's'} finished
        </span>
      </div>
      <p className="mt-1.5 text-sm break-words">{plan.objective}</p>
      <ol className="mt-2 flex flex-col gap-2">
        {plan.steps.map((step, index) => {
          const state =
            requestExpired && step.status === 'awaiting_approval'
              ? REQUEST_EXPIRED
              : PLAN_STEP_STATUS[step.status];
          return (
            <li
              key={step.id}
              className="min-w-0 rounded-md bg-surface-raised px-2.5 py-2"
              aria-current={step.status === 'running' ? 'step' : undefined}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-muted">{String(index + 1)}.</span>
                <span className="text-sm font-medium break-words">{step.title}</span>
                <Badge tone={state.tone} className="ml-auto">
                  {state.label}
                </Badge>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                <span>{step.risk === 'business_change' ? 'Changes data' : 'Read only'}</span>
                {step.needsApproval ? <span>· Needs your approval</span> : null}
                {step.risk === 'business_change' && !step.needsApproval ? (
                  <span>· May need your approval</span>
                ) : null}
                {step.tools.length > 0 ? (
                  <span className="break-words">· Uses {step.tools.map(toolLabel).join(', ')}</span>
                ) : null}
                {step.dependsOn.length > 0 ? (
                  <span>
                    · After step{step.dependsOn.length === 1 ? '' : 's'}{' '}
                    {step.dependsOn
                      .map((dep) => String(plan.steps.findIndex((item) => item.id === dep) + 1))
                      .join(', ')}
                  </span>
                ) : null}
              </div>
              {step.description ? (
                <p className="mt-1 text-xs break-words text-muted">{step.description}</p>
              ) : null}
              {step.outcome ? <p className="mt-1 text-xs break-words">{step.outcome}</p> : null}
              {step.toolCalls > 0 ? (
                <p className="mt-1 text-xs text-muted">
                  {String(step.toolCalls)} call{step.toolCalls === 1 ? '' : 's'}
                  {step.failures > 0 ? ` · ${String(step.failures)} refused or failed` : ''}
                  {step.executionIds.length > 0
                    ? ` · ${String(step.executionIds.length)} action${step.executionIds.length === 1 ? '' : 's'}`
                    : ''}
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
