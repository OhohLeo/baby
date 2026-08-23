import { PHOTO_CACHE_MAX_AGE_MS, PHOTO_CACHE_MAX_ENTRIES } from '@/constants/photos';
import { cacheThumb, getCachedThumb, purgeDeviceThumbs } from '@/utils/photo-cache';

// Imports sit above the jest.mock() calls below on purpose:
// babel-plugin-jest-hoist lifts every jest.mock() above them at transform
// time, so the mocks are installed before `@/utils/photo-cache` is evaluated
// regardless of source order — and `import/first` wants them here.

/**
 * In-memory stand-in for the parts of `expo-file-system` this module uses.
 * Richer than the stub in `jest.setup.ts`, which only exists so unrelated
 * suites can import the module at all.
 */
type Entry = { bytes: string; lastModified: number };
const mockFsState: { files: Map<string, Entry>; dirExists: boolean; failCreate: boolean } = {
  files: new Map(),
  dirExists: true,
  failCreate: false,
};

// `mock`-prefixed so babel-plugin-jest-hoist allows the factory to close over it.
jest.mock('expo-file-system', () => {
  class MockFile {
    uri: string;
    name: string;
    constructor(dir: { uri: string } | string, name?: string) {
      const base = typeof dir === 'string' ? dir : dir.uri;
      this.name = name ?? '';
      this.uri = `${base}/${this.name}`;
    }
    get exists() {
      return mockFsState.files.has(this.uri);
    }
    get size() {
      return mockFsState.files.get(this.uri)?.bytes.length ?? 0;
    }
    get lastModified() {
      return mockFsState.files.get(this.uri)?.lastModified ?? null;
    }
    create() {
      mockFsState.files.set(this.uri, { bytes: '', lastModified: Date.now() });
    }
    delete() {
      mockFsState.files.delete(this.uri);
    }
    moveSync(dest: MockFile) {
      const entry = mockFsState.files.get(this.uri);
      mockFsState.files.delete(this.uri);
      if (entry) {
        mockFsState.files.set(dest.uri, entry);
      }
    }
    writableStream() {
      const uri = this.uri;
      return {
        __sink: true,
        write(chunk: string) {
          const prev = mockFsState.files.get(uri)?.bytes ?? '';
          mockFsState.files.set(uri, { bytes: prev + chunk, lastModified: Date.now() });
        },
      };
    }
  }
  class MockDirectory {
    uri = 'file:///cache/photo-thumbs';
    get exists() {
      return mockFsState.dirExists;
    }
    create() {
      if (mockFsState.failCreate) {
        throw new Error('read-only volume');
      }
      mockFsState.dirExists = true;
    }
    list() {
      return [...mockFsState.files.keys()].map((uri) => {
        const f = new MockFile('file:///cache/photo-thumbs', uri.split('/').pop());
        return f;
      });
    }
  }
  return { File: MockFile, Directory: MockDirectory, Paths: { cache: { uri: 'file:///cache' } } };
});

const mockFetch = jest.fn();
jest.mock('expo/fetch', () => ({ fetch: (...a: unknown[]) => mockFetch(...a) }));

/** A response whose body pipes one chunk into whatever sink it is given. */
function okResponse(size: string, body = 'JPEGBYTES') {
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name === 'X-Photo-Size' ? size : null) },
    body: {
      pipeTo: async (sink: { write(chunk: string): void }) => {
        sink.write(body);
      },
      cancel: async () => undefined,
    },
  };
}

const SIGNAL = new AbortController().signal;
const DEV = 'AA:BB:CC:DD:EE:FF';
const KEY = 'file:///cache/photo-thumbs/AA_BB_CC_DD_EE_FF-7.jpg';

beforeEach(() => {
  mockFsState.files.clear();
  mockFsState.dirExists = true;
  mockFsState.failCreate = false;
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
    mockFsState.files.set(KEY, { bytes: 'x', lastModified: Date.now() });
    expect(getCachedThumb(DEV, 7)).toEqual({ uri: KEY, level: 'preview' });
  });

  it('keeps devices apart for the same photo id', () => {
    // The counter is per device, so two paired devices both have a photo 7.
    mockFsState.files.set(KEY, { bytes: 'x', lastModified: Date.now() });
    expect(getCachedThumb('other-device', 7)).toBeNull();
  });

  it('treats a zero-length file as a miss', () => {
    mockFsState.files.set(KEY, { bytes: '', lastModified: Date.now() });
    expect(getCachedThumb(DEV, 7)).toBeNull();
  });
});

