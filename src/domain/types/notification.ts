import type { EntityId, NotificationId } from '../ids';

export const NOTIFICATION_TYPES = ['info', 'success', 'warning', 'error'] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export interface Notification {
  readonly id: NotificationId;
  readonly title: string;
  readonly message: string;
  readonly type: NotificationType;
  /** What the notification is about; null when that entity has been deleted or there is none. */
  readonly relatedEntityId: EntityId | null;
  readonly isRead: boolean;
  /**
   * Phase 2.7: what the notification is about, for de-duplication (e.g.
   * "approval:apr_1"). At most one notification per key, across tabs. Null for
   * notifications that need none.
   */
  readonly key: string | null;
  /** Phase 2.7: dismissed by the founder: hidden, but kept so its key is not raised again. */
  readonly dismissed: boolean;
  readonly createdAt: string;
}
