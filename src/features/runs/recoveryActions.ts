import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { agentRuntime } from '@/app/agentRuntime';
import { ROUTES } from '@/app/navigation';
import { toast } from '@/components/toast/toastStore';
import type { ExecutionId } from '@/domain/ids';
import { classifyRunFailure, type RunFailure } from '@/domain/rules/runInsight';
import {
  actionRetries,
  runRecovery,
  type ActionRetry,
  type RunRecovery,
} from '@/domain/rules/runRecovery';
import type { Run } from '@/domain/types';
import { agentReadiness } from '@/features/agents/readiness';
import { useProviders } from '@/features/agents/useProviders';
import { useRuns } from '@/stores/runs';
import { useWorkspace } from '@/stores/workspace';

/*
 * R7.7: the existing recovery actions, asked and pressed the same way on every screen
 * (run page, run cards, plan page). What may be offered is the domain's `runRecovery`,
 * which asks the rules the runtime applies; the runtime and the gateway check again when
 * a button is pressed. No screen decides eligibility by itself.
 */

/** What may be done about a run that stopped (null: it did not stop early). */
export function useRunRecovery(
  run: Run,
): { readonly failure: RunFailure; readonly recovery: RunRecovery } | null {
  const workspace = useWorkspace((state) => state);
  const runs = useRuns((all) => all);
  const registry = useProviders();
  const failure = useMemo(
    () => classifyRunFailure(run, workspace.executions),
    [run, workspace.executions],
  );
  // Not memoised: the registry is one object whose connections load after a reload.
  const notReady = agentReadiness(workspace, run.employeeId, (id) => registry.get(id) !== undefined)
    .issues.map((issue) => issue.text)
    .join(' ');
  return useMemo(
    () =>
      failure && {
        failure,
        recovery: runRecovery({
          run,
          failure,
          state: workspace,
          runs,
          executions: workspace.executions,
          notReady: notReady === '' ? [] : [notReady],
          accessActive: workspace.accessProfiles[run.employeeId]?.status === 'active',
        }),
      },
    [run, failure, workspace, runs, notReady],
  );
}

/** The failed actions of an ended run and whether each can be retried, as on its page. */
export function useActionRetries(run: Run): readonly ActionRetry[] {
  const workspace = useWorkspace((state) => state);
  const runs = useRuns((all) => all);
  return useMemo(
    () =>
      actionRetries({
        run,
        state: workspace,
        runs,
        executions: workspace.executions,
        accessActive: workspace.accessProfiles[run.employeeId]?.status === 'active',
      }),
    [run, workspace, runs],
  );
}

/** Runs `task` once at a time; a second press while it is under way does nothing. */
export function useOnce() {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const start = (task: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    void task().finally(() => {
      running.current = false;
      setBusy(false);
    });
  };
  return { busy, start };
}

/** What became of a run the founder just started, as recorded. */
function reportContinued(run: Run) {
  if (run.status === 'failed' || run.status === 'timed_out') {
    toast.error('It stopped again', run.error?.message ?? 'No error was recorded.');
  } else if (run.status === 'waiting_for_approval') {
    toast.info('Waiting for your approval', 'It proposed a change and waits for your decision.');
  } else if (run.status === 'cancelled') {
    toast.info('Stopped', 'The new run was stopped.');
  } else toast.success('Continued', 'The new run has ended; its page shows what it did.');
}

/**
 * Continuing, held by something that stays mounted (not the button, which goes away as
 * soon as the new run is recorded). The runtime answers when that run ends or waits, which
 * can be minutes later: with `follow`, only someone still looking is taken along to it.
 */
export function useContinue(run: Run, { follow }: { readonly follow: boolean }) {
  const navigate = useNavigate();
  const { busy, start } = useOnce();
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const continueRun = () => {
    start(async () => {
      const result = await agentRuntime.continueRun(run.id);
      if (!result.ok) {
        toast.error('Not continued', result.error.message);
        return;
      }
      if (result.repeated) {
        toast.info('Already continued', 'One run continues it; nothing new was started.');
      } else reportContinued(result.run);
      if (follow && here.current) void navigate(`${ROUTES.runs}/${result.run.id}`);
    });
  };
  return { busy, continueRun };
}

/** The action a retry run submitted, as last recorded. */
export const lastAction = (run: Run) => run.steps.filter((step) => step.kind === 'action').at(-1);

export function useRetryAction(run: Run) {
  const { busy, start } = useOnce();
  const retryAction = (executionId: ExecutionId) => {
    start(async () => {
      const result = await agentRuntime.retryAction(run.id, executionId);
      if (!result.ok) toast.error('Not retried', result.error.message);
      else if (result.repeated) {
        toast.info('Already retried', 'This action has a retry run; it will not run twice.');
      } else {
        const step = lastAction(result.run);
        if (step?.status === 'succeeded')
          toast.success('Retried', 'The action succeeded this time.');
        else if (step?.status === 'awaiting_approval') {
          toast.info('Waiting for your approval', 'The retry goes ahead only if you approve it.');
        } else {
          const why = step?.outcome.trim() ?? '';
          toast.error('Retried, but not done', why === '' ? 'No reason was recorded.' : why);
        }
      }
    });
  };
  return { busy, retryAction };
}
