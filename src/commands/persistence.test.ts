import { describe, expect, it } from 'vitest';
import { createCommands } from '@/commands/createCommands';
import { createSequentialIdGenerator } from '@/domain/ids';
import { claimOrganization } from '@/domain/rules/organization';
import { applyChangeSet, isEmptyChangeSet } from '@/domain/rules/tenancy';
import { createSeedWorkspace, OFFICE_LAYOUT } from '@/domain/seed';
import { createSnapshot, toRecords } from '@/domain/snapshot/format';
import { restoreWorkspace } from '@/domain/snapshot/restore';
import { USER_ACTOR, type WorkspaceState } from '@/domain/types';
import { DEPT, EMP } from '@/test/factories';
import { createTestClock, unwrap } from '@/test/harness';
import { createControlledStorage } from '@/test/storage';
import { createAutosaver } from '@/services/storage/autosave';

/*
 * Phase 2.8, persistence decoupling proof. The business logic (commands) never
 * talks to storage; the autosaver hands storage both the full snapshot (what
 * IndexedDB writes) and the row-level change set (what a row-store backend
 * would write). This test proves the second is sufficient: replaying ONLY the
 * change sets over the first saved state reproduces every later snapshot
 * exactly, through the real command layer and the real autosaver.
 */

function setup() {
  let state: WorkspaceState = claimOrganization(
    createSeedWorkspace(),
    () => 'org_proof',
    '2026-12-04T00:00:00.000Z',
  );
  const listeners = new Set<() => void>();
  const store = {
    getState: () => state,
    setState: (next: WorkspaceState) => {
      state = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  const clock = createTestClock();
  const { commands } = createCommands({ store, clock, ids: createSequentialIdGenerator() });
  const controlled = createControlledStorage();
  const { storage } = controlled;
  const autosaver = createAutosaver({
    storage,
    clock,
    getState: store.getState,
    subscribe: store.subscribe,
    onStatus: () => undefined,
  });
  return { commands, controlled, autosaver, baseline: state, current: () => state };
}

const restored = (snapshot: unknown): WorkspaceState =>
  unwrap(restoreWorkspace(snapshot, OFFICE_LAYOUT)).state;

describe('row-level change sets from the autosaver (Phase 2.8)', () => {
  it('replaying only the change sets reproduces every saved snapshot', async () => {
    const { commands, controlled, autosaver, baseline, current } = setup();
    const revision = await controlled.storage.save(
      createSnapshot(baseline, '2026-12-04T00:00:00.000Z'),
      {
        expectedRevision: null,
      },
    );
    autosaver.start(baseline, revision);
    const written = controlled.saves.length;

    const project = unwrap(commands.createProject(USER_ACTOR, { name: 'Launch' }));
    await autosaver.flush();
    const task = unwrap(
      commands.createTask(USER_ACTOR, {
        projectId: project.id,
        departmentId: DEPT.design,
        title: 'Landing page',
        assigneeId: EMP.sarah,
      }),
    );
    await autosaver.flush();
    unwrap(
      commands.updateTask(USER_ACTOR, { taskId: task.id, patch: { title: 'Landing page v2' } }),
    );
    await autosaver.flush();
    unwrap(commands.deleteTask(USER_ACTOR, { taskId: task.id }));
    await autosaver.flush();

    const saves = controlled.saves.slice(written);
    expect(saves.length).toBeGreaterThanOrEqual(4);
    let replica = baseline;
    for (const { snapshot, options } of saves) {
      const { changes } = options;
      if (!changes) throw new Error('A save without a change set.');
      expect(isEmptyChangeSet(changes)).toBe(false);
      replica = applyChangeSet(replica, changes);
      // The replica built from rows alone equals what the snapshot store wrote,
      // and what a restore of that snapshot gives back.
      expect(toRecords(replica)).toEqual(snapshot.workspace);
      expect(restored(snapshot)).toEqual(replica);
    }
    expect(replica).toEqual(current());
  });
});
