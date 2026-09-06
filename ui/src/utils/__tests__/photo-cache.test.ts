import { fsState, NEVER_ABORTED, okPhotoResponse, resetFs } from '@/__tests__/fs-fake';
import { PHOTO_CACHE_MAX_AGE_MS, PHOTO_CACHE_MAX_ENTRIES } from '@/constants/photos';
import { cacheThumb, getCachedThumb, purgeDeviceThumbs } from '@/utils/photo-cache';

// Imports sit above the jest.mock() calls below on purpose:
// babel-plugin-jest-hoist lifts every jest.mock() above them at transform
// time, so the mocks are installed before `@/utils/photo-cache` is evaluated
// regardless of source order — and `import/first` wants them here.

/**
 * The in-memory `expo-file-system` stand-in lives in `@/__tests__/fs-fake` and
 * is shared with the full-photo archive's suite: the two stores run the same
 * filesystem choreography, and two independent fakes would drift.
 *
 * `mock`-prefixed alias so babel-plugin-jest-hoist allows the factory below to
 * close over it; `jest.requireActual` inside the factory reaches the same
 * module instance the imports above bind, so seeding state from a test and
 * reading it through the mock are the same map.
 */
const mockFs = fsState;

jest.mock('expo-file-system', () =>
  jest.requireActual('@/__tests__/fs-fake').createExpoFileSystemFake(),
);

const mockFetch = jest.fn();
jest.mock('expo/fetch', () => ({ fetch: (...a: unknown[]) => mockFetch(...a) }));

const DEV = 'AA:BB:CC:DD:EE:FF';
const KEY = 'file:///cache/photo-thumbs/AA_BB_CC_DD_EE_FF-7.jpg';