describe('cacheThumb', () => {
  it('streams a preview to disk and reports the level', async () => {
    mockFetch.mockResolvedValue(okResponse('preview'));
    const result = await cacheThumb(DEV, 7, 'http://d/photos/7?size=preview', SIGNAL);

    expect(result).toEqual({ uri: KEY, level: 'preview' });
    expect(mockFsState.files.get(KEY)?.bytes).toBe('JPEGBYTES');
    // The `.part` sibling must not survive: a hit has to mean COMPLETE bytes.
    expect([...mockFsState.files.keys()].some((k) => k.endsWith('.part'))).toBe(false);
  });

  it('does NOT store a full photo served under a preview request', async () => {
    // Caching it under the thumb key would make every later `getCachedThumb`
    // report a preview, and the real full photo would never be fetched.
    mockFetch.mockResolvedValue(okResponse('full'));
    const result = await cacheThumb(DEV, 7, 'http://d/photos/7?size=preview', SIGNAL);

    expect(result).toEqual({ uri: 'http://d/photos/7?size=preview', level: 'full' });
    expect(mockFsState.files.has(KEY)).toBe(false);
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
    const result = await cacheThumb(DEV, 7, 'http://d/photos/7?size=preview', SIGNAL);
    expect(result?.level).toBe('full');
  });

  it('returns null and leaves no debris when the request fails', async () => {
    mockFetch.mockRejectedValue(new Error('network down'));
    expect(await cacheThumb(DEV, 7, 'http://d/photos/7?size=preview', SIGNAL)).toBeNull();
    expect(mockFsState.files.size).toBe(0);
  });

  it('returns null on a non-2xx answer', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 503,
      headers: { get: () => null },
      body: null,
    });
    expect(await cacheThumb(DEV, 7, 'http://d/photos/7?size=preview', SIGNAL)).toBeNull();
  });

  it('never throws when the cache directory cannot be created', async () => {
    mockFsState.dirExists = false;
    mockFsState.failCreate = true;
    await expect(cacheThumb(DEV, 7, 'http://d/x', SIGNAL)).resolves.toBeNull();
  });

  it('prunes to the newest PHOTO_CACHE_MAX_ENTRIES after a write', async () => {
    const now = Date.now();
    for (let i = 0; i < PHOTO_CACHE_MAX_ENTRIES + 5; i++) {
      mockFsState.files.set(`file:///cache/photo-thumbs/old-${i}.jpg`, {
        bytes: 'x',
        lastModified: now - (i + 1) * 1000,
      });
    }
    mockFetch.mockResolvedValue(okResponse('preview'));
    await cacheThumb(DEV, 7, 'http://d/photos/7?size=preview', SIGNAL);

    expect(mockFsState.files.size).toBe(PHOTO_CACHE_MAX_ENTRIES);
    // The one just written is the newest, so it must survive its own prune.
    expect(mockFsState.files.has(KEY)).toBe(true);
  });

  it('drops entries past PHOTO_CACHE_MAX_AGE_MS', async () => {
    mockFsState.files.set('file:///cache/photo-thumbs/ancient.jpg', {
      bytes: 'x',
      lastModified: Date.now() - PHOTO_CACHE_MAX_AGE_MS - 1,
    });
    mockFetch.mockResolvedValue(okResponse('preview'));
    await cacheThumb(DEV, 7, 'http://d/photos/7?size=preview', SIGNAL);

    expect(mockFsState.files.has('file:///cache/photo-thumbs/ancient.jpg')).toBe(false);
  });

  it('reaps stale .part debris from an interrupted download', async () => {
    mockFsState.files.set('file:///cache/photo-thumbs/dead-1.jpg.part', {
      bytes: 'half',
      lastModified: Date.now() - 120_000,
    });
    mockFetch.mockResolvedValue(okResponse('preview'));
    await cacheThumb(DEV, 7, 'http://d/photos/7?size=preview', SIGNAL);

    expect(mockFsState.files.has('file:///cache/photo-thumbs/dead-1.jpg.part')).toBe(false);
  });
});

describe('purgeDeviceThumbs', () => {
  it('drops that device only', () => {
    mockFsState.files.set(KEY, { bytes: 'x', lastModified: Date.now() });
    mockFsState.files.set('file:///cache/photo-thumbs/other-3.jpg', {
      bytes: 'x',
      lastModified: Date.now(),
    });

    purgeDeviceThumbs(DEV);

    expect(mockFsState.files.has(KEY)).toBe(false);
    expect(mockFsState.files.has('file:///cache/photo-thumbs/other-3.jpg')).toBe(true);
  });

  it('never throws when the directory is gone', () => {
    mockFsState.dirExists = false;
    expect(() => purgeDeviceThumbs(DEV)).not.toThrow();
  });
});
