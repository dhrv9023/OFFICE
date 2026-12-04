import { useEffect, type ReactNode } from 'react';
import { workspaceLifecycle } from '@/commands';
import { useAppStatus } from '@/stores/appStatus';
import { startAgentServices } from './agentRuntime';
import { BootGate } from './BootGate';
import { startWorkforceServices } from './workforce';

/** Starts hydration once and gates the application on the result. */
export function AppBoot({ children }: { children: ReactNode }) {
  const phase = useAppStatus((state) => state.phase);

  useEffect(() => {
    // Idempotent, so React StrictMode's double effect run starts it only once.
    void workspaceLifecycle.initialize();
  }, []);

  const ready = phase.status === 'ready';
  useEffect(() => (ready ? startAgentServices() : undefined), [ready]);
  // Phase 2.7: launched plans' assignments and workforce notifications.
  useEffect(() => (ready ? startWorkforceServices() : undefined), [ready]);

  return (
    <BootGate phase={phase} lifecycle={workspaceLifecycle}>
      {children}
    </BootGate>
  );
}
