import { Bot } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { ROUTES } from '@/app/navigation';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { Input, Select } from '@/components/Field';
import { Page } from '@/components/Page';
import { describeRunActivity } from '@/domain/rules/runInsight';
import { RunCard } from '@/features/agents/RunCard';
import { RUN_PHASE } from '@/features/agents/runPresentation';
import { useRuns } from '@/stores/runs';
import { useWorkspace } from '@/stores/workspace';
import { RunActivity } from './RunActivity';
import { DEFAULT_QUERY, queryRuns, type RunQuery, type StatusFilter } from './runQueries';

const PAGE = 20;

/**
 * The workforce's runs (Phase 2.6): what each AI employee is doing right now,
 * then every run, filterable. Everything shown comes from the run records.
 */
export function RunsPage() {
  const workspace = useWorkspace((state) => state);
  const runs = useRuns((list) => list);
  const [query, setQuery] = useState<RunQuery>(DEFAULT_QUERY);
  const [shown, setShown] = useState(PAGE);
  const active = runs.filter((run) => describeRunActivity(run).live);
  const history = queryRuns(runs, query, workspace);
  const set = (patch: Partial<RunQuery>) => {
    setQuery((current) => ({ ...current, ...patch }));
    setShown(PAGE);
  };

  return (
    <Page
      title="Runs"
      description="What each AI employee is doing now, why any run stopped, and everything they did."
    >
      <div className="flex max-w-4xl flex-col gap-10">
        <section aria-labelledby="active-heading">
          <h2 id="active-heading" className="mb-3 text-base font-semibold">
            Active now <span className="font-normal text-muted">· {active.length}</span>
          </h2>
          {active.length === 0 ? (
            <p className="text-sm text-muted">No AI employee is working on anything right now.</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {active.map((run) => (
                <li key={run.id}>
                  <Card className="p-4">
                    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                      <p className="min-w-0 font-medium break-words">
                        {workspace.employees[run.employeeId]?.name ?? run.employeeId}:{' '}
                        <span className="font-normal">{run.instruction}</span>
                      </p>
                      <Link
                        to={`${ROUTES.runs}/${run.id}`}
                        className="rounded-sm text-sm font-medium text-accent-strong hover:underline"
                      >
                        Open run
                      </Link>
                    </div>
                    <RunActivity run={run} />
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="history-heading">
          <h2 id="history-heading" className="mb-3 text-base font-semibold">
            History <span className="font-normal text-muted">· {history.length}</span>
          </h2>
          {runs.length === 0 ? (
            <EmptyState
              compact
              icon={Bot}
              title="No runs yet"
              description="When you give an AI employee an instruction or a message, its run is recorded here: every tool it used, what it proposed, and what was confirmed."
            />
          ) : (
            <>
              <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <Input
                  label="Search"
                  type="search"
                  placeholder="Instruction, report or run ID"
                  value={query.search}
                  onChange={(event) => {
                    set({ search: event.target.value });
                  }}
                />
                <Select
                  label="Employee"
                  value={query.employee}
                  onChange={(event) => {
                    set({ employee: event.target.value });
                  }}
                  options={[
                    { value: 'all', label: 'Everyone' },
                    ...Object.values(workspace.employees).map((item) => ({
                      value: item.id,
                      label: item.name,
                    })),
                  ]}
                />
                <Select
                  label="Project"
                  value={query.project}
                  onChange={(event) => {
                    set({ project: event.target.value });
                  }}
                  options={[
                    { value: 'all', label: 'Any project' },
                    ...Object.values(workspace.projects).map((item) => ({
                      value: item.id,
                      label: item.name,
                    })),
                  ]}
                />
                <Select
                  label="Status"
                  value={query.status}
                  onChange={(event) => {
                    set({ status: event.target.value as StatusFilter });
                  }}
                  options={[
                    { value: 'all', label: 'Any status' },
                    { value: 'active', label: 'Active' },
                    ...(
                      [
                        'completed',
                        'partially_completed',
                        'failed',
                        'cancelled',
                        'timed_out',
                        'waiting_for_approval',
                      ] as const
                    ).map((phase) => ({ value: phase, label: RUN_PHASE[phase].label })),
                  ]}
                />
                <Select
                  label="Sort"
                  value={query.sort}
                  onChange={(event) => {
                    set({ sort: event.target.value as RunQuery['sort'] });
                  }}
                  options={[
                    { value: 'newest', label: 'Newest first' },
                    { value: 'oldest', label: 'Oldest first' },
                  ]}
                />
              </div>
              {history.length === 0 ? (
                <p className="text-sm text-muted">No runs match these filters.</p>
              ) : (
                <ul className="flex flex-col gap-3">
                  {history.slice(0, shown).map((run) => (
                    <li key={run.id}>
                      <RunCard
                        run={run}
                        compact
                        employeeName={workspace.employees[run.employeeId]?.name}
                      />
                    </li>
                  ))}
                </ul>
              )}
              {history.length > shown ? (
                <button
                  type="button"
                  className="mt-3 rounded-sm text-sm font-medium text-accent-strong hover:underline"
                  onClick={() => {
                    setShown((value) => value + PAGE);
                  }}
                >
                  Show more
                </button>
              ) : null}
            </>
          )}
        </section>
      </div>
    </Page>
  );
}
