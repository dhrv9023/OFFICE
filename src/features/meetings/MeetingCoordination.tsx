import { ClipboardList, ListPlus, Send } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { agentRuntime } from '@/app/agentRuntime';
import { ROUTES } from '@/app/navigation';
import { commands } from '@/commands';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { Input, Textarea } from '@/components/Field';
import { toast } from '@/components/toast/toastStore';
import type { EmployeeId, MeetingId } from '@/domain/ids';
import { buildMeetingSummary, meetingPreparationInstruction } from '@/domain/rules/reports';
import { isTerminalRunStatus, USER_ACTOR } from '@/domain/types';
import { EntityRef } from '@/features/runs/EntityRef';
import { useRuns } from '@/stores/runs';
import { useWorkspace } from '@/stores/workspace';

/**
 * A meeting as a coordination tool (Phase 2.7). No simulated conversation:
 * participants prepare written updates through their own runs (read-only
 * preparation), the founder records the decisions, and the summary keeps
 * apart what was DECIDED (founder), what was REPORTED (employees) and what was
 * SUGGESTED (model-generated, a task only if the founder creates one).
 */
export function MeetingCoordination({ meetingId }: { meetingId: MeetingId }) {
  const meeting = useWorkspace((state) => state.meetings[meetingId]);
  const workspace = useWorkspace((state) => state);
  const runs = useRuns((list) => list);
  const [objective, setObjective] = useState(meeting?.objective ?? '');
  const [decision, setDecision] = useState('');
  if (!meeting) return null;
  const summary = buildMeetingSummary(meeting, runs);
  const open = meeting.status === 'scheduled' || meeting.status === 'in_progress';
  const name = (id: EmployeeId) => workspace.employees[id]?.name ?? id;
  const prepOf = (employeeId: EmployeeId) =>
    [...runs]
      .reverse()
      .find(
        (run) =>
          run.link?.kind === 'meeting_preparation' &&
          run.link.meetingId === meeting.id &&
          run.employeeId === employeeId,
      );

  const askToPrepare = () => {
    const instruction = meetingPreparationInstruction(meeting, workspace);
    let asked = 0;
    for (const employeeId of meeting.participantIds) {
      if (workspace.accessProfiles[employeeId]?.status !== 'active' || prepOf(employeeId)) continue;
      asked += 1;
      void agentRuntime
        .start(employeeId, instruction, {
          link: { kind: 'meeting_preparation', meetingId: meeting.id, employeeId },
        })
        .then((result) => {
          if (!result.ok)
            toast.error(`${name(employeeId)} could not prepare`, result.error.message);
        });
    }
    if (asked === 0)
      toast.info(
        'Nobody else to ask',
        'Participants with active AI access have already been asked.',
      );
    else
      toast.success(
        'Preparation requested',
        `${String(asked)} participant(s) are preparing their updates.`,
      );
  };
  const recordDecision = () => {
    const result = commands.recordMeetingDecision(USER_ACTOR, {
      meetingId: meeting.id,
      text: decision,
    });
    if (!result.ok) toast.error('Not recorded', result.error.message);
    else setDecision('');
  };
  const followUp = (text: string, employeeId: EmployeeId) => {
    const projectId = meeting.projectId;
    const department = workspace.employees[employeeId]?.departmentId;
    if (!projectId || !department) {
      toast.error(
        'Choose a project for the meeting first',
        'Follow-up tasks are created in the meeting’s project.',
      );
      return;
    }
    const result = commands.addMeetingFollowUp(USER_ACTOR, {
      meetingId: meeting.id,
      task: {
        projectId: projectId,
        departmentId: department,
        title: text.slice(0, 120),
        assigneeId: employeeId,
      },
    });
    if (result.ok) toast.success('Follow-up task created', result.value.title);
    else toast.error('Not created', result.error.message);
  };

  return (
    <section aria-label="Meeting coordination" className="flex flex-col gap-4 text-sm">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1">
          <Input
            label="Objective"
            placeholder="What should this meeting decide?"
            value={objective}
            disabled={!open}
            onChange={(event) => {
              setObjective(event.target.value);
            }}
          />
        </div>
        {open ? (
          <Button
            onClick={() => {
              const result = commands.setMeetingObjective(USER_ACTOR, {
                meetingId: meeting.id,
                objective,
              });
              if (result.ok) toast.success('Objective saved');
              else toast.error('Not saved', result.error.message);
            }}
          >
            Save
          </Button>
        ) : null}
      </div>

      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium">Participants and preparation</h3>
          {open ? (
            <Button size="sm" icon={ClipboardList} onClick={askToPrepare}>
              Ask participants to prepare
            </Button>
          ) : null}
        </div>
        <ul className="mt-2 flex flex-col gap-1">
          {meeting.participantIds.map((employeeId) => {
            const run = prepOf(employeeId);
            const state = !run
              ? workspace.accessProfiles[employeeId]?.status === 'active'
                ? { label: 'Not asked yet', tone: 'neutral' as const }
                : { label: 'No AI access', tone: 'neutral' as const }
              : !isTerminalRunStatus(run.status)
                ? { label: 'Preparing', tone: 'accent' as const }
                : run.deliverable?.status === 'completed' || run.status === 'completed'
                  ? { label: 'Update in', tone: 'success' as const }
                  : { label: 'Did not finish', tone: 'danger' as const };
            return (
              <li key={employeeId} className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{name(employeeId)}</span>
                <Badge tone={state.tone}>{state.label}</Badge>
                {run ? (
                  <Link
                    to={`${ROUTES.runs}/${run.id}`}
                    className="rounded-sm text-xs text-accent-strong hover:underline"
                  >
                    Their run
                  </Link>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>

      {meeting.agenda ? (
        <div>
          <h3 className="font-medium">Agenda</h3>
          <ol className="mt-1 list-decimal pl-5">
            {meeting.agenda
              .split('\n')
              .map((line) => line.trim())
              .filter(Boolean)
              .map((line) => (
                <li key={line}>{line}</li>
              ))}
          </ol>
        </div>
      ) : null}

      <div>
        <h3 className="font-medium">Decisions</h3>
        <p className="text-xs text-muted">Recorded by you. Only these are decisions.</p>
        {summary.decisions.length === 0 ? (
          <p className="mt-1 text-muted">None recorded.</p>
        ) : (
          <ul className="mt-1 list-disc pl-5" aria-label="Decisions">
            {summary.decisions.map((item) => (
              <li key={`${item.recordedAt}:${item.text}`}>{item.text}</li>
            ))}
          </ul>
        )}
        {meeting.status !== 'cancelled' ? (
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1">
              <Textarea
                label="Record a decision"
                value={decision}
                onChange={(event) => {
                  setDecision(event.target.value);
                }}
              />
            </div>
            <Button icon={Send} disabled={decision.trim() === ''} onClick={recordDecision}>
              Record
            </Button>
          </div>
        ) : null}
      </div>

      <div>
        <h3 className="font-medium">Updates from participants</h3>
        <p className="text-xs text-muted">Their own words, from their preparation. Not verified.</p>
        {summary.updates.length === 0 ? (
          <p className="mt-1 text-muted">
            {summary.awaiting.length > 0
              ? `Waiting for ${summary.awaiting.map(name).join(', ')}.`
              : 'None yet.'}
          </p>
        ) : (
          <ul className="mt-1 flex flex-col gap-1" aria-label="Updates">
            {summary.updates.map((item, index) => (
              <li key={`${item.runId}-${String(index)}`} className="break-words">
                {item.text} <span className="text-xs text-muted">— {name(item.employeeId)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {summary.unresolved.length > 0 ? (
        <div>
          <h3 className="font-medium">Unresolved, as reported</h3>
          <ul className="mt-1 list-disc pl-5">
            {summary.unresolved.map((item, index) => (
              <li key={`${item.runId}-u${String(index)}`} className="break-words">
                {item.text} <span className="text-xs text-muted">— {name(item.employeeId)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div>
        <h3 className="font-medium">Suggested follow-ups</h3>
        <p className="text-xs text-muted">
          AI-generated suggestions. None is a decision or a task until you create one.
        </p>
        {summary.suggestedFollowUps.length === 0 ? (
          <p className="mt-1 text-muted">None.</p>
        ) : (
          <ul className="mt-1 flex flex-col gap-1" aria-label="Suggested follow-ups">
            {summary.suggestedFollowUps.map((item, index) => (
              <li
                key={`${item.runId}-s${String(index)}`}
                className="flex flex-wrap items-center gap-2 break-words"
              >
                <span>{item.text}</span>
                <span className="text-xs text-muted">— {name(item.employeeId)}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={ListPlus}
                  onClick={() => {
                    followUp(item.text, item.employeeId);
                  }}
                >
                  Create task
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {summary.followUpTaskIds.length > 0 ? (
        <div>
          <h3 className="font-medium">Follow-up tasks</h3>
          <ul className="mt-1 flex flex-col gap-1">
            {summary.followUpTaskIds.map((id) => (
              <li key={id}>
                <EntityRef id={id} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
