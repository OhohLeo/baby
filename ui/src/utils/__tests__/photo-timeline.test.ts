import { PHOTO_DAY_HEADER_HEIGHT, PHOTO_GRID_COLS, PHOTO_GRID_GAP } from '@/constants/photos';
import type { PhotoMeta } from '@/types/photo';
import { buildTimeline, cellSizeFor, formatDayLabel } from '@/utils/photo-timeline';

const LABELS = { today: 'Today', yesterday: 'Yesterday' };
const WIDTH = 363;
// The locales the app actually ships (`i18n/translations`), not a synthetic
// one: the day and month labels come straight from ICU, so their exact shape is
// the platform's business and differs per locale. Asserting a hand-built
// "Thu, 4 Sep" would mean formatting by hand, which reads wrong in French.
const LOCALE = 'en';

/** 2026-09-06 14:30 local — the session's "now". */
const NOW = new Date(2026, 8, 6, 14, 30).getTime();

function at(year: number, month: number, day: number, hour = 12): number {
  return new Date(year, month, day, hour).getTime();
}

function build(seen: Record<number, number>, hiddenIds: number[] = []) {
  const photos: PhotoMeta[] = Object.keys(seen)
    .map((id) => ({ id: Number(id), bytes: 1000 }))
    .sort((a, b) => b.id - a.id);
  return buildTimeline({
    photos,
    firstSeenTs: seen,
    hiddenIds,
    listWidth: WIDTH,
    locale: LOCALE,
    now: NOW,
    labels: LABELS,
  });
}

/** Twelve photos spread over three consecutive days. */
function threeDayTimeline() {
  const seen: Record<number, number> = {};
  for (let id = 1; id <= 12; id += 1) {
    seen[id] = at(2026, 8, (id % 3) + 1);
  }
  return build(seen);
}

describe('day sectioning', () => {
  it('groups by local calendar day, newest day first', () => {
    const t = build({
      1: at(2026, 8, 4),
      2: at(2026, 8, 5),
      3: at(2026, 8, 6),
    });
    const headers = t.items.filter((i) => i.kind === 'header');
    expect(headers.map((h) => (h.kind === 'header' ? h.label : ''))).toEqual([
      'Today',
      'Yesterday',
      'Fri, Sep 4',
    ]);
  });

  it('splits photos either side of local midnight', () => {
    const t = build({
      1: at(2026, 8, 5, 23),
      2: at(2026, 8, 6, 1),
    });
    expect(t.items.filter((i) => i.kind === 'header')).toHaveLength(2);
  });

  it('counts the photos of each day', () => {
    const t = build({ 1: at(2026, 8, 6), 2: at(2026, 8, 6), 3: at(2026, 8, 5) });
    const counts = t.items.flatMap((i) => (i.kind === 'header' ? [i.count] : []));
    expect(counts).toEqual([2, 1]);
  });

  it('leaves hidden photos out of the layout entirely', () => {
    const t = build({ 1: at(2026, 8, 6), 2: at(2026, 8, 6) }, [1]);
    expect(t.items.flatMap((i) => (i.kind === 'row' ? i.ids : []))).toEqual([2]);
  });

  it('produces an empty layout for an empty archive', () => {
    const t = build({});
    expect(t.items).toEqual([]);
    expect(t.totalHeight).toBe(0);
    expect(t.offsets).toEqual([0]);
  });
});

describe('ordering within a day', () => {
  it('orders by id descending, not by timestamp', () => {
    // A batch discovered in one index pass shares a millisecond, so `ts` cannot
    // order it. The id is the device's own capture order.
    const same = at(2026, 8, 6);
    const t = build({ 5: same, 9: same, 7: same });
    expect(t.items.flatMap((i) => (i.kind === 'row' ? i.ids : []))).toEqual([9, 7, 5]);
  });
});

