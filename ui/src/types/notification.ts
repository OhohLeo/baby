/**
 * Notification kinds. `'sleeping'` records a `GOING_TO_SLEEP` transition in
 * the persistent NotificationCenter panel (ui_spec §4).
 */
export type NotificationKind =
  'connected' | 'disconnected' | 'connection_failed' | 'sleeping' | 'photo';

export type AppNotification = {
  id: string;
  kind: NotificationKind;
  title: string;
  createdAt: number;
  read: boolean;
};

export type NotifyPayload = {
  kind: NotificationKind;
  message: string;
};
