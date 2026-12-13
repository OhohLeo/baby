import { selectDeviceIndex, usePhotoIndexStore } from '@/stores/photo-index-store';
import type { PhotoMeta } from '@/types/photo';

const mockPurgeDeviceThumbs = jest.fn();
jest.mock('@/utils/photo-cache', () => ({
  __esModule: true,
  purgeDeviceThumbs: (...args: unknown[]) => mockPurgeDeviceThumbs(...args),
}));

const mockPurgeDeviceArchive = jest.fn();
jest.mock('@/utils/photo-archive', () => ({
  __esModule: true,
  purgeDeviceArchive: (...args: unknown[]) => mockPurgeDeviceArchive(...args),
}));

const mockClearBytes = jest.fn();
jest.mock('@/services/photo-bytes', () => ({
  __esModule: true,
  clearDevice: (...args: unknown[]) => mockClearBytes(...args),
}));

jest.mock('@/utils/mmkv', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/__tests__/test-support').mmkvMemoryMock(),
);

const DEV = 'AA:BB';
const T0 = 1_757_000_000_000;
const DAY = 86_400_000;

function photos(...spec: [id: number, bytes: number][]): PhotoMeta[] {
  return spec.map(([id, bytes]) => ({ id, bytes }));
}

function index(deviceId = DEV) {
  return selectDeviceIndex(usePhotoIndexStore.getState(), deviceId);
}

beforeEach(() => {
  mockPurgeDeviceThumbs.mockClear();
  mockPurgeDeviceArchive.mockClear();
  mockClearBytes.mockClear();
  usePhotoIndexStore.setState({ byDevice: {} });
});

describe('mergeIndex', () => {
  it('stores a first page id-descending', () => {
    usePhotoIndexStore.getState().mergeIndex(DEV, photos([2, 20], [3, 30], [1, 10]), 3, T0);
    expect(index()?.photos.map((p) => p.id)).toEqual([3, 2, 1]);
    expect(index()?.latest).toBe(3);
  });

  it('unions an incremental page with what was already known', () => {
    const store = usePhotoIndexStore.getState();
    store.mergeIndex(DEV, photos([1, 10], [2, 20]), 2, T0);
    store.mergeIndex(DEV, photos([3, 30]), 3, T0 + DAY);
    expect(index()?.photos.map((p) => p.id)).toEqual([3, 2, 1]);
  });

  it('is idempotent — replaying the same page changes nothing', () => {
    const store = usePhotoIndexStore.getState();
    store.mergeIndex(DEV, photos([1, 10], [2, 20]), 2, T0);
    const before = index();
    store.mergeIndex(DEV, photos([1, 10], [2, 20]), 2, T0 + DAY);
    expect(index()?.photos).toEqual(before?.photos);
    expect(index()?.firstSeenTs).toEqual(before?.firstSeenTs);
  });

  it('keeps devices apart', () => {
    const store = usePhotoIndexStore.getState();
    store.mergeIndex(DEV, photos([1, 10]), 1, T0);
    store.mergeIndex('OTHER', photos([9, 90]), 9, T0);
    expect(index()?.photos.map((p) => p.id)).toEqual([1]);
    expect(index('OTHER')?.photos.map((p) => p.id)).toEqual([9]);
  });
});

describe('dating, which is the whole timestamp workaround', () => {
  it('dates every photo of a first sync at the sync instant', () => {
    // The accepted consequence of a device with no clock: a pre-existing
    // archive lands on one day, the day the phone first saw it.
    usePhotoIndexStore.getState().mergeIndex(DEV, photos([1, 10], [2, 20]), 2, T0);
    expect(index()?.firstSeenTs).toEqual({ 1: T0, 2: T0 });
  });

  it('NEVER re-dates a photo on a later sync', () => {
    // The load-bearing assertion of this module. Re-dating would stamp the
    // whole archive with the day of the most recent sync, every sync, and the
    // timeline would never show more than one day.
    const store = usePhotoIndexStore.getState();
    store.mergeIndex(DEV, photos([1, 10]), 1, T0);
    store.mergeIndex(DEV, photos([1, 10], [2, 20]), 2, T0 + DAY);
    expect(index()?.firstSeenTs).toEqual({ 1: T0, 2: T0 + DAY });
  });

  it('keeps the real capture instant when the index later catches up', () => {
    const store = usePhotoIndexStore.getState();
    store.notePhotoCaptured(DEV, 7, T0);
    store.mergeIndex(DEV, photos([7, 412300]), 7, T0 + DAY);
    expect(index()?.firstSeenTs[7]).toBe(T0);
    // …and the index supplies the size the capture path could not know.
    expect(index()?.photos).toEqual([{ id: 7, bytes: 412300 }]);
  });
});

