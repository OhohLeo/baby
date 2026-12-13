import { PHOTO_DAY_HEADER_HEIGHT, PHOTO_GRID_COLS, PHOTO_GRID_GAP } from '@/constants/photos';
import type { PhotoMeta } from '@/types/photo';
import { photoInstantMs } from '@/utils/clock';

/**
 * Turns an archive into a flat list of rows a `FlatList` can virtualise, plus
 * the exact geometry of that list.
 *
 * Pure and React-free so the arithmetic can be tested directly, the way
 * `log-grouping.ts` already is for the log page.
 *
 * WHY A FLAT LIST OF PRE-CHUNKED ROWS rather than a `SectionList`:
 *
 *   - `SectionList` has no `numColumns`, so rows have to be chunked by hand
 *     anyway and its per-item model buys nothing;
 *   - its `getItemLayout` receives an index into a per-section flattening of
 *     `[header, ...items, footer]` — two extra indices per section — and
 *     getting that arithmetic subtly wrong produces silent scroll drift rather
 *     than a visible failure. The community fix is a dependency, and this
 *     project does not add dependencies for arithmetic;
 *   - a prefix-sum table over one flat list gives `getItemLayout` in O(1) AND
 *     hands the scrubber every month's exact pixel offset before the first
 *     frame is drawn.
 *
 * That last point is not an optimisation, it is the only way the scrubber can
 * work at all: in a virtualised list `onLayout` fires only for headers that
 * have actually rendered, so a measured scrubber would have no offset for
 * precisely the regions the user has never scrolled to — which are the ones it
 * exists to reach.
 */

export type TimelineItem =
  | { kind: 'header'; dayKey: string; label: string; count: number }
  | { kind: 'row'; dayKey: string; ids: number[] };

export type MonthTick = { label: string; offset: number };

/** The day and time a photo is presented under, formatted once. */
export type PhotoLabels = { day: string; time: string };

export type Timeline = {
  items: TimelineItem[];
  /**
   * Cumulative pixel offsets, `items.length + 1` long: `offsets[i]` is where
   * item `i` starts and `offsets[i + 1]` where it ends. Header and row heights
   * never appear in the same formula because this table absorbs the difference.
   */
  offsets: number[];
  /** Indices into `items` that are day headers — the list's sticky indices. */
  headerIndices: number[];
  monthTicks: MonthTick[];
  totalHeight: number;
  cellSize: number;
  rowHeight: number;
  /**
   * Day and time strings per photo, resolved here rather than per tile.
   *
   * `toLocaleTimeString` builds and discards an `Intl.DateTimeFormat` on every
   * call, and a tile called it on every render — four per row, on the scroll
   * fill path, before `React.memo` could bail out. One formatter, one pass.
   */
  labelsById: Map<number, PhotoLabels>;
};

export type DayLabels = { today: string; yesterday: string };

const MS_PER_DAY = 86_400_000;

/** Local midnight of the day a timestamp falls in, as an epoch ms. */
function startOfDay(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * `Today`, `Yesterday`, then `Thu, 4 Sep` — with the year appended once it
 * differs from the current one.
 *
 * `locale` is passed explicitly rather than left `undefined`, the rule
 * `datetime.ts` already states: the default follows the DEVICE language, which
 * printed French month names beside English copy.
 */
export function formatDayLabel(
  dayStart: number,
  now: number,
  locale: string,
  labels: DayLabels,
): string {
  const today = startOfDay(now);
  if (dayStart === today) {
    return labels.today;
  }
  if (dayStart === today - MS_PER_DAY) {
    return labels.yesterday;
  }
  const date = new Date(dayStart);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

function formatMonthLabel(dayStart: number, locale: string): string {
  return new Date(dayStart).toLocaleDateString(locale, { month: 'short', year: '2-digit' });
}

/**
 * Square cell size for the measured width.
 *
 * Floored, so `PHOTO_GRID_COLS` cells plus their gaps can never exceed the
 * width and wrap a row. The leftover sub-pixel is spent on the trailing edge,
 * which is where nobody looks.
 */
export function cellSizeFor(listWidth: number): number {
  const usable = listWidth - PHOTO_GRID_GAP * (PHOTO_GRID_COLS - 1);
  return Math.max(0, Math.floor(usable / PHOTO_GRID_COLS));
}

export function buildTimeline(input: {
  photos: readonly PhotoMeta[];
  firstSeenTs: Record<number, number>;
  hiddenIds: readonly number[];
  listWidth: number;
  locale: string;
  now: number;
  labels: DayLabels;
}): Timeline {
  const { photos, firstSeenTs, hiddenIds, listWidth, locale, now, labels } = input;
  const cellSize = cellSizeFor(listWidth);
  const rowHeight = cellSize + PHOTO_GRID_GAP;
  const hidden = new Set(hiddenIds);

  // Group by local calendar day of the photo's instant: the device's capture
  // time (`taken_at`) when it reported one, the phone's first sighting
  // otherwise. Photos arrive id-descending and stay that way WITHIN a day: a
  // batch of undated photos discovered in one pass shares a millisecond, so the
  // instant cannot order them, while the id is the device's own capture order —
  // the counter is monotonic within a device lifetime by contract, and agrees
  // with `taken_at` wherever both exist.
  const byDay = new Map<number, number[]>();
  const instantById = new Map<number, number>();
  for (const photo of photos) {
    if (hidden.has(photo.id)) {
      continue;
    }
    const instant = photoInstantMs(photo, firstSeenTs);
    if (instant === undefined) {
      // Every photo is dated when the phone first learns of it, so this is
      // unreachable in practice.
      continue;
    }
    instantById.set(photo.id, instant);
    const day = startOfDay(instant);
    const bucket = byDay.get(day);
    if (bucket === undefined) {
      byDay.set(day, [photo.id]);
    } else {
      bucket.push(photo.id);
    }
  }

  const days = [...byDay.keys()].sort((a, b) => b - a);
  const timeFormat = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' });
  const labelsById = new Map<number, PhotoLabels>();

  const items: TimelineItem[] = [];
  const offsets: number[] = [0];
  const headerIndices: number[] = [];
  const monthTicks: MonthTick[] = [];
  let cursor = 0;
  let lastMonth: string | null = null;

  for (const day of days) {
    const ids = byDay.get(day) ?? [];
    ids.sort((a, b) => b - a);

    const month = formatMonthLabel(day, locale);
    if (month !== lastMonth) {
      monthTicks.push({ label: month, offset: cursor });
      lastMonth = month;
    }

    const dayKey = String(day);
    const dayLabel = formatDayLabel(day, now, locale, labels);
    for (const id of ids) {
      labelsById.set(id, { day: dayLabel, time: timeFormat.format(instantById.get(id) ?? day) });
    }

    headerIndices.push(items.length);
    items.push({ kind: 'header', dayKey, label: dayLabel, count: ids.length });
    cursor += PHOTO_DAY_HEADER_HEIGHT;
    offsets.push(cursor);

    for (let start = 0; start < ids.length; start += PHOTO_GRID_COLS) {
      items.push({ kind: 'row', dayKey, ids: ids.slice(start, start + PHOTO_GRID_COLS) });
      cursor += rowHeight;
      offsets.push(cursor);
    }
  }

  return {
    items,
    offsets,
    headerIndices,
    monthTicks,
    totalHeight: cursor,
    cellSize,
    rowHeight,
    labelsById,
  };
}
