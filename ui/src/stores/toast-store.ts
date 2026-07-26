import { create } from 'zustand';

/**
 * Transient in-app toast (Objection 1 resolution — feature.md §2 / ui_spec §4).
 *
 * The existing `NotificationCenter` is a persistent, MMKV-persisted history
 * panel that never auto-dismisses — it cannot host the "brief toast" the
 * contract calls for (`GOING_TO_SLEEP` → "ESP32 entering Deep Sleep mode"). This
 * store is the purely-transient counterpart: a single Snackbar shown by
 * `<ToastHost>` at the app root, dismissed by Paper's `DURATION_SHORT` or by
 * `dismiss()`. It is **non-persisted** (zustand only — no MMKV middleware) so
 * toasts never survive a relaunch.
 *
 * The `'sleeping'` event is *additionally* pushed into the persistent
 * `NotificationCenter` for the audit trail; this store is only the brief
 * surface, not the history.
 */
type ToastIcon = string;

type ToastState = {
  visible: boolean;
  message: string;
  icon: ToastIcon;
  show: (t: { message: string; icon: ToastIcon }) => void;
  dismiss: () => void;
};

export const useToastStore = create<ToastState>((set) => ({
  visible: false,
  message: '',
  icon: '',
  show: ({ message, icon }) => set({ visible: true, message, icon }),
  dismiss: () => set({ visible: false }),
}));
