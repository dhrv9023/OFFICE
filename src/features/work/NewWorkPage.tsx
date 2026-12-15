import { ArrowLeft, ArrowRight, Rocket } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useBlocker, useNavigate, useSearchParams } from 'react-router';
import { ROUTES } from '@/app/navigation';
import { draftWithCoordinator } from '@/app/workforce';
import { commands } from '@/commands';
import { Button } from '@/components/Button';
import { cn } from '@/components/cn';
import { Dialog } from '@/components/Dialog';
import type { EmployeeId } from '@/domain/ids';
import { USER_ACTOR } from '@/domain/types';
import { useRuns } from '@/stores/runs';
import { selectEmployeeSummaries } from '@/stores/selectors';
import { useWorkspace } from '@/stores/workspace';
import {
  canEnter,
  checkDraft,
  draftInput,
  emptyDraft,
  firstBlockedStep,
  hasContent,
  launchDraft,
  rowsOfPlan,
  STEP_LABEL,
  STEPS,
  type Draft,
  type LaunchCommands,
  type Step,
} from './newWorkModel';
import {
  ContextStep,
  DescribeStep,
  LaunchStep,
  PlanStep,
  ReviewStep,
  type StepProps,
  type Suggestion,
} from './newWorkSteps';
import { useOwnerReadiness } from './useOwnerReadiness';

const QUESTION: Record<Step, string> = {
  describe: 'What should get done?',
  context: 'Where does it belong, and who could do it?',
  plan: 'Who does what?',
  review: 'Review the plan',
  launch: 'Ready to launch?',
};

/** The existing commands, in the shape the launch sequence uses. */
const LAUNCH_COMMANDS: LaunchCommands = {
  createProject: (name) => {
    const result = commands.createProject(USER_ACTOR, { name });
    return result.ok
      ? { ok: true, id: result.value.id }
      : { ok: false, message: result.error.message };
  },
  createPlan: (input) => {
    const result = commands.createPlan(USER_ACTOR, input);
    return result.ok
      ? { ok: true, id: result.value.id }
      : { ok: false, message: result.error.message };
  },
  updatePlan: (planId, patch) => {
    const result = commands.updatePlan(USER_ACTOR, { planId, patch });
    return result.ok ? { ok: true } : { ok: false, message: result.error.message };
  },
  launchPlan: (planId) => {
    const result = commands.launchPlan(USER_ACTOR, { planId });
    return result.ok
      ? { ok: true, plan: result.value }
      : { ok: false, message: result.error.message };
  },
};

/**
 * New work (R6): from an objective to launched assignments in five steps, beside
 * the office, over the existing plan commands. The draft lives in this page only.
 * Nothing is created by opening it, moving between steps or closing it: a project
 * (if new), the plan and its tasks are created when the founder presses Launch.
 * An AI model is asked only when the founder presses "Suggest a team".
 */