describe('notePhotoCaptured', () => {
  it('puts a witnessed photo at the head with an unknown size', () => {
    usePhotoIndexStore.getState().notePhotoCaptured(DEV, 7, T0);
    expect(index()?.photos).toEqual([{ id: 7, bytes: 0 }]);
    expect(index()?.latest).toBe(7);
  });

  it('ignores a repeated token rather than moving the date', () => {
    const store = usePhotoIndexStore.getState();
    store.notePhotoCaptured(DEV, 7, T0);
    store.notePhotoCaptured(DEV, 7, T0 + DAY);
    expect(index()?.firstSeenTs[7]).toBe(T0);
    expect(index()?.photos).toHaveLength(1);
  });
});

describe('counter reset', () => {
  it('purges both stores when latest goes backwards', () => {
    const store = usePhotoIndexStore.getState();
    store.mergeIndex(DEV, photos([9, 90], [8, 80]), 9, T0);
    store.mergeIndex(DEV, photos([1, 11]), 1, T0 + DAY);

    expect(mockPurgeDeviceThumbs).toHaveBeenCalledWith(DEV);
    expect(mockPurgeDeviceArchive).toHaveBeenCalledWith(DEV);
    // …and the in-memory map of what is on disk, or it would go on reporting
    // `file://` URIs for the files the two purges above just deleted.
    expect(mockClearBytes).toHaveBeenCalledWith(DEV);
    expect(index()?.photos).toEqual([{ id: 1, bytes: 11 }]);
    expect(index()?.firstSeenTs).toEqual({ 1: T0 + DAY });
  });

  it('purges when a known id comes back a different size', () => {
    // What monotonicity cannot see: a wipe followed by FEWER photos, where the
    // counter never revisits a cached id and `latest` looks plausible.
    const store = usePhotoIndexStore.getState();
    store.mergeIndex(DEV, photos([1, 10], [2, 20]), 2, T0);
    store.mergeIndex(DEV, photos([1, 999]), 2, T0 + DAY);

    expect(mockPurgeDeviceArchive).toHaveBeenCalledWith(DEV);
    expect(index()?.photos).toEqual([{ id: 1, bytes: 999 }]);
  });

  it('does not mistake a witnessed capture with unknown size for a reset', () => {
    const store = usePhotoIndexStore.getState();
    store.notePhotoCaptured(DEV, 7, T0);
    store.mergeIndex(DEV, photos([7, 412300]), 7, T0 + 1);
    expect(mockPurgeDeviceThumbs).not.toHaveBeenCalled();
  });

  it('drops local hides on a reset, since the ids mean something else now', () => {
    const store = usePhotoIndexStore.getState();
    store.mergeIndex(DEV, photos([9, 90]), 9, T0);
    store.hideLocally(DEV, [9]);
    store.mergeIndex(DEV, photos([1, 11]), 1, T0 + DAY);
    expect(index()?.hiddenIds).toEqual([]);
  });
});

describe('local hides', () => {
  it('survives an index refresh that relists the photo', () => {
    // There is no DELETE in the contract, so the device WILL relist a hidden
    // photo. A flag on the record would be wiped by the mirror replacement.
    const store = usePhotoIndexStore.getState();
    store.mergeIndex(DEV, photos([1, 10], [2, 20]), 2, T0);
    store.hideLocally(DEV, [1]);
    store.mergeIndex(DEV, photos([1, 10], [2, 20]), 2, T0 + DAY);
    expect(index()?.hiddenIds).toEqual([1]);
  });

  it('does not duplicate an id hidden twice, and unhides', () => {
    const store = usePhotoIndexStore.getState();
    store.mergeIndex(DEV, photos([1, 10]), 1, T0);
    store.hideLocally(DEV, [1]);
    store.hideLocally(DEV, [1]);
    expect(index()?.hiddenIds).toEqual([1]);
    store.unhideLocally(DEV, [1]);
    expect(index()?.hiddenIds).toEqual([]);
  });

  it('is a no-op for a device with no index yet', () => {
    expect(() => usePhotoIndexStore.getState().hideLocally('NOPE', [1])).not.toThrow();
    expect(index('NOPE')).toBeUndefined();
  });
});

describe('selectDeviceIndex', () => {
  it('returns a stable reference across calls, so zustand 5 does not loop', () => {
    usePhotoIndexStore.getState().mergeIndex(DEV, photos([1, 10]), 1, T0);
    expect(index()).toBe(index());
  });

  it('is undefined for an unknown device', () => {
    expect(index('NOPE')).toBeUndefined();
  });
});

describe('clearDevice', () => {
  it('forgets one device and leaves the others', () => {
    const store = usePhotoIndexStore.getState();
    store.mergeIndex(DEV, photos([1, 10]), 1, T0);
    store.mergeIndex('OTHER', photos([9, 90]), 9, T0);
    store.clearDevice(DEV);
    expect(index()).toBeUndefined();
    expect(index('OTHER')).toBeDefined();
  });
});

