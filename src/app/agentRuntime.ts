import { commands, gatewayFor, readerFor, runRecorder } from '@/commands';
import { err } from '@/domain/result';
import { SYSTEM_ACTOR } from '@/domain/types';
import { createGeminiProvider } from '@/providers/gemini';
import { createOpenAiCompatibleProvider } from '@/providers/openaiCompatible';
import { createMutableProviderRegistry } from '@/runtime/provider';
import { providerService } from '@/services/providerService';
import { agentCoordination, pageLostRunLock, startTabSync } from './agentCoordination';
import { createAgentRuntime } from '@/runtime/runtime';
import { systemClock } from '@/services/clock';
import { getAppStatus } from '@/stores/appStatus';
import { subscribeRuns } from '@/stores/runs';
import { getWorkspace, subscribeWorkspace } from '@/stores/workspace';

/*
 * Composition root of the agent runtime (Phase 2.1). The runtime receives only:
 * identity-bound gateways and readers, a read-only configuration lookup, the
 * provider registry (Google Gemini, through the local provider service), the run
 * recorder, a workspace-change signal and a "can we save?" check.
 *
 * No credential is held in the browser: the Gemini adapter talks to the provider
 * service, which adds the key.
 */

/** Gemini, plus one provider per model connection (Phase 2.2), refreshed from the service. */
export const providers = createMutableProviderRegistry([createGeminiProvider()]);

/** Re-reads the model connections from the provider service. Keeps the list if it is down. */
export async function refreshProviders(): Promise<void> {
  const result = await providerService.overview();
  if (!result.ok) return;
  providers.replace(
    result.value.connections.map((connection) =>
      createOpenAiCompatibleProvider({ connectionId: connection.id, label: connection.label }),
    ),
  );
}

export const agentRuntime = createAgentRuntime({
  gatewayFor,
  readerFor,
  configFor: (employeeId) => getWorkspace().agentConfigs[employeeId],
  providers,
  // Issue #24: a page that gave up its run lock records nothing more about runs.
  runs: {
    ...runRecorder,
    record: (run) =>
      pageLostRunLock()
        ? err({
            code: 'workspace_unavailable',
            message:
              'This page was put away while it was working; another tab may have taken over.',
          })
        : runRecorder.record(run),
  },
  // Decisions arrive as workspace changes; runs another tab wrote arrive as run
  // changes (Phase 2.3: their own store). Either can need a resume or a watcher.
  onWorkspaceChange: (listener) => {
    const stopWorkspace = subscribeWorkspace(() => {
      listener();
    });
    const stopRuns = subscribeRuns(listener);
    return () => {
      stopWorkspace();
      stopRuns();
    };
  },
  clock: systemClock,
  canPersist: () => {
    const { phase, operation, save, runSave, runStore } = getAppStatus();
    return (
      phase.status === 'ready' &&
      operation === null &&
      phase.storage === 'persistent' &&
      save.state !== 'error' &&
      // Phase 2.3: run history must be readable and writable too.
      runStore.state === 'ready' &&
      runSave.state !== 'error'
    );
  },
  maxRunDurationMs: 30 * 60_000,
  coordination: agentCoordination,
});

const SWEEP_MS = 60_000;
let started = false;

/**
 * Once the workspace is ready: close runs a reload interrupted, re-attach runs
 * waiting for approval, and expire overdue approvals now and every minute.
 */
export function startAgentServices(): () => void {
  if (started) return () => undefined;
  started = true;
  const sweep = () => {
    // `no_change` (nothing expired) and "not ready" are expected; nothing to report.
    commands.expireApprovals(SYSTEM_ACTOR);
    // Phase 2.2: a decided run whose resume was skipped is picked up here.
    agentRuntime.recheck();
  };
  const stopSync = startTabSync(() => {
    agentRuntime.recheck();
  });
  sweep();
  // Connections first, so recovered runs find their provider.
  void refreshProviders().finally(() => {
    void agentRuntime.recover();
  });
  const timer = setInterval(sweep, SWEEP_MS);
  return () => {
    clearInterval(timer);
    stopSync();
    started = false;
  };
}

/** For screens (Phase 2.4): the registered tool behind a business action type. */
export { toolForAction } from '@/runtime/tools';
