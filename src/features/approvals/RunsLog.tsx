import { Bot } from 'lucide-react';
import { useState } from 'react';
import { EmptyState } from '@/components/EmptyState';
import { Select } from '@/components/Field';
import type { EmployeeId } from '@/domain/ids';
import type { WorkspaceState } from '@/domain/types';
import { RunCard } from '@/features/agents/RunCard';
import { useRuns } from '@/stores/runs';

const PAGE = 20;

/** Every AI employee run, newest first, as recorded (Phase 2.1). */
export function RunsLog({ workspace }: { workspace: WorkspaceState }) {
  const [employee, setEmployee] = useState<EmployeeId | 'all'>('all');
  const [shown, setShown] = useState(PAGE);
  const all = useRuns((list) => list);
  const runs = [...all]
    .reverse()
    .filter((run) => employee === 'all' || run.employeeId === employee);
  if (all.length === 0) {
    return (
      <EmptyState
        compact
        icon={Bot}
        title="No runs yet"
        description="When you give an AI employee an instruction or a message, its run is recorded here: every tool it used, what it proposed, and what was confirmed."
      />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="max-w-xs">
        <Select
          label="Employee"
          value={employee}
          onChange={(event) => {
            setEmployee(event.target.value as EmployeeId | 'all');
            setShown(PAGE);
          }}
          options={[
            { value: 'all', label: 'Everyone' },
            ...Object.values(workspace.employees).map((item) => ({
              value: item.id,
              label: item.name,
            })),
          ]}
        />
      </div>
      <ul className="flex flex-col gap-3">
        {runs.slice(0, shown).map((run) => (
          <li key={run.id}>
            <RunCard run={run} compact employeeName={workspace.employees[run.employeeId]?.name} />
          </li>
        ))}
      </ul>
      {runs.length > shown ? (
        <button
          type="button"
          className="self-start rounded-sm text-sm font-medium text-accent-strong hover:underline"
          onClick={() => {
            setShown((value) => value + PAGE);
          }}
        >
          Show more
        </button>
      ) : null}
    </div>
  );
}
