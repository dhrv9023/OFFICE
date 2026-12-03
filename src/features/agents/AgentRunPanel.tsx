import { ArrowLeft, Play, Settings2, ShieldCheck } from 'lucide-react';
import { useId, useState, type SyntheticEvent } from 'react';
import { agentRuntime } from '@/app/agentRuntime';
import { Avatar } from '@/components/Avatar';
import { Badge } from '@/components/Badge';
import { Button, IconButton } from '@/components/Button';
import { Textarea } from '@/components/Field';
import { toast } from '@/components/toast/toastStore';
import { ACTIVE_RUN_STATUSES, RUN_LIMITS } from '@/domain/types';
import { Section } from '@/features/office/inspectorParts';
import type { EmployeeSummary } from '@/stores/selectors';
import { useWorkspace } from '@/stores/workspace';
import { agentReadiness } from './readiness';
import { RunCard } from './RunCard';
import { useProviders, usesGeminiKey } from './useProviders';
import { useProviderStatus } from './useProviderStatus';
import { useRuns } from '@/stores/runs';

const HISTORY = 6;

/**
 * Give an AI employee an instruction and watch the real run: its state, each
 * tool it used, what it proposed and what the company confirmed. Nothing here is
 * simulated; every line comes from the durable run record.
 */
export function AgentRunPanel({
  member,
  onBack,
  onManageAccess,
  onConfigure,
}: {
  member: EmployeeSummary;
  onBack: () => void;
  onManageAccess: () => void;
  onConfigure: () => void;
}) {
  const { employee, department } = member;
  const workspace = useWorkspace((state) => state);
  const runs = useRuns((all) => all);
  const { state: service } = useProviderStatus();
  const [instruction, setInstruction] = useState('');
  const [starting, setStarting] = useState(false);
  const formId = useId();
  const registry = useProviders();
  const readiness = agentReadiness(workspace, employee.id, (id) => registry.get(id) !== undefined);
  const needsGeminiKey = usesGeminiKey(workspace.agentConfigs[employee.id]?.provider);
  const mine = runs
    .filter((run) => run.employeeId === employee.id)
    .slice()
    .reverse();
  const live = mine.find((run) => ACTIVE_RUN_STATUSES.has(run.status));
  const history = mine.filter((run) => run !== live).slice(0, HISTORY);
  const keyMissing = needsGeminiKey && service.kind === 'ready' && !service.status.configured;

  const start = (event: SyntheticEvent) => {
    event.preventDefault();
    setStarting(true);
    const pending = agentRuntime.start(employee.id, instruction);
    // The run record appears at once; the promise only settles when it ends or waits.
    setInstruction('');
    setStarting(false);
    void pending.then((result) => {
      if (!result.ok) toast.error('Not started', result.error.message);
      else if (result.run.status === 'waiting_for_approval') {
        toast.info(
          'Waiting for your approval',
          `${employee.name} proposed something that needs you.`,
        );
      } else if (result.run.status === 'failed') {
        toast.error(`${employee.name}’s run failed`, result.run.error?.message ?? '');
      }
    });
  };

  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-line px-2">
        <IconButton icon={ArrowLeft} label={`Back to ${employee.name}`} onClick={onBack} />
        <span className="text-sm text-muted">Work with AI</span>
      </div>
      <Section>
        <div className="flex items-center gap-3">
          <Avatar avatarId={employee.avatarId} color={department?.color} size="lg" />
          <div className="min-w-0">
            <h2 id="inspector-title" className="text-base font-semibold break-words">
              {employee.name}
            </h2>
            <p className="text-sm text-muted">{employee.role}</p>
          </div>
        </div>
      </Section>

      <Section title="Instruction">
        {!readiness.ready || keyMissing || service.kind === 'unreachable' ? (
          <div
            role="note"
            className="mb-3 rounded-lg border border-dashed border-line bg-surface-raised p-3 text-sm"
          >
            <p className="font-medium">{employee.name} cannot run yet</p>
            <ul className="mt-1 list-disc pl-4 text-muted">
              {readiness.issues.map((issue) => (
                <li key={issue.text}>{issue.text}</li>
              ))}
              {service.kind === 'unreachable' ? <li>{service.message}</li> : null}
              {keyMissing ? <li>No Gemini API key is configured.</li> : null}
            </ul>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" icon={ShieldCheck} onClick={onManageAccess}>
                Access
              </Button>
              <Button size="sm" icon={Settings2} onClick={onConfigure}>
                AI configuration
              </Button>
            </div>
          </div>
        ) : null}
        <form id={formId} onSubmit={start} className="flex flex-col gap-2">
          <Textarea
            label={`What should ${employee.name} do?`}
            value={instruction}
            maxLength={RUN_LIMITS.instruction}
            disabled={!readiness.ready || live !== undefined}
            placeholder="Review the active project and identify the most important outstanding task…"
            onChange={(event) => {
              setInstruction(event.target.value);
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              variant="primary"
              icon={Play}
              loading={starting}
              disabled={!readiness.ready || live !== undefined || instruction.trim() === ''}
            >
              Start
            </Button>
            {live ? <Badge tone="warning">One run at a time</Badge> : null}
            {readiness.ready ? (
              <button
                type="button"
                className="ml-auto rounded-sm text-xs font-medium text-accent-strong hover:underline"
                onClick={onConfigure}
              >
                AI configuration
              </button>
            ) : null}
          </div>
          <p className="text-xs text-muted">
            Everything they propose is checked against their access; some actions wait for your
            approval.
          </p>
        </form>
      </Section>

      {live ? (
        <Section title="Now">
          <RunCard run={live} />
        </Section>
      ) : null}

      <Section title={`History · ${String(mine.length - (live ? 1 : 0))}`}>
        {history.length === 0 ? (
          <p className="text-sm text-muted">No finished runs yet.</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {history.map((run) => (
              <li key={run.id}>
                <RunCard run={run} compact />
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
