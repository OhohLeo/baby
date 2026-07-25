import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { AppNotification, NotificationKind } from '@/types/notification';
import { zustandStorage } from '@/utils/mmkv';

const MAX_ITEMS = 50;

type NotificationsState = {
  items: AppNotification[];
  push: (kind: NotificationKind, title: string) => void;
  markAllRead: () => void;
  clear: () => void;
  remove: (id: string) => void;
};

let seq = 0;

function nextId(): string {
  seq += 1;
  return `${Date.now()}-${seq}`;
}

export const useNotificationsStore = create<NotificationsState>()(
  persist(
    (set) => ({
      items: [],
      push: (kind, title) =>
        set((state) => {
          const item: AppNotification = {
            id: nextId(),
            kind,
            title,
            createdAt: Date.now(),
            read: false,
          };
          return { items: [item, ...state.items].slice(0, MAX_ITEMS) };
        }),
      markAllRead: () =>
        set((state) => ({
          items: state.items.map((item) => (item.read ? item : { ...item, read: true })),
        })),
      clear: () => set({ items: [] }),
      remove: (id) =>
        set((state) => ({
          items: state.items.filter((item) => item.id !== id),
        })),
    }),
    {
      name: 'notifications',
      storage: createJSONStorage(() => zustandStorage),
      partialize: (state) => ({ items: state.items }),
    },
  ),
);

/** Unread count derived from the current store snapshot. */
export function selectUnreadCount(items: AppNotification[]): number {
  return items.reduce((count, item) => count + (item.read ? 0 : 1), 0);
}
