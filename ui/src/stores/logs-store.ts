import { create } from 'zustand';
import { parseLogLine, type ParsedLogLine } from '@/utils/log-parse';

/**
 * Retained lines, newest kept, oldest evicted. Streaming is a firehose — the
 * device can emit far faster than anyone reads — so this is a window on the
 * recent past rather than a record.
 */
export const MAX_LINES = 999;

type LogsState = {
  lines: ParsedLogLine[];
  /** Lines received since the feed was last opened. Drives the rail badge. */
  unread: number;
  /** Device whose stream is running, or null. The rail entry exists iff set. */
  streamingDeviceId: string | null;
  /** True once anything has been evicted, so the panel can say so. */
  capped: boolean;
  append: (raw: string[]) => void;
  markRead: () => void;
  clear: () => void;
  setStreaming: (deviceId: string | null) => void;
};

/**
 * The received-log window.
 *
 * DELIBERATELY NOT PERSISTED, unlike `notifications-store`. Two reasons: logs
 * are a live debugging aid rather than a record worth carrying across launches,
 * and `persist` writes the whole serialised blob on every mutation — during an
 * active stream that is a ~200 KB MMKV write every flush window.
 *
 * It is a STORE rather than hook state because `SettingsScreen` unmounts the
 * logs section on navigation, which used to take the collected lines with it.
 * The rail feed has to outlive the screen that turned streaming on.
 *
 * `use-log-streaming` keeps its own batching in front of this (a 50 ms flush
 * plus a backpressure drop): appending per notification would re-render the
 * subscriber list far faster than anything can paint.
 */
export const useLogsStore = create<LogsState>()((set) => ({
  lines: [],
  unread: 0,
  streamingDeviceId: null,
  capped: false,

  append: (raw) =>
    set((state) => {
      if (raw.length === 0) {
        return state;
      }
      const next = state.lines.concat(raw.map(parseLogLine));
      const overflow = next.length - MAX_LINES;
      return {
        lines: overflow > 0 ? next.slice(overflow) : next,
        // Counts everything RECEIVED, not everything retained: a burst that
        // overflows the window still happened, and reporting only what survived
        // would under-report exactly when there is most to look at.
        unread: state.unread + raw.length,
        capped: state.capped || overflow > 0,
      };
    }),

  markRead: () => set({ unread: 0 }),

  clear: () => set({ lines: [], unread: 0, capped: false }),

  setStreaming: (deviceId) => set({ streamingDeviceId: deviceId }),
}));