export function NewWorkPage() {
  const workspace = useWorkspace((state) => state);
  const runs = useRuns((list) => list);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const team = useMemo(() => selectEmployeeSummaries(workspace), [workspace]);
  const [draft, setDraft] = useState<Draft>(() => {
    const everyone = team.map((member) => member.employee.id);
    const asked = params.get('people');
    const preset = asked ? everyone.filter((id) => asked.split(',').includes(id)) : [];
    return emptyDraft(preset.length > 0 ? preset : everyone);
  });
  const change = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
  };
  const check = useMemo(() => checkDraft(draft, workspace), [draft, workspace]);
  /** The saved draft objective, readable after an await (the suggestion). */
  const planIdRef = useRef(draft.planId);
  useEffect(() => {
    planIdRef.current = draft.planId;
  }, [draft.planId]);
  const readiness = useOwnerReadiness(draft, workspace, runs);

  // The step is in the address, so Back and Forward move between steps with the
  // draft intact. A step is never entered past an earlier one that has a problem.
  const asked = STEPS.find((item) => item === params.get('step')) ?? 'describe';
  const step: Step = canEnter(asked, check) ? asked : (firstBlockedStep(check) ?? asked);
  const index = STEPS.indexOf(step);
  const [attempted, setAttempted] = useState<ReadonlySet<Step>>(new Set());
  const [focusRowId, setFocusRowId] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  const go = (next: Step) => {
    setParams(
      (current) => {
        const updated = new URLSearchParams(current);
        if (next === 'describe') updated.delete('step');
        else updated.set('step', next);
        return updated;
      },
      { replace: false },
    );
  };
  useEffect(() => {
    // On opening, the sheet takes the focus (R2); afterwards each step's heading does.
    if (first.current) {
      first.current = false;
      return;
    }
    const row = focusRowId
      ? document.querySelector<HTMLElement>(`[data-row="${focusRowId}"] [data-focus-row]`)
      : null;
    (row ?? heading.current)?.focus();
  }, [step, focusRowId]);

  /* ── Suggest a team (only when asked) ── */
  const coordinators = useMemo(
    () =>
      Object.values(workspace.employees)
        .filter((employee) => {
          const config = workspace.agentConfigs[employee.id];
          return Boolean(config?.provider) && config?.model !== '';
        })
        .map((employee) => ({
          id: employee.id,
          label: `${employee.name} · ${workspace.agentConfigs[employee.id]?.provider ?? ''} · ${workspace.agentConfigs[employee.id]?.model ?? ''}`,
        })),
    [workspace.employees, workspace.agentConfigs],
  );
  const [coordinatorId, setCoordinatorId] = useState<EmployeeId | ''>('');
  const coordinator = coordinators.find((item) => item.id === coordinatorId) ?? coordinators[0];
  const [suggesting, setSuggesting] = useState<Suggestion['state']>({ kind: 'idle' });
  const suggest = async () => {
    if (!coordinator || suggesting.kind === 'asking') return;
    const model = workspace.agentConfigs[coordinator.id]?.model ?? 'the model';
    setSuggesting({ kind: 'asking', model });
    const projectId =
      draft.createdProjectId ??
      (draft.project.mode === 'existing' && draft.project.id !== '' ? draft.project.id : null);
    const result = await draftWithCoordinator({
      objective: draft.objective,
      instructions: draft.instructions,
      projectId,
      coordinatorId: coordinator.id,
      candidateIds: [...draft.peopleIds],
    });
    if (!result.ok) {
      setSuggesting({ kind: 'failed', reason: result.reason });
      return;
    }
    setSuggesting({ kind: 'idle' });
    // The coordinator's draft is saved as a draft objective (existing behaviour).
    // An earlier saved draft of this workflow is replaced, not left behind.
    const previous = planIdRef.current;
    if (previous && previous !== result.plan.id) {
      commands.cancelPlan(USER_ACTOR, { planId: previous });
    }
    change({
      rows: rowsOfPlan(result.plan),
      planId: result.plan.id,
      rationale: result.rationale,
      draftedBy:
        result.plan.author.kind === 'coordinator'
          ? { employeeId: result.plan.author.employeeId, model: result.plan.author.model }
          : null,
    });
  };

  /* ── Leaving safely ── */
  const leaving = useRef(false);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      !leaving.current &&
      (hasContent(draft) || draft.planId !== null) &&
      nextLocation.pathname !== currentLocation.pathname,
  );
  const [leaveError, setLeaveError] = useState<string | null>(null);
  const keepAsDraft = () => {
    const input = draftInput(draft);
    const result = draft.planId
      ? commands.updatePlan(USER_ACTOR, { planId: draft.planId, patch: input })
      : commands.createPlan(USER_ACTOR, input);
    if (!result.ok) {
      setLeaveError(result.error.message);
      return;
    }
    leaving.current = true;
    blocker.proceed?.();
  };
  const discard = () => {
    // A draft objective saved by this workflow (a suggestion) is discarded with it.
    if (draft.planId) commands.cancelPlan(USER_ACTOR, { planId: draft.planId });
    leaving.current = true;
    blocker.proceed?.();
  };

  /* ── Launch (the only place anything is created) ── */
  const [failure, setFailure] = useState<{
    message: string;
    projectCreated: string | null;
    planSaved: boolean;
  } | null>(null);
  const launching = useRef(false);
  const launch = () => {
    // One launch at a time; the domain also refuses to launch a plan twice.
    if (launching.current || check.problems.length > 0) return;
    launching.current = true;
    const outcome = launchDraft(draft, LAUNCH_COMMANDS);
    setDraft(outcome.draft);
    if (!outcome.ok) {
      launching.current = false;
      const created = outcome.draft.createdProjectId;
      setFailure({
        message: outcome.message,
        projectCreated:
          created && !draft.createdProjectId && draft.project.mode === 'new'
            ? draft.project.name.trim()
            : null,
        planSaved: outcome.draft.planId !== null,
      });
      return;
    }
    leaving.current = true;
    void navigate(ROUTES.office, { state: { launchedPlanId: outcome.plan.id } });
  };

  const next = () => {
    const blocked = check.problems.some((problem) => problem.step === step);
    if (blocked) {
      setAttempted((current) => new Set(current).add(step));
      requestAnimationFrame(() => {
        document
          .querySelector<HTMLElement>(
            '[data-new-work] [aria-invalid="true"], [data-new-work] [role=alert]',
          )
          ?.focus();
      });
      return;
    }
    const following = STEPS[index + 1];
    if (following) go(following);
  };

  const stepProps: StepProps = {
    draft,
    onChange: change,
    check,
    showProblems: attempted.has(step),
    workspace,
    team,
  };
  const suggestion: Suggestion = {
    coordinators,
    coordinatorId: coordinator?.id ?? '',
    onCoordinator: setCoordinatorId,
    state: suggesting,
    onSuggest: () => void suggest(),
  };

  return (
    <div data-new-work={step} className="flex min-h-full flex-col">
      <div className="flex-1 px-5 pt-5 pb-6 sm:px-6">
        <h1 className="text-xl font-semibold tracking-[-0.012em]">New work</h1>
        <nav aria-label="Steps" className="mt-3">
          <ol className="flex items-center gap-1.5">
            {STEPS.map((item, at) => {
              const reachable = canEnter(item, check);
              const current = item === step;
              return (
                <li key={item} className="flex min-w-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!reachable}
                    aria-current={current ? 'step' : undefined}
                    aria-label={`Step ${String(at + 1)} of ${String(STEPS.length)}: ${STEP_LABEL[item]}`}
                    onClick={() => {
                      go(item);
                    }}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 rounded-full px-2 text-xs font-medium transition-colors pointer-coarse:h-11 pointer-coarse:min-w-11 pointer-coarse:justify-center',
                      current
                        ? 'bg-accent-soft text-content'
                        : 'text-muted enabled:hover:text-content disabled:opacity-50',
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] tabular-nums',
                        current ? 'bg-accent text-accent-contrast' : 'bg-surface-raised',
                      )}
                    >
                      {at + 1}
                    </span>
                    <span className={cn(current ? 'inline' : 'hidden sm:inline')}>
                      {STEP_LABEL[item]}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        <h2
          ref={heading}
          tabIndex={-1}
          className="mt-6 mb-4 text-base font-semibold outline-none"
          data-step-heading=""
        >
          {QUESTION[step]}
        </h2>
        {step === 'describe' ? (
          <DescribeStep {...stepProps} />
        ) : step === 'context' ? (
          <ContextStep {...stepProps} />
        ) : step === 'plan' ? (
          <PlanStep {...stepProps} suggestion={suggestion} focusRowId={focusRowId} />
        ) : step === 'review' ? (
          <ReviewStep
            {...stepProps}
            readiness={readiness}
            onEdit={(rowId) => {
              setFocusRowId(rowId);
              go('plan');
            }}
          />
        ) : (
          <LaunchStep {...stepProps} readiness={readiness} failure={failure} />
        )}
      </div>

      {/* Always in reach: back, and the one way forward. */}
      <div className="sticky bottom-0 flex items-center gap-2 border-t border-line bg-surface/95 px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur sm:px-6">
        {index > 0 ? (
          <Button
            icon={ArrowLeft}
            className="pointer-coarse:min-h-11"
            onClick={() => {
              const previous = STEPS[index - 1];
              if (previous) go(previous);
            }}
          >
            Back
          </Button>
        ) : null}
        <span className="ml-auto text-xs text-muted" aria-hidden="true">
          {index + 1} of {STEPS.length}
        </span>
        {step === 'launch' ? (
          <Button
            variant="primary"
            icon={Rocket}
            className="pointer-coarse:min-h-11"
            disabled={check.problems.length > 0}
            onClick={launch}
          >
            Launch {draft.rows.length} assignment{draft.rows.length === 1 ? '' : 's'}
          </Button>
        ) : (
          <Button variant="primary" className="pointer-coarse:min-h-11" onClick={next}>
            Next: {STEP_LABEL[STEPS[index + 1] ?? 'launch'].toLowerCase()}
            <ArrowRight aria-hidden="true" />
          </Button>
        )}
      </div>

      <Dialog
        open={blocker.state === 'blocked'}
        onClose={() => {
          setLeaveError(null);
          blocker.reset?.();
        }}
        title="Leave New work?"
        description={
          draft.planId
            ? 'Nothing has been launched. The plan is saved as a draft objective: keep it to continue later from Workforce, or discard it.'
            : 'Nothing has been created or launched. You can keep this as a draft objective to continue later from Workforce, or discard it.'
        }
        footer={
          <>
            <Button
              data-autofocus
              onClick={() => {
                setLeaveError(null);
                blocker.reset?.();
              }}
            >
              Keep editing
            </Button>
            <Button onClick={discard}>Discard</Button>
            <Button variant="primary" onClick={keepAsDraft}>
              Save as draft
            </Button>
          </>
        }
      >
        {leaveError ? (
          <p role="alert" className="text-sm text-danger">
            Not saved: {leaveError} You can keep editing or discard.
          </p>
        ) : null}
      </Dialog>
    </div>
  );
}
