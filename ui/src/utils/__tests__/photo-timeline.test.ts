import { PHOTO_DAY_HEADER_HEIGHT, PHOTO_GRID_COLS, PHOTO_GRID_GAP } from '@/constants/photos';
import type { PhotoMeta } from '@/types/photo';
import {
  buildTimeline,
  cellSizeFor,
  formatDayLabel,
  itemIndexAtOffset,
} from '@/utils/photo-timeline';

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
    expect(t.photoCount).toBe(1);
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
    const seen: Record<number, number> = {};
    for (let id = 1; id <= 12; id += 1) {
      seen[id] = at(2026, 8, (id % 3) + 1);
    }
    const t = build(seen);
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

describe('itemIndexAtOffset', () => {
  it('finds the item containing a scroll position', () => {
    const seen: Record<number, number> = {};
    for (let id = 1; id <= 12; id += 1) {
      seen[id] = at(2026, 8, (id % 3) + 1);
    }
    const t = build(seen);
    t.items.forEach((_, i) => {
      const middle = ((t.offsets[i] ?? 0) + (t.offsets[i + 1] ?? 0)) / 2;
      expect(itemIndexAtOffset(t.offsets, middle)).toBe(i);
    });
  });

  it('clamps at both ends', () => {
    const t = build({ 1: at(2026, 8, 6) });
    expect(itemIndexAtOffset(t.offsets, -50)).toBe(0);
    expect(itemIndexAtOffset(t.offsets, t.totalHeight + 500)).toBe(t.items.length - 1);
  });
});
