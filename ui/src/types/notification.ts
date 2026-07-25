export type NotificationKind = 'connected' | 'disconnected' | 'connection_failed';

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
