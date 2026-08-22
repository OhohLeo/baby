import { MAX_LINES, useLogsStore } from '@/stores/logs-store';

const line = (n: number) => `{"level":30,"tag":"SYS","msg":"line ${n}","time":${n}}`;
const lines = (count: number, from = 0) => Array.from({ length: count }, (_, i) => line(from + i));

beforeEach(() => {
  useLogsStore.getState().clear();
  useLogsStore.getState().setStreaming(null);
});

describe('logs-store — retention window', () => {
  it('keeps the newest lines and evicts the oldest past the cap', () => {
    useLogsStore.getState().append(lines(MAX_LINES + 10));

    const { lines: kept, capped } = useLogsStore.getState();
    expect(kept).toHaveLength(MAX_LINES);
    // Streaming is a firehose: this is a window on the recent past, so it is
    // the OLDEST that goes.
    expect(kept[0].msg).toBe('line 10');
    expect(kept[kept.length - 1].msg).toBe(`line ${MAX_LINES + 9}`);
    expect(capped).toBe(true);
  });

  it('does not claim eviction before anything has been evicted', () => {
    useLogsStore.getState().append(lines(5));
    expect(useLogsStore.getState().capped).toBe(false);
  });

  it('latches capped once set, so a later quiet burst does not hide it', () => {
    useLogsStore.getState().append(lines(MAX_LINES + 1));
    useLogsStore.getState().append(lines(1, 9000));
    expect(useLogsStore.getState().capped).toBe(true);
  });

  it('ignores an empty flush without touching state', () => {
    // The hook flushes on an interval whether or not anything arrived.
    useLogsStore.getState().append(lines(3));
    const before = useLogsStore.getState();
    useLogsStore.getState().append([]);
    expect(useLogsStore.getState()).toBe(before);
  });
});

describe('logs-store — unread counter', () => {
  it('counts what was RECEIVED, not what survived the window', () => {
    // A burst that overflows still happened. Counting only survivors would
    // under-report at exactly the moment there is most to look at.
    useLogsStore.getState().append(lines(MAX_LINES + 50));
    expect(useLogsStore.getState().unread).toBe(MAX_LINES + 50);
  });

  it('accumulates across flushes and clears on open', () => {
    useLogsStore.getState().append(lines(3));
    useLogsStore.getState().append(lines(4, 100));
    expect(useLogsStore.getState().unread).toBe(7);

    useLogsStore.getState().markRead();
    expect(useLogsStore.getState().unread).toBe(0);

    // Reading does not empty the window — the lines are still there to export.
    expect(useLogsStore.getState().lines).toHaveLength(7);
  });

  it('clear() resets the window, the counter and the eviction latch together', () => {
    useLogsStore.getState().append(lines(MAX_LINES + 1));
    useLogsStore.getState().clear();

    expect(useLogsStore.getState()).toMatchObject({ lines: [], unread: 0, capped: false });
  });
});

describe('logs-store — streaming device', () => {
  it('is what makes the rail entry exist', () => {
    expect(useLogsStore.getState().streamingDeviceId).toBeNull();

    useLogsStore.getState().setStreaming('device-1');
    expect(useLogsStore.getState().streamingDeviceId).toBe('device-1');

    useLogsStore.getState().setStreaming(null);
    expect(useLogsStore.getState().streamingDeviceId).toBeNull();
  });

  it('stopping the stream keeps what was collected', () => {
    // Stop only halts new data — what was captured stays readable and
    // exportable, which is usually the reason streaming was on at all.
    useLogsStore.getState().setStreaming('device-1');
    useLogsStore.getState().append(lines(3));
    useLogsStore.getState().setStreaming(null);

    expect(useLogsStore.getState().lines).toHaveLength(3);
  });
});
