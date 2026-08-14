import { formatUptime, levelName, parseLogLine, toNdjson } from '@/utils/log-parse';

// The exact shape `esp32-s3/lib/Logger/Logger.cpp` emits.
const FULL_LINE =
  '{"name":"esp32","hostname":"esp32-s3","pid":1,"level":30,"tag":"WIFI",' +
  '"msg":"connected to HomeWiFi","time":123456,"v":0}';

// The recursion-safe internal variant: no name/hostname/pid, sometimes no v.
const SHORT_LINE =
  '{"level":50,"tag":"LOGGER","msg":"SD write incomplete: 12/512 bytes","time":42}';

describe('parseLogLine', () => {
  it('reads the full bunyan record the firmware emits', () => {
    const line = parseLogLine(FULL_LINE);

    expect(line.parsed).toBe(true);
    expect(line.level).toBe(30);
    expect(line.tag).toBe('WIFI');
    expect(line.msg).toBe('connected to HomeWiFi');
    expect(line.uptimeMs).toBe(123456);
    expect(line.raw).toBe(FULL_LINE);
  });

  it('reads the short internal variant, which omits name/hostname/pid and v', () => {
    // These come from paths inside the Logger that cannot recurse into itself.
    // Requiring the full field set would drop exactly the lines that report
    // logging having gone wrong.
    const line = parseLogLine(SHORT_LINE);

    expect(line.parsed).toBe(true);
    expect(line.level).toBe(50);
    expect(line.tag).toBe('LOGGER');
    expect(line.uptimeMs).toBe(42);
  });

  it('keeps an unparseable line as raw text rather than dropping it', () => {
    // The BLE framing contract is explicitly lossy-but-never-corrupt: an
    // over-long line is truncated and still terminated. A truncated line still
    // carries information, and discarding it would hide the noisy incident
    // someone turned streaming on to see.
    const truncated = '{"level":30,"tag":"CAM","msg":"capturing fra';
    const line = parseLogLine(truncated);

    expect(line.parsed).toBe(false);
    expect(line.msg).toBe(truncated);
    expect(line.raw).toBe(truncated);
    expect(line.level).toBeUndefined();
  });

  it('treats valid JSON that is not a log record as raw', () => {
    for (const input of ['[1,2,3]', '"hello"', '{"not":"a log"}', 'null']) {
      const line = parseLogLine(input);
      expect(line.parsed).toBe(false);
      expect(line.msg).toBe(input);
    }
  });

  it('gives every line a distinct key', () => {
    // FlatList keys must not collide; two identical lines are entirely normal.
    const a = parseLogLine(FULL_LINE);
    const b = parseLogLine(FULL_LINE);
    expect(a.id).not.toBe(b.id);
  });
});

describe('formatUptime', () => {
  it('renders device uptime, never a wall-clock date', () => {
    // `time` is millis() since boot and resets on every deep-sleep wake, so
    // feeding it to `new Date()` would put every line in January 1970.
    expect(formatUptime(123456)).toBe('2m 03.456s');
    expect(formatUptime(42)).toBe('00.042s');
    expect(formatUptime(0)).toBe('00.000s');
  });
});

describe('levelName', () => {
  it('names the bunyan levels the firmware uses', () => {
    expect(levelName(10)).toBe('TRACE');
    expect(levelName(30)).toBe('INFO');
    expect(levelName(50)).toBe('ERROR');
    expect(levelName(60)).toBe('FATAL');
  });

  it('falls back rather than inventing a level for an unparsed line', () => {
    expect(levelName(undefined)).toBe('—');
    expect(levelName(35)).toBe('—');
  });
});

describe('toNdjson', () => {
  it('exports exactly what came off the wire, one record per line', () => {
    // Comparable with the device's own serial output rather than a
    // re-rendering of it — which is the point of exporting at all.
    const ndjson = toNdjson([parseLogLine(FULL_LINE), parseLogLine(SHORT_LINE)]);

    expect(ndjson).toBe(`${FULL_LINE}\n${SHORT_LINE}`);
  });
});

describe('receivedAt', () => {
  it('stamps arrival time on parsed AND unparseable lines', () => {
    // The device's own `time` is uptime since boot, so it cannot say what day
    // it is. Arrival time is the only real date a line has, and the log page
    // groups by it — a truncated line still has to land in a group.
    const before = Date.now();
    const parsed = parseLogLine(FULL_LINE);
    const broken = parseLogLine('{"level":30,"tag":"CAM","msg":"capturing fra');
    const after = Date.now();

    expect(parsed.receivedAt).toBeGreaterThanOrEqual(before);
    expect(parsed.receivedAt).toBeLessThanOrEqual(after);
    expect(broken.parsed).toBe(false);
    expect(broken.receivedAt).toBeGreaterThanOrEqual(before);
    expect(broken.receivedAt).toBeLessThanOrEqual(after);
  });

  it('is independent of the device uptime it carries', () => {
    // A device 96 minutes into its session still produces lines received now —
    // feeding `time` to `new Date()` would date every line to January 1970.
    const line = parseLogLine(FULL_LINE);

    expect(line.uptimeMs).toBe(123456);
    expect(line.receivedAt).toBeGreaterThan(1_600_000_000_000);
  });
});
