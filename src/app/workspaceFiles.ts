import { workspaceLifecycle } from '@/commands';
import { toast } from '@/components/toast/toastStore';
import { downloadTextFile } from '@/services/download';

/** Exports the workspace and its agent run history as a JSON download and reports the outcome. */
export function exportWorkspaceToFile(): void {
  void workspaceLifecycle.exportWorkspace().then((result) => {
    if (!result.ok) {
      toast.error('Export failed', result.error.message);
      return;
    }
    downloadTextFile(result.value.filename, result.value.contents);
    if (result.value.skippedRuns > 0) {
      toast.error(
        'Exported, without some runs',
        `${String(result.value.skippedRuns)} stored run record(s) could not be read and are not in ${result.value.filename}. Download the recovery data from the Storage settings to keep them.`,
      );
    } else {
      toast.success(
        'Workspace exported',
        `Saved as ${result.value.filename}, with its run history.`,
      );
    }
  });
}
