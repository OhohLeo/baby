import type { ParsedLogLine } from '@/utils/log-parse';
import { formatDateTime } from '@/utils/datetime';

export type LogRowItem = {
  line: ParsedLogLine;
  /** Set only on the first line of a minute — see `groupByMinute`. */
  minute: string | null;
};

/**
 * Newest first, with each minute stamped once.
 *
 * Reversed because a log is read from the incident backwards: the line that
 * matters is the last one that arrived, and on a live stream it would otherwise
 * be 999 rows down. The stamp is attached to the FIRST row of each run of lines
 * sharing a minute, so a busy second does not repeat the same time twenty
 * times — the grouping key IS the formatted string, which is why
 * `formatDateTime` stops at minutes.
 *
 * `slice()` before reversing: `lines` comes straight out of the zustand store,
 * and reversing it in place would scramble the buffer itself (and with it the
 * export order) on every render.
 */
export function groupByMinute(lines: ParsedLogLine[], locale: string): LogRowItem[] {
  const newestFirst = lines.slice().reverse();
  let previous: string | null = null;
  return newestFirst.map((line) => {
    const minute = formatDateTime(line.receivedAt, locale);
    const item: LogRowItem = { line, minute: minute === previous ? null : minute };
    previous = minute;
    return item;
  });
}