beforeEach(() => {
  resetFs();
  mockFetch.mockReset();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('getCachedThumb', () => {
  it('misses when nothing is stored', () => {
    expect(getCachedThumb(DEV, 7)).toBeNull();
  });

  it('sanitises a colon-bearing device id into a portable filename', () => {
    // BLE device ids are MAC addresses on Android and `:` is not portable.
    mockFs.files.set(KEY, { bytes: 'x', lastModified: Date.now() });
    expect(getCachedThumb(DEV, 7)).toEqual({ uri: KEY, level: 'preview' });
  });

  it('keeps devices apart for the same photo id', () => {
    // The counter is per device, so two paired devices both have a photo 7.
    mockFs.files.set(KEY, { bytes: 'x', lastModified: Date.now() });
    expect(getCachedThumb('other-device', 7)).toBeNull();
  });

  it('treats a zero-length file as a miss', () => {
    mockFs.files.set(KEY, { bytes: '', lastModified: Date.now() });
    expect(getCachedThumb(DEV, 7)).toBeNull();
  });
});

describe('cacheThumb', () => {
  it('streams a preview to disk and reports the level', async () => {
    mockFetch.mockResolvedValue(okPhotoResponse('preview'));
    const result = await cacheThumb(DEV, 7, 'http://d/photos/7?size=preview', NEVER_ABORTED);

    expect(result).toEqual({ uri: KEY, level: 'preview' });
    expect(mockFs.files.get(KEY)?.bytes).toBe('JPEGBYTES');
    // The `.part` sibling must not survive: a hit has to mean COMPLETE bytes.
    expect([...mockFs.files.keys()].some((k) => k.endsWith('.part'))).toBe(false);
  });

  it('does NOT store a full photo served under a preview request', async () => {
    // Caching it under the thumb key would make every later `getCachedThumb`
    // report a preview, and the real full photo would never be fetched.
    mockFetch.mockResolvedValue(okPhotoResponse('full'));
    const result = await cacheThumb(DEV, 7, 'http://d/photos/7?size=preview', NEVER_ABORTED);

    expect(result).toEqual({ uri: 'http://d/photos/7?size=preview', level: 'full' });
    expect(mockFs.files.has(KEY)).toBe(false);
  });

  it('reads an absent X-Photo-Size as full, per the contract', async () => {
    // Absent means firmware predating this feature, which ignores `?size=`
    // and returns the full photo. No Content-Length heuristic is involved.
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => null },
      body: { pipeTo: async () => undefined, cancel: async () => undefined },
    });
    const result = await cacheThumb(DEV, 7, 'http://d/photos/7?size=preview', NEVER_ABORTED);
    expect(result?.level).toBe('full');
  });

  it('returns null and leaves no debris when the request fails', async () => {
    mockFetch.mockRejectedValue(new Error('network down'));
    expect(await cacheThumb(DEV, 7, 'http://d/photos/7?size=preview', NEVER_ABORTED)).toBeNull();
    expect(mockFs.files.size).toBe(0);
  });

  it('returns null on a non-2xx answer', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 503,
      headers: { get: () => null },
      body: null,
    });
    expect(await cacheThumb(DEV, 7, 'http://d/photos/7?size=preview', NEVER_ABORTED)).toBeNull();
  });

  it('never throws when the cache directory cannot be created', async () => {
    mockFs.dirExists = false;
    mockFs.failCreate = true;
    await expect(cacheThumb(DEV, 7, 'http://d/x', NEVER_ABORTED)).resolves.toBeNull();
  });

  it('prunes to the newest PHOTO_CACHE_MAX_ENTRIES after a write', async () => {
    const now = Date.now();
    for (let i = 0; i < PHOTO_CACHE_MAX_ENTRIES + 5; i++) {
      mockFs.files.set(`file:///cache/photo-thumbs/old-${i}.jpg`, {
        bytes: 'x',
        lastModified: now - (i + 1) * 1000,
      });
    }
    mockFetch.mockResolvedValue(okPhotoResponse('preview'));
    await cacheThumb(DEV, 7, 'http://d/photos/7?size=preview', NEVER_ABORTED);

    expect(mockFs.files.size).toBe(PHOTO_CACHE_MAX_ENTRIES);
    // The one just written is the newest, so it must survive its own prune.
    expect(mockFs.files.has(KEY)).toBe(true);
  });

  it('drops entries past PHOTO_CACHE_MAX_AGE_MS', async () => {
    mockFs.files.set('file:///cache/photo-thumbs/ancient.jpg', {
      bytes: 'x',
      lastModified: Date.now() - PHOTO_CACHE_MAX_AGE_MS - 1,
    });
    mockFetch.mockResolvedValue(okPhotoResponse('preview'));
    await cacheThumb(DEV, 7, 'http://d/photos/7?size=preview', NEVER_ABORTED);

    expect(mockFs.files.has('file:///cache/photo-thumbs/ancient.jpg')).toBe(false);
  });

  it('reaps stale .part debris from an interrupted download', async () => {
    mockFs.files.set('file:///cache/photo-thumbs/dead-1.jpg.part', {
      bytes: 'half',
      lastModified: Date.now() - 120_000,
    });
    mockFetch.mockResolvedValue(okPhotoResponse('preview'));
    await cacheThumb(DEV, 7, 'http://d/photos/7?size=preview', NEVER_ABORTED);

    expect(mockFs.files.has('file:///cache/photo-thumbs/dead-1.jpg.part')).toBe(false);
  });
});

describe('purgeDeviceThumbs', () => {
  it('drops that device only', () => {
    mockFs.files.set(KEY, { bytes: 'x', lastModified: Date.now() });
    mockFs.files.set('file:///cache/photo-thumbs/other-3.jpg', {
      bytes: 'x',
      lastModified: Date.now(),
    });

    purgeDeviceThumbs(DEV);

    expect(mockFs.files.has(KEY)).toBe(false);
    expect(mockFs.files.has('file:///cache/photo-thumbs/other-3.jpg')).toBe(true);
  });

  it('never throws when the directory is gone', () => {
    mockFs.dirExists = false;
    expect(() => purgeDeviceThumbs(DEV)).not.toThrow();
  });
});