describe('taken_at — the device capture time', () => {
  const TAKEN = 1765622220; // seconds, the contract's example

  it('notePhotoCaptured records taken_at on a new photo', () => {
    usePhotoIndexStore.getState().notePhotoCaptured(DEV, 7, T0, TAKEN);
    expect(index()?.photos).toEqual([{ id: 7, bytes: 0, taken_at: TAKEN }]);
    expect(index()?.firstSeenTs[7]).toBe(T0);
  });

  it('without takenAt leaves the photo undated (no taken_at key at all)', () => {
    usePhotoIndexStore.getState().notePhotoCaptured(DEV, 7, T0);
    expect(index()?.photos[0]).toStrictEqual({ id: 7, bytes: 0 });
  });

  it('upserts taken_at onto an id the SSE PHOTO: already announced, without re-dating it', () => {
    const store = usePhotoIndexStore.getState();
    // The SSE announcement usually beats the HTTP capture response.
    store.notePhotoCaptured(DEV, 7, T0);
    store.notePhotoCaptured(DEV, 7, T0 + 5_000, TAKEN);
    expect(index()?.firstSeenTs[7]).toBe(T0);
    expect(index()?.photos).toEqual([{ id: 7, bytes: 0, taken_at: TAKEN }]);
  });

  it('keeps a known size when upserting taken_at', () => {
    const store = usePhotoIndexStore.getState();
    store.mergeIndex(DEV, photos([7, 412300]), 7, T0);
    store.notePhotoCaptured(DEV, 7, T0 + DAY, TAKEN);
    expect(index()?.photos).toEqual([{ id: 7, bytes: 412300, taken_at: TAKEN }]);
    expect(index()?.firstSeenTs[7]).toBe(T0);
  });

  it('is a no-op (same state reference) when the same taken_at arrives again', () => {
    const store = usePhotoIndexStore.getState();
    store.notePhotoCaptured(DEV, 7, T0, TAKEN);
    const before = usePhotoIndexStore.getState().byDevice;
    store.notePhotoCaptured(DEV, 7, T0 + DAY, TAKEN);
    expect(usePhotoIndexStore.getState().byDevice).toBe(before);
  });

  it.each([
    ['negative', -1],
    ['zero', 0],
    ['a second before 2024', 1704067199],
    ['a second after 2037', 2145916800],
    ['fractional', TAKEN + 0.5],
    ['NaN', NaN],
    ['milliseconds by mistake', TAKEN * 1000],
  ])('ignores an out-of-contract takenAt (%s)', (_label, takenAt) => {
    const store = usePhotoIndexStore.getState();
    store.notePhotoCaptured(DEV, 7, T0, takenAt);
    expect(index()?.photos[0]).toStrictEqual({ id: 7, bytes: 0 });
    store.notePhotoCaptured(DEV, 7, T0 + DAY, takenAt);
    expect(index()?.photos[0]).toStrictEqual({ id: 7, bytes: 0 });
  });

  it('a page carrying taken_at wins over what the phone held', () => {
    const store = usePhotoIndexStore.getState();
    store.notePhotoCaptured(DEV, 7, T0);
    store.mergeIndex(DEV, [{ id: 7, bytes: 412300, taken_at: TAKEN }], 7, T0 + DAY);
    expect(index()?.photos).toEqual([{ id: 7, bytes: 412300, taken_at: TAKEN }]);
    // The first sighting stays the fallback, untouched.
    expect(index()?.firstSeenTs[7]).toBe(T0);
  });

  it('rehydrates entries persisted before taken_at existed, and they keep their fallback', async () => {
    const { memory } = jest.requireMock('@/utils/mmkv') as { memory: Map<string, string> };
    memory.set(
      'photo-index',
      JSON.stringify({
        state: {
          byDevice: {
            [DEV]: {
              photos: [
                { id: 2, bytes: 20 },
                { id: 1, bytes: 10 },
              ],
              latest: 2,
              fetchedAt: T0,
              firstSeenTs: { '1': T0, '2': T0 + DAY },
              hiddenIds: [],
            },
          },
        },
        version: 0,
      }),
    );
    await usePhotoIndexStore.persist.rehydrate();

    expect(index()?.photos).toEqual([
      { id: 2, bytes: 20 },
      { id: 1, bytes: 10 },
    ]);
    expect(index()?.photos.every((p) => p.taken_at === undefined)).toBe(true);
    expect(index()?.firstSeenTs[2]).toBe(T0 + DAY);

    // A later page that dates one of them merges cleanly over the old shape.
    usePhotoIndexStore.getState().mergeIndex(
      DEV,
      [
        { id: 3, bytes: 30, taken_at: TAKEN },
        { id: 2, bytes: 20 },
      ],
      3,
      T0 + 2 * DAY,
    );
    expect(index()?.photos).toEqual([
      { id: 3, bytes: 30, taken_at: TAKEN },
      { id: 2, bytes: 20 },
      { id: 1, bytes: 10 },
    ]);
  });
});
