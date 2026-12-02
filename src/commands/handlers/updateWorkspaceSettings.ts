import { conflict } from '@/domain/errors';
import { err, ok } from '@/domain/result';
import { validateSettings } from '@/domain/rules/runs';
import type { WorkspaceSettings } from '@/domain/types';
import { activityEvent, checkActor, commit } from '../support';
import type { CommandHandler } from '../types';

export interface UpdateWorkspaceSettingsInput {
  readonly patch: Partial<WorkspaceSettings>;
}

/**
 * Changes workspace policy (Phase 2.1: how long approvals stay open). Founder
 * only (`settings.manage` can never be granted). Applies to new requests; open
 * ones keep the expiry they were given.
 */
export const updateWorkspaceSettings: CommandHandler<
  UpdateWorkspaceSettingsInput,
  WorkspaceSettings
> = (state, input, context) => {
  const actor = checkActor(state, context);
  if (!actor.ok) return actor;
  const next = validateSettings({ ...state.settings, ...(input.patch as object) });
  if (!next.ok) return next;
  if (next.value.approvalExpiryMinutes === state.settings.approvalExpiryMinutes) {
    return err(conflict('no_change', 'The settings already have these values.'));
  }
  const now = context.clock.now();
  const hours = next.value.approvalExpiryMinutes / 60;
  return ok({
    value: next.value,
    state: commit(
      state,
      { settings: next.value },
      [
        activityEvent(context, now, {
          eventType: 'settings.changed',
          description: `Approval requests now expire after ${hours >= 1 ? `${String(Math.round(hours * 10) / 10)} hours` : `${String(next.value.approvalExpiryMinutes)} minutes`}.`,
        }),
      ],
      [],
    ),
  });
};
