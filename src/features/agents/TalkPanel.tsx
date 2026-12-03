import { ArrowLeft, Send, Settings2, ShieldCheck } from 'lucide-react';
import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';
import { agentRuntime } from '@/app/agentRuntime';
import { commands } from '@/commands';
import { Avatar } from '@/components/Avatar';
import { Button, IconButton } from '@/components/Button';
import { cn } from '@/components/cn';
import { RelativeTime } from '@/components/time';
import { toast } from '@/components/toast/toastStore';
import { ACTIVE_RUN_STATUSES, USER_ACTOR } from '@/domain/types';
import { Section } from '@/features/office/inspectorParts';
import type { EmployeeSummary } from '@/stores/selectors';
import { useWorkspace } from '@/stores/workspace';
import { agentReadiness } from './readiness';
import { RunCard } from './RunCard';
import { useProviders, usesGeminiKey } from './useProviders';
import { useProviderStatus } from './useProviderStatus';
import { useRuns } from '@/stores/runs';

/**
 * Talk (Phase 2.1): a real, persisted conversation. The founder's message is a
 * Message record; if the employee can work, it starts a run whose final words are
 * sent back through the gateway (so `message.send` decides). What they did along
 * the way is shown from the run record, never as chat. An employee that cannot
 * run gets no composer and no pretend reply.
 */
export function TalkPanel({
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
  const allRuns = useRuns((all) => all);
  const { state: service } = useProviderStatus();
  const [draft, setDraft] = useState('');
  const formId = useId();
  const endRef = useRef<HTMLDivElement>(null);
  const registry = useProviders();
  const readiness = agentReadiness(workspace, employee.id, (id) => registry.get(id) !== undefined);
  const needsGeminiKey = usesGeminiKey(workspace.agentConfigs[employee.id]?.provider);
  const serviceOk =
    service.kind !== 'unreachable' &&
    !(needsGeminiKey && service.kind === 'ready' && !service.status.configured);
  const canTalk = readiness.ready && serviceOk;
  const thread = workspace.messages.filter(
    (message) =>
      (message.from === 'user' && message.to === employee.id) ||
      (message.from === employee.id && message.to === 'user'),
  );
  const runs = allRuns.filter((run) => run.employeeId === employee.id);
  const latest = [...runs].reverse().find((run) => run.origin === 'message');
  const busy = runs.find((run) => ACTIVE_RUN_STATUSES.has(run.status));

  useEffect(() => {
    const end = endRef.current;
    // Not every environment implements it (jsdom in tests).
    if (end && 'scrollIntoView' in end) end.scrollIntoView({ block: 'nearest' });
  }, [thread.length, latest?.status]);

  const send = (event: SyntheticEvent) => {
    event.preventDefault();
    const sent = commands.sendMessage(USER_ACTOR, { to: employee.id, body: draft });
    if (!sent.ok) {
      toast.error('Not sent', sent.error.message);
      return;
    }
    setDraft('');
    if (busy) {
      toast.info(
        `${employee.name} is busy`,
        'Your message is saved; they can read it in their next run.',
      );
      return;
    }
    void agentRuntime
      .start(employee.id, sent.value.body, { origin: 'message', messageId: sent.value.id })
      .then((result) => {
        if (!result.ok) toast.error(`${employee.name} could not start`, result.error.message);
      });
  };

  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-line px-2">
        <IconButton icon={ArrowLeft} label={`Back to ${employee.name}`} onClick={onBack} />
        <span className="text-sm text-muted">Talk</span>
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

      <Section title="Conversation">
        {thread.length === 0 ? (
          <p className="text-sm text-muted">No messages yet.</p>
        ) : (
          <ol className="flex flex-col gap-2" aria-label={`Conversation with ${employee.name}`}>
            {thread.map((message) => {
              const mine = message.from === 'user';
              return (
                <li key={message.id} className={cn('flex', mine ? 'justify-end' : 'justify-start')}>
                  <div
                    className={cn(
                      'max-w-[85%] rounded-lg px-3 py-2 text-sm',
                      mine ? 'bg-accent-soft' : 'border border-line bg-surface-raised',
                    )}
                  >
                    <p className="text-xs font-medium text-muted">{mine ? 'You' : employee.name}</p>
                    <p className="mt-0.5 whitespace-pre-wrap break-words">{message.body}</p>
                    <p className="mt-1 text-[11px] text-muted">
                      <RelativeTime iso={message.createdAt} />
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        {latest ? (
          <div className="mt-3">
            <p className="mb-1.5 text-xs text-muted">What they did with your last message</p>
            <RunCard run={latest} compact />
            {latest.status === 'completed' &&
            latest.steps.at(-1)?.kind === 'reply' &&
            latest.steps.at(-1)?.status !== 'succeeded' ? (
              <p className="mt-2 text-xs text-muted">
                Their answer could not be sent to you as a message ({latest.steps.at(-1)?.outcome}).
                It is kept in the run record above.
              </p>
            ) : null}
          </div>
        ) : null}
        <div ref={endRef} />
      </Section>

      <Section title="Message">
        {!canTalk ? (
          <div
            role="note"
            className="mb-3 rounded-lg border border-dashed border-line bg-surface-raised p-3 text-sm"
          >
            <p className="font-medium">
              {readiness.ready
                ? `${employee.name} cannot answer right now`
                : `${employee.name} is not connected to an AI agent yet`}
            </p>
            <ul className="mt-1 list-disc pl-4 text-muted">
              {readiness.issues.map((issue) => (
                <li key={issue.text}>{issue.text}</li>
              ))}
              {service.kind === 'unreachable' ? <li>{service.message}</li> : null}
              {needsGeminiKey && service.kind === 'ready' && !service.status.configured ? (
                <li>No Gemini API key is configured.</li>
              ) : null}
            </ul>
            <p className="mt-1 text-muted">
              Nothing here is simulated: until then, nobody reads or answers.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" icon={ShieldCheck} onClick={onManageAccess}>
                Access
              </Button>
              <Button size="sm" icon={Settings2} onClick={onConfigure}>
                AI configuration
              </Button>
            </div>
          </div>
        ) : !readiness.canReply ? (
          <p className="mb-2 text-xs text-muted">
            {employee.name} may not send you messages, so their answers stay in the run record.
          </p>
        ) : null}
        <form id={formId} onSubmit={send}>
          <label className="block">
            <span className="sr-only">
              Message to {employee.name}
              {canTalk ? '' : ' (not available yet)'}
            </span>
            <textarea
              disabled={!canTalk}
              rows={2}
              value={draft}
              maxLength={4000}
              onChange={(event) => {
                setDraft(event.target.value);
              }}
              placeholder={`Message ${employee.name}…`}
              className="w-full resize-none rounded-md border border-line bg-surface-sunken px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"
            />
          </label>
          <Button
            type="submit"
            icon={Send}
            variant="primary"
            className="mt-2 w-full"
            disabled={!canTalk || draft.trim() === ''}
          >
            {canTalk ? 'Send' : 'Send (not available)'}
          </Button>
        </form>
      </Section>
    </>
  );
}
