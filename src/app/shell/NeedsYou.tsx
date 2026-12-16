import {
  BellRing,
  CheckCheck,
  CircleAlert,
  Eye,
  Inbox,
  OctagonX,
  ShieldAlert,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { commands } from '@/commands';
import { cn } from '@/components/cn';
import { RelativeTime } from '@/components/time';
import { toast } from '@/components/toast/toastStore';
import { USER_ACTOR, type Notification } from '@/domain/types';
import { NOTIFICATION_ICONS } from '@/features/common/presentation';
import { useTaskLink } from '@/features/tasks/taskLink';
import { usePreferences } from '@/stores/preferencesStore';
import { selectUnreadNotificationCount } from '@/stores/selectors';
import { useWorkspace } from '@/stores/workspace';
import { type Attention, type AttentionItem } from '../attention';
import { useAttention } from '../useAttention';
import { ROUTES } from '../navigation';
import { desktopAlertsEnabled, disableDesktopAlerts, enableDesktopAlerts } from '../workforce';
import { HudPanel } from './HudPanel';
import { targetOf } from './notificationTarget';

const RECENT_UPDATES = 8;

/**
 * "Needs you" (R4): the badge counts only items that need the founder (pending
 * requests, failed work, blocked work), all derived from records. Notifications
 * are listed below them as updates: reading or dismissing one never changes or
 * hides the request, run or task it is about.
 */
export function NeedsYouControl({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const attention = useAttention();
  const unread = useWorkspace(selectUnreadNotificationCount);
  const parts = [
    attention.total > 0
      ? `${String(attention.total)} ${attention.total === 1 ? 'item needs' : 'items need'} you`
      : 'nothing needs you',
    unread > 0 ? `${String(unread)} unread ${unread === 1 ? 'update' : 'updates'}` : null,
  ].filter(Boolean);

  return (
    <HudPanel
      label={`Needs you: ${parts.join(', ')}`}
      panelLabel="Needs you"
      open={open}
      onOpenChange={onOpenChange}
      trigger={
        <>
          <Inbox className="size-4 shrink-0" aria-hidden="true" />
          <span className="hidden @[21rem]/hud:inline">Needs you</span>
          {attention.total > 0 ? (
            <span
              aria-hidden="true"
              data-attention-count={attention.total}
              className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-warning/15 px-1.5 text-xs font-semibold text-warning tabular-nums ring-1 ring-warning/40"
            >
              {attention.total}
            </span>
          ) : unread > 0 ? (
            <span
              aria-hidden="true"
              className="absolute top-1.5 right-1.5 size-2 rounded-full bg-accent ring-2 ring-canvas"
            />
          ) : null}
        </>
      }
    >
      {(close) => <NeedsYouPanel attention={attention} close={close} />}
    </HudPanel>
  );
}

const SECTIONS: readonly {
  kind: AttentionItem['kind'];
  title: string;
  icon: LucideIcon;
  tone: string;
}[] = [
  { kind: 'approval', title: 'Waiting for your decision', icon: ShieldAlert, tone: 'text-warning' },
  { kind: 'failed', title: 'Failed work', icon: OctagonX, tone: 'text-danger' },
  { kind: 'blocked', title: 'Blocked work', icon: CircleAlert, tone: 'text-danger' },
];

function NeedsYouPanel({
  attention,
  close,
}: {
  attention: Attention;
  close: (returnFocus?: boolean) => void;
}) {
  const navigate = useNavigate();
  const { open: openTask } = useTaskLink();
  const markSeen = usePreferences((state) => state.markFailedRunSeen);

  const go = (item: AttentionItem) => {
    close(false);
    if (item.kind === 'approval') void navigate(`${ROUTES.approvals}?request=${item.id}`);
    else if (item.kind === 'failed') void navigate(`${ROUTES.runs}/${item.id}`);
    else openTask(item.id);
  };

  return (
    <>
      <div className="flex items-baseline justify-between gap-3 border-b border-line px-4 py-3">
        <h2 className="text-sm font-semibold">Needs you</h2>
        <p className="text-xs text-subtle">
          {attention.total === 0
            ? 'Nothing waiting'
            : `${String(attention.total)} ${attention.total === 1 ? 'item' : 'items'}`}
        </p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {attention.total === 0 ? (
          <p className="px-4 py-4 text-sm text-muted">
            Nothing needs you right now. Requests from your AI employees, failed runs and blocked
            tasks appear here as soon as they happen.
          </p>
        ) : (
          SECTIONS.map(({ kind, title, icon: Icon, tone }) => {
            const items = attention.items.filter((item) => item.kind === kind);
            if (items.length === 0) return null;
            return (
              <section key={kind} aria-label={title} className="border-b border-line">
                <h3 className="flex items-center gap-2 px-4 pt-3 pb-1 text-xs font-medium text-muted">
                  <Icon className={cn('size-3.5', tone)} aria-hidden="true" />
                  {title} · {items.length}
                </h3>
                <ul>
                  {items.map((item) => (
                    <li key={item.id} className="flex items-start">
                      <button
                        type="button"
                        onClick={() => {
                          go(item);
                        }}
                        className="flex min-h-12 min-w-0 flex-1 flex-col py-2 pr-2 pl-4 text-left transition-colors hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none"
                      >
                        <span className="text-sm font-medium">{item.title}</span>
                        <span className="mt-0.5 line-clamp-2 text-xs text-muted">
                          {item.detail}
                        </span>
                        <span className="mt-0.5 text-xs text-subtle">
                          {item.kind === 'approval' ? (
                            <>
                              Expires <RelativeTime iso={item.expiresAt} />
                            </>
                          ) : (
                            <RelativeTime iso={item.at} />
                          )}
                          {' · '}
                          <span className="font-medium text-muted">
                            {item.kind === 'approval'
                              ? 'Review request'
                              : item.kind === 'failed'
                                ? 'Open run'
                                : 'Open task'}
                          </span>
                        </span>
                      </button>
                      {item.kind === 'failed' ? (
                        <button
                          type="button"
                          aria-label={`Mark as seen: ${item.title}`}
                          title="Mark as seen (the run is not changed)"
                          onClick={() => {
                            markSeen(item.id);
                          }}
                          className="m-1.5 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-subtle transition-colors hover:bg-surface-hover hover:text-content pointer-coarse:size-11"
                        >
                          <Eye className="size-4" aria-hidden="true" />
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>
            );
          })
        )}
        <Updates close={close} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-line px-4 py-2">
        <Link
          to={ROUTES.approvals}
          onClick={() => {
            close(false);
          }}
          className="inline-flex min-h-8 items-center text-xs font-medium text-accent-strong hover:underline pointer-coarse:min-h-11"
        >
          All approvals
        </Link>
        <Link
          to={ROUTES.activity}
          onClick={() => {
            close(false);
          }}
          className="inline-flex min-h-8 items-center text-xs font-medium text-accent-strong hover:underline pointer-coarse:min-h-11"
        >
          View all activity
        </Link>
        <DesktopAlertsToggle />
      </div>
    </>
  );
}

/** Notifications (informational): open, mark read, dismiss. Never decides anything. */
function Updates({ close }: { close: (returnFocus?: boolean) => void }) {
  const notifications = useWorkspace((state) => state.notifications);
  const unread = useWorkspace(selectUnreadNotificationCount);
  // Phase 2.7: dismissed notifications stay recorded (so they are not raised again) but are hidden.
  const recent = notifications
    .filter((item) => !item.dismissed)
    .slice(-RECENT_UPDATES)
    .reverse();
  const navigate = useNavigate();
  const { open: openTask } = useTaskLink();

  const open = (notification: Notification) => {
    if (!notification.isRead) {
      const result = commands.markNotificationRead(USER_ACTOR, { notificationId: notification.id });
      if (!result.ok) toast.error('Could not mark the notification as read', result.error.message);
    }
    const target = targetOf(notification.relatedEntityId);
    if (!target) return;
    close(false);
    if (target.taskId) openTask(target.taskId);
    else void navigate(target.path);
  };
  const dismiss = (id: Notification['id']) => {
    const result = commands.dismissNotification(USER_ACTOR, { notificationId: id });
    if (!result.ok) toast.error('Could not dismiss the notification', result.error.message);
  };
  const markAllRead = () => {
    const result = commands.markAllNotificationsRead(USER_ACTOR);
    if (!result.ok) toast.error('Could not mark notifications as read', result.error.message);
  };

  return (
    <section aria-label="Updates">
      <div className="flex items-center justify-between gap-3 px-4 pt-3 pb-1">
        <h3 className="text-xs font-medium text-muted">
          Updates{unread > 0 ? ` · ${String(unread)} unread` : ''}
        </h3>
        <button
          type="button"
          disabled={unread === 0}
          onClick={markAllRead}
          className="inline-flex min-h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-accent-strong transition-colors hover:bg-accent-soft disabled:pointer-events-none disabled:text-subtle pointer-coarse:min-h-11"
        >
          <CheckCheck className="size-3.5" aria-hidden="true" />
          Mark all read
        </button>
      </div>
      {recent.length === 0 ? (
        <p className="px-4 pt-1 pb-4 text-sm text-muted">
          No updates yet. Assignments, completed work and other news show up here.
        </p>
      ) : (
        <ul className="pb-1">
          {recent.map((notification) => {
            const { icon: Icon, className } = NOTIFICATION_ICONS[notification.type];
            const target = targetOf(notification.relatedEntityId);
            return (
              <li key={notification.id} className="flex items-start">
                <button
                  type="button"
                  onClick={() => {
                    open(notification);
                  }}
                  className="flex min-w-0 flex-1 gap-3 py-2.5 pl-4 text-left transition-colors hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none"
                >
                  <Icon className={cn('mt-0.5 size-4 shrink-0', className)} aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-sm font-medium">
                      <span className="truncate">{notification.title}</span>
                      {notification.isRead ? null : (
                        <span className="size-1.5 shrink-0 rounded-full bg-accent">
                          <span className="sr-only">Unread</span>
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 line-clamp-2 block text-xs text-muted">
                      {notification.message}
                    </span>
                    <span className="mt-0.5 flex items-center gap-2 text-xs text-subtle">
                      <RelativeTime iso={notification.createdAt} />
                      {target ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-medium text-muted">{target.label}</span>
                        </>
                      ) : null}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`Dismiss: ${notification.title}`}
                  onClick={() => {
                    dismiss(notification.id);
                  }}
                  className="m-1.5 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-subtle transition-colors hover:bg-surface-hover hover:text-content pointer-coarse:size-11"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function DesktopAlertsToggle() {
  const [desktop, setDesktop] = useState(desktopAlertsEnabled());
  const toggle = () => {
    if (desktop) {
      disableDesktopAlerts();
      setDesktop(false);
      return;
    }
    void enableDesktopAlerts().then((enabled) => {
      setDesktop(enabled);
      if (!enabled)
        toast.info(
          'Desktop alerts are off',
          'The browser did not allow notifications. Everything still appears here.',
        );
    });
  };
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={desktop}
      className="inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-content pointer-coarse:min-h-11"
    >
      <BellRing className="size-3.5" aria-hidden="true" />
      Desktop alerts: {desktop ? 'on' : 'off'}
    </button>
  );
}
