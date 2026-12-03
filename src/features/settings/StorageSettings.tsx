import { Download, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { workspaceLifecycle } from '@/commands';
import { Button } from '@/components/Button';
import { Card, CardHeader } from '@/components/Card';
import { StatusIndicator } from '@/components/StatusIndicator';
import { RelativeTime } from '@/components/time';
import { downloadTextFile } from '@/services/download';
import { useAppStatus, type AppState } from '@/stores/appStatus';

export function StorageSettings() {
  const phase = useAppStatus((state) => state.phase);
  const save = useAppStatus((state) => state.save);
  const runSave = useAppStatus((state) => state.runSave);
  const runStore = useAppStatus((state) => state.runStore);
  const [retrying, setRetrying] = useState(false);
  const temporary = phase.status === 'ready' && phase.storage === 'memory';

  const retry = async () => {
    setRetrying(true);
    await workspaceLifecycle.retrySave();
    setRetrying(false);
  };

  return (
    <Card aria-labelledby="settings-storage">
      <CardHeader
        id="settings-storage"
        title="Storage"
        description="Your workspace is kept in this browser, on this device. Clearing this site's data deletes it, so export a copy now and then."
      />
      <dl className="divide-y divide-line border-t border-line text-sm">
        <Row label="Workspace">
          {temporary ? (
            <StatusIndicator tone="warning" label="Temporary — not saved in this browser" />
          ) : (
            <StatusIndicator tone="success" label="Ready" />
          )}
        </Row>
        <Row label="Saving">
          {temporary ? (
            <span className="text-sm text-muted">
              Browser storage could not be opened, so changes are lost when the page closes. Reload
              the page to try again.
            </span>
          ) : save.state === 'error' ? (
            <div className="flex flex-col items-start gap-2 sm:items-end">
              <span role="alert" className="text-sm text-danger sm:text-right">
                Your latest changes have not been saved. {save.message}
              </span>
              <Button
                size="sm"
                icon={RotateCcw}
                loading={retrying}
                onClick={() => {
                  void retry();
                }}
              >
                Retry saving
              </Button>
            </div>
          ) : save.state === 'saving' ? (
            <StatusIndicator tone="secondary" label="Saving…" pulse />
          ) : save.state === 'saved' ? (
            <span className="text-sm text-muted">
              All changes saved automatically · last saved <RelativeTime iso={save.at} />
            </span>
          ) : (
            <span className="text-sm text-muted">Changes are saved automatically.</span>
          )}
        </Row>
        {temporary ? null : (
          <>
            <Row label="Run history">
              <RunHistory status={runStore} refreshKey={`${save.state}:${runSave.state}`} />
            </Row>
            <Row label="Run saving">
              {runSave.state === 'error' ? (
                <span role="alert" className="text-sm text-danger sm:text-right">
                  {runSave.message}
                </span>
              ) : runSave.state === 'saving' ? (
                <StatusIndicator tone="secondary" label="Saving…" pulse />
              ) : (
                <span className="text-sm text-muted">
                  Saved separately from the workspace, run by run.
                </span>
              )}
            </Row>
          </>
        )}
        <Row label="Backups">
          <Backups refreshKey={save.state} />
        </Row>
      </dl>
    </Card>
  );
}

/**
 * Phase 2.3: agent runs live in their own store. What is on disk (counted there,
 * not in this tab's memory), and any stored run that could not be read.
 */
function RunHistory({ status, refreshKey }: { status: AppState['runStore']; refreshKey: string }) {
  const [stats, setStats] = useState<{ total: number; active: number } | null>(null);
  useEffect(() => {
    let live = true;
    void workspaceLifecycle.runStats().then((result) => {
      if (live) setStats(result.ok ? result.value : null);
    });
    return () => {
      live = false;
    };
  }, [refreshKey]);

  if (status.state === 'unavailable') {
    return (
      <span role="alert" className="text-sm text-danger sm:text-right">
        {status.message}
      </span>
    );
  }
  if (status.state === 'loading' || stats === null) {
    return <span className="text-sm text-muted">Checking…</span>;
  }
  return (
    <div className="flex flex-col gap-1 sm:items-end">
      <span className="text-sm text-muted">
        {String(stats.total)} run{stats.total === 1 ? '' : 's'} stored
        {stats.active > 0 ? ` · ${String(stats.active)} in progress` : ''} · included in every
        export and backup
      </span>
      {status.unreadable.length > 0 ? (
        <>
          <span role="alert" className="text-sm text-danger sm:text-right">
            {String(status.unreadable.length)} stored run record
            {status.unreadable.length === 1 ? '' : 's'} could not be read. They are kept untouched
            and left out of exports; the recovery data has them exactly as stored.
          </span>
          <Button
            size="sm"
            icon={Download}
            onClick={() => {
              void workspaceLifecycle.exportRecoveryData().then((result) => {
                if (result.ok) downloadTextFile(result.value.filename, result.value.contents);
              });
            }}
          >
            Download recovery data
          </Button>
        </>
      ) : null}
    </div>
  );
}

const REASONS: Readonly<Record<string, string>> = {
  'pre-migration': 'Before an upgrade',
  'pre-repair': 'Before a repair',
  'pre-overwrite': 'Replaced by another tab’s choice',
};

/**
 * Safety copies kept in this browser before an upgrade, a repair, or keeping one
 * tab's version over another's. Download one and import it from "Workspace data"
 * to go back to it.
 */
function Backups({ refreshKey }: { refreshKey: string }) {
  const [backups, setBackups] = useState<
    | readonly {
        createdAt: string;
        reason: string;
        download: { filename: string; contents: string };
      }[]
    | null
  >(null);
  useEffect(() => {
    let live = true;
    void workspaceLifecycle.listBackups().then((result) => {
      if (live) setBackups(result.ok ? result.value : []);
    });
    return () => {
      live = false;
    };
  }, [refreshKey]);

  if (backups === null) return <span className="text-sm text-muted">Checking…</span>;
  if (backups.length === 0) {
    return <span className="text-sm text-muted">None. Backups are made before risky changes.</span>;
  }
  return (
    <ul className="flex flex-col gap-2 sm:items-end">
      {backups.map((backup) => (
        <li key={backup.download.filename} className="flex items-center gap-3">
          <span className="text-sm">
            {REASONS[backup.reason] ?? backup.reason} ·{' '}
            <RelativeTime iso={backup.createdAt} className="text-muted" />
          </span>
          <Button
            size="sm"
            icon={Download}
            onClick={() => {
              downloadTextFile(backup.download.filename, backup.download.contents);
            }}
          >
            Download
          </Button>
        </li>
      ))}
    </ul>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <dt className="text-sm font-medium text-muted">{label}</dt>
      <dd className="sm:text-right">{children}</dd>
    </div>
  );
}