describe('row chunking', () => {
  it('fills rows of PHOTO_GRID_COLS and leaves the last one short', () => {
    const seen: Record<number, number> = {};
    for (let id = 1; id <= 6; id += 1) {
      seen[id] = at(2026, 8, 6);
    }
    const t = build(seen);
    const rows = t.items.flatMap((i) => (i.kind === 'row' ? [i.ids.length] : []));
    expect(rows).toEqual([PHOTO_GRID_COLS, 6 - PHOTO_GRID_COLS]);
  });

  it('never lets a row spill across two days', () => {
    const t = build({ 1: at(2026, 8, 6), 2: at(2026, 8, 5) });
    const rows = t.items.flatMap((i) => (i.kind === 'row' ? [i.ids] : []));
    expect(rows).toEqual([[1], [2]]);
  });
});

describe('the offset table, which the whole layout rests on', () => {
  it('is one longer than the item list', () => {
    const t = build({ 1: at(2026, 8, 6), 2: at(2026, 8, 5) });
    expect(t.offsets).toHaveLength(t.items.length + 1);
  });

  it('gives each item exactly its own height', () => {
    const seen: Record<number, number> = {};
    for (let id = 1; id <= 9; id += 1) {
      seen[id] = at(2026, 8, id <= 5 ? 6 : 5);
    }
    const t = build(seen);
    t.items.forEach((item, i) => {
      const height = (t.offsets[i + 1] ?? 0) - (t.offsets[i] ?? 0);
      expect(height).toBe(item.kind === 'header' ? PHOTO_DAY_HEADER_HEIGHT : t.rowHeight);
    });
  });

  it('is monotonic and ends at totalHeight', () => {
    const t = threeDayTimeline();
    for (let i = 1; i < t.offsets.length; i += 1) {
      expect(t.offsets[i]!).toBeGreaterThan(t.offsets[i - 1]!);
    }
    expect(t.offsets[t.offsets.length - 1]).toBe(t.totalHeight);
  });

  it('marks every header index, and only headers', () => {
    const t = build({ 1: at(2026, 8, 6), 2: at(2026, 8, 5), 3: at(2026, 8, 4) });
    expect(t.headerIndices).toHaveLength(3);
    for (const i of t.headerIndices) {
      expect(t.items[i]?.kind).toBe('header');
    }
  });
});

describe('cell size', () => {
  it('fits PHOTO_GRID_COLS cells and their gaps inside the measured width', () => {
    const cell = cellSizeFor(WIDTH);
    expect(cell * PHOTO_GRID_COLS + PHOTO_GRID_GAP * (PHOTO_GRID_COLS - 1)).toBeLessThanOrEqual(
      WIDTH,
    );
  });

  it('never goes negative on an unmeasured or absurd width', () => {
    expect(cellSizeFor(0)).toBe(0);
    expect(cellSizeFor(-100)).toBe(0);
  });
});

describe('month ticks', () => {
  it('marks one tick per month at the offset that month begins', () => {
    const t = build({
      1: at(2026, 6, 20),
      2: at(2026, 7, 15),
      3: at(2026, 8, 6),
    });
    expect(t.monthTicks.map((m) => m.label)).toEqual(['Sep 26', 'Aug 26', 'Jul 26']);
    expect(t.monthTicks[0]?.offset).toBe(0);
    expect(t.monthTicks[1]?.offset).toBeGreaterThan(0);
  });

  it('emits one tick for several days in the same month', () => {
    const t = build({ 1: at(2026, 8, 6), 2: at(2026, 8, 5), 3: at(2026, 8, 4) });
    expect(t.monthTicks).toHaveLength(1);
  });
});

describe('formatDayLabel', () => {
  it('appends the year once it differs from the current one', () => {
    const label = formatDayLabel(at(2025, 8, 4), NOW, LOCALE, LABELS);
    expect(label).toContain('2025');
  });

  it('omits the year within the current year', () => {
    expect(formatDayLabel(at(2026, 0, 4), NOW, LOCALE, LABELS)).not.toContain('2026');
  });

  it('respects the locale it is given rather than the device default', () => {
    const label = formatDayLabel(at(2026, 7, 14), NOW, 'fr', LABELS);
    expect(label.toLowerCase()).toContain('août');
  });
});

