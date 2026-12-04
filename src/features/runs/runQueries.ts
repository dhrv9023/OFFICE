import type { ProjectId, TaskId } from '@/domain/ids';
import { describeRunActivity, type RunPhase } from '@/domain/rules/runInsight';
import type { Run, WorkspaceState } from '@/domain/types';

/*
 * Run history queries (Phase 2.6). Pure: the page passes the runs and the
 * workspace. A run "involves" a project when its recorded steps or actions name
 * the project or one of its tasks — what it actually read or changed.
 */

// App IDs are UUID-based ("prj_6f1c…-…"), benchmark IDs sequential ("prj_0001").
const PROJECT_ID = /\bprj_[\w-]+/g;
const TASK_ID = /\btask_[\w-]+/g;

export function projectsOfRun(
  run: Run,
  workspace: Pick<WorkspaceState, 'tasks' | 'executions'>,
): ReadonlySet<ProjectId> {
  const text = [
    run.instruction,
    ...run.steps.flatMap((step) => [step.input, step.outcome]),
    ...(run.deliverable?.entityIds ?? []),
  ].join(' ');
  const projects = new Set<ProjectId>((text.match(PROJECT_ID) as ProjectId[] | null) ?? []);
  for (const taskId of (text.match(TASK_ID) ?? []) as TaskId[]) {
    const task = workspace.tasks[taskId];
    if (task) projects.add(task.projectId);
  }
  return projects;
}

export type StatusFilter = 'all' | 'active' | RunPhase;

export interface RunQuery {
  readonly employee: string;
  readonly project: string;
  readonly status: StatusFilter;
  readonly search: string;
  readonly sort: 'newest' | 'oldest';
}

export const DEFAULT_QUERY: RunQuery = {
  employee: 'all',
  project: 'all',
  status: 'all',
  search: '',
  sort: 'newest',
};

export function queryRuns(
  runs: readonly Run[],
  query: RunQuery,
  workspace: Pick<WorkspaceState, 'tasks' | 'executions'>,
): Run[] {
  const needle = query.search.trim().toLowerCase();
  const matched = runs.filter((run) => {
    if (query.employee !== 'all' && run.employeeId !== query.employee) return false;
    if (query.status !== 'all') {
      const activity = describeRunActivity(run);
      if (query.status === 'active' ? !activity.live : activity.phase !== query.status)
        return false;
    }
    if (query.project !== 'all' && !projectsOfRun(run, workspace).has(query.project as ProjectId)) {
      return false;
    }
    if (needle !== '') {
      const haystack = [run.instruction, run.id, run.deliverable?.summary ?? '', run.result]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(needle)) return false;
    }
    return true;
  });
  return matched.sort((a, b) =>
    query.sort === 'newest'
      ? b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id)
      : a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id),
  );
}
