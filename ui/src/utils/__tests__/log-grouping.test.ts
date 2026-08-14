import { groupByMinute } from '@/utils/log-grouping';
import { formatDateTime } from '@/utils/datetime';
import type { ParsedLogLine } from '@/utils/log-parse';

/** A line that only needs an id and an arrival time for these tests. */
function line(id: string, receivedAt: number): ParsedLogLine {
  return { id, msg: id, raw: id, receivedAt, parsed: true };
}

// Built from explicit epoch ms so the test does not depend on the machine's
// clock — only on the ORDER and the minute boundaries between the lines.
const T = Date.UTC(2026, 7, 14, 7, 33, 0);
const MINUTE = 60_000;

describe('groupByMinute', () => {
  it('puts the newest line first', () => {
    // A log is read backwards from the incident: on a live stream the line that
    // matters is the last one that arrived, and oldest-first buries it.
    const rows = groupByMinute([line('a', T), line('b', T + 1000), line('c', T + 2000)], 'en');

    expect(rows.map((row) => row.line.id)).toEqual(['c', 'b', 'a']);
  });

  it('stamps only the first line of each minute', () => {
    const rows = groupByMinute(
      [
        line('old', T),
        line('same-minute-1', T + MINUTE),
        line('same-minute-2', T + MINUTE + 5000),
        line('same-minute-3', T + MINUTE + 9000),
      ],
      'en',
    );

    // Newest first, so the run of three shares a minute and only the topmost
    // one carries the stamp; the older minute opens a new group.
    expect(rows.map((row) => row.line.id)).toEqual([
      'same-minute-3',
      'same-minute-2',
      'same-minute-1',
      'old',
    ]);
    expect(rows[0]?.minute).toBe(formatDateTime(T + MINUTE + 9000, 'en'));
    expect(rows[1]?.minute).toBeNull();
    expect(rows[2]?.minute).toBeNull();
    expect(rows[3]?.minute).toBe(formatDateTime(T, 'en'));
  });

  it('re-stamps when a minute repeats after a gap', () => {
    // Same clock minute an hour apart is a different group: the key is the
    // formatted string, which carries the day and the hour too.
    const rows = groupByMinute([line('a', T), line('b', T + 60 * MINUTE)], 'en');

    expect(rows[0]?.minute).not.toBeNull();
    expect(rows[1]?.minute).not.toBeNull();
    expect(rows[0]?.minute).not.toBe(rows[1]?.minute);
  });

  it('does not mutate the store array it is handed', () => {
    // `lines` comes straight out of zustand — reversing it in place would
    // scramble the buffer every render and break the export order.
    const lines = [line('a', T), line('b', T + 1000)];

    groupByMinute(lines, 'en');

    expect(lines.map((entry) => entry.id)).toEqual(['a', 'b']);
  });

  it('handles an empty buffer', () => {
    expect(groupByMinute([], 'en')).toEqual([]);
  });
});