describe('dating by the device capture time (taken_at)', () => {
  const s = (ms: number) => Math.floor(ms / 1000);

  function buildDated(entries: { id: number; seen: number; taken?: number }[]) {
    const photos: PhotoMeta[] = entries
      .map(({ id, taken }) =>
        taken === undefined ? { id, bytes: 1000 } : { id, bytes: 1000, taken_at: s(taken) },
      )
      .sort((a, b) => b.id - a.id);
    const firstSeenTs: Record<number, number> = {};
    for (const { id, seen } of entries) firstSeenTs[id] = seen;
    return buildTimeline({
      photos,
      firstSeenTs,
      hiddenIds: [],
      listWidth: WIDTH,
      locale: LOCALE,
      now: NOW,
      labels: LABELS,
    });
  }

  function headers(t: ReturnType<typeof buildTimeline>) {
    return t.items.flatMap((i) => (i.kind === 'header' ? [i.label] : []));
  }

  function idsByDay(t: ReturnType<typeof buildTimeline>) {
    const out: Record<string, number[]> = {};
    let label = '';
    for (const item of t.items) {
      if (item.kind === 'header') label = item.label;
      else (out[label] ??= []).push(...item.ids);
    }
    return out;
  }

  it('groups by taken_at over the first sighting', () => {
    // Taken two days ago, only discovered today by a sync.
    const t = buildDated([{ id: 1, seen: at(2026, 8, 6, 9), taken: at(2026, 8, 4, 20) }]);
    expect(headers(t)).toEqual(['Fri, Sep 4']);
  });

  it('falls back to the first sighting when taken_at is absent', () => {
    const t = buildDated([
      { id: 2, seen: at(2026, 8, 6, 9), taken: at(2026, 8, 5, 8) },
      { id: 1, seen: at(2026, 8, 6, 9) },
    ]);
    expect(idsByDay(t)).toEqual({ Today: [1], Yesterday: [2] });
  });

  it('splits on local midnight by taken_at, a second either side', () => {
    const midnight = new Date(2026, 8, 5, 0, 0, 0).getTime();
    const seen = at(2026, 8, 6, 9); // all discovered together today
    const t = buildDated([
      { id: 3, seen, taken: midnight }, // 00:00:00 on the 5th
      { id: 2, seen, taken: midnight - 1000 }, // 23:59:59 on the 4th
      { id: 1, seen, taken: midnight - 2000 },
    ]);
    expect(idsByDay(t)).toEqual({ Yesterday: [3], 'Fri, Sep 4': [2, 1] });
  });

  it('labels the tile time with taken_at, not the sighting', () => {
    const taken = new Date(2026, 8, 5, 7, 41).getTime();
    const t = buildDated([{ id: 1, seen: at(2026, 8, 6, 14), taken }]);
    const expected = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit' }).format(
      taken,
    );
    expect(t.labelsById.get(1)).toEqual({ day: 'Yesterday', time: expected });
  });

  it('keeps id-descending order within a day even when taken_at disagrees', () => {
    const t = buildDated([
      { id: 6, seen: NOW, taken: at(2026, 8, 6, 9) },
      { id: 5, seen: NOW, taken: at(2026, 8, 6, 10) },
      { id: 4, seen: NOW },
    ]);
    expect(idsByDay(t)).toEqual({ Today: [6, 5, 4] });
  });

  it('moves the month ticks with taken_at', () => {
    const t = buildDated([
      { id: 2, seen: NOW },
      { id: 1, seen: NOW, taken: at(2026, 7, 31, 23) }, // Aug 31
    ]);
    expect(t.monthTicks).toHaveLength(2);
    expect(headers(t)).toEqual(['Today', 'Mon, Aug 31']);
  });
});
