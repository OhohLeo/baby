import { SYNC_FULL_PHOTOS } from '@/constants/photos';
import * as photoBytes from '@/services/photo-bytes';
import { hold, resetLane } from '@/services/device-lane';
import {
  __testing,
  forceSync,
  getProgress,
  requestPriority,
  setAppActive,
  setSession,
  setUserPaused,
  setVisible,
  subscribeProgress,
} from '@/services/photo-sync';
import { usePhotoIndexStore } from '@/stores/photo-index-store';
import type { PhotoMeta } from '@/types/photo';

const mockFetchPhotoIndex = jest.fn();
jest.mock('@/services/http', () => ({
  __esModule: true,
  fetchPhotoIndex: (...args: unknown[]) => mockFetchPhotoIndex(...args),
}));

const mockCacheThumb = jest.fn();
jest.mock('@/utils/photo-cache', () => ({
  __esModule: true,
  cacheThumb: (...args: unknown[]) => mockCacheThumb(...args),
  purgeDeviceThumbs: jest.fn(),
}));

const mockArchivePhoto = jest.fn();
// `canArchive()` folds every reason the archive cannot take bytes — no
// filesystem (web), or no room left. A test that omits it silently disables the
// whole full-photo phase.
const mockArchive = { available: true };
jest.mock('@/utils/photo-archive', () => ({
  __esModule: true,
  archivePhoto: (...args: unknown[]) => mockArchivePhoto(...args),
  purgeDeviceArchive: jest.fn(),
  canArchive: () => mockArchive.available,
}));

jest.mock('@/utils/mmkv', () => ({
  zustandStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
}));

const DEV = 'AA:BB';
const BASE = 'http://192.168.4.1';
const WIFI = { deviceId: DEV, baseUrl: BASE, runnable: true };
const BLUETOOTH = { deviceId: DEV, baseUrl: null, runnable: false };

/** Levels the fake `photo-bytes` reports, so a test can stage the disk. */
let levels: Map<number, 'index' | 'thumb' | 'full'>;

function photos(...ids: number[]): PhotoMeta[] {
  return ids.map((id) => ({ id, bytes: 400_000 }));
}

function seedIndex(...ids: number[]) {
  const latest = Math.max(...ids);
  usePhotoIndexStore.setState({ byDevice: {} });
  usePhotoIndexStore.getState().mergeIndex(DEV, photos(...ids), latest, 1);
  // A real device answering an incremental query still reports its true
  // `latest`. Reporting 0 would look like a counter restart and purge the
  // archive the test just seeded — which is the store working correctly.
  mockFetchPhotoIndex.mockResolvedValue({ latest, photos: [] });
}

/** Record the order previews are requested in, in place of the default stub. */
function recordPreviews(): number[] {
  const seen: number[] = [];
  mockCacheThumb.mockImplementation(async (_d: string, id: number) => {
    seen.push(id);
    return { uri: `file:///${id}`, level: 'preview' };
  });
  return seen;
}

/** Let the engine's loop run to a stop. */
async function settle(): Promise<void> {
  for (let i = 0; i < 200 && __testing.isRunning(); i += 1) {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

beforeEach(() => {
  mockArchive.available = true;
  __testing.reset();
  resetLane();
  __testing.setSleep(async () => undefined);
  levels = new Map();
  const staged = (_device: string, id: number) => {
    const level = levels.get(id) ?? 'index';
    return level === 'index' ? { level } : { level, uri: `file:///${id}` };
  };
  // Both read paths: tiles resolve from disk with `getBytes`, the engine reads
  // what is already known with `peekBytes`.
  jest.spyOn(photoBytes, 'getBytes').mockImplementation(staged);
  jest.spyOn(photoBytes, 'peekBytes').mockImplementation(staged);
  jest.spyOn(photoBytes, 'publish').mockImplementation((_device, id, next) => {
    levels.set(id, next.level);
  });
  jest.spyOn(photoBytes, 'reconcile').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);

  mockFetchPhotoIndex.mockReset();
  mockCacheThumb.mockReset();
  mockArchivePhoto.mockReset();
  mockFetchPhotoIndex.mockResolvedValue({ latest: 0, photos: [] });
  mockCacheThumb.mockImplementation(async (_d: string, id: number) => ({
    uri: `file:///${id}`,
    level: 'preview',
  }));
  mockArchivePhoto.mockImplementation(async (_d: string, id: number) => ({
    uri: `file:///full/${id}`,
    bytes: 400_000,
  }));
});

afterEach(() => {
  jest.restoreAllMocks();
  usePhotoIndexStore.setState({ byDevice: {} });
});

describe('Bluetooth mode', () => {
  it('issues no HTTP at all — the acceptance criterion', async () => {
    seedIndex(3, 2, 1);
    setSession(BLUETOOTH);
    await settle();

    expect(mockFetchPhotoIndex).not.toHaveBeenCalled();
    expect(mockCacheThumb).not.toHaveBeenCalled();
    expect(mockArchivePhoto).not.toHaveBeenCalled();
  });

  it('still reports the archive it already knows about', async () => {
    seedIndex(3, 2, 1);
    levels.set(3, 'thumb');
    setSession(BLUETOOTH);
    await settle();

    expect(getProgress().total).toBe(3);
    expect(getProgress().withThumb).toBe(1);
  });
});

describe('ordering', () => {
  it('fetches every preview before any full photo', async () => {
    seedIndex(3, 2, 1);
    const order: string[] = [];
    mockCacheThumb.mockImplementation(async (_d: string, id: number) => {
      order.push(`preview:${id}`);
      return { uri: `file:///${id}`, level: 'preview' };
    });
    mockArchivePhoto.mockImplementation(async (_d: string, id: number) => {
      order.push(`full:${id}`);
      return { uri: `file:///full/${id}`, bytes: 1 };
    });

    setSession(WIFI);
    await settle();

    const firstFull = order.findIndex((step) => step.startsWith('full:'));
    const lastPreview = order.map((s) => s.startsWith('preview:')).lastIndexOf(true);
    expect(order.filter((s) => s.startsWith('preview:'))).toHaveLength(3);
    if (SYNC_FULL_PHOTOS) {
      expect(firstFull).toBeGreaterThan(lastPreview);
    }
  });

  it('walks newest first', async () => {
    seedIndex(1, 2, 3);
    const seen = recordPreviews();

    setSession(WIFI);
    await settle();

    expect(seen.slice(0, 3)).toEqual([3, 2, 1]);
  });

  it('serves what is on screen before the rest', async () => {
    seedIndex(5, 4, 3, 2, 1);
    const seen = recordPreviews();

    // After the session: `setSession` clears the viewport for a device change,
    // because the ids belonged to a different archive. The index phase is the
    // first work item and is async, so this lands before any preview is chosen
    // — which is also the real sequence, the list reporting visibility as soon
    // as it mounts.
    setSession(WIFI);
    setVisible([2]);
    await settle();

    expect(seen[0]).toBe(2);
  });

  it('puts a requested photo at the very head', async () => {
    seedIndex(5, 4, 3, 2, 1);
    const seen = recordPreviews();

    setSession(WIFI);
    setVisible([4]);
    requestPriority(1);
    await settle();

    expect(seen[0]).toBe(1);
  });
});

describe('when the archive cannot take bytes — no filesystem, or no room', () => {
  it('does not request one at all', async () => {
    // On web the archive is a no-op, so every full request would transfer
    // 250-500 KB and store nothing, then be retried twice more before the
    // photo was parked — spending the very link the engine exists to protect.
    mockArchive.available = false;
    seedIndex(2, 1);

    setSession(WIFI);
    await settle();

    expect(mockCacheThumb).toHaveBeenCalled();
    expect(mockArchivePhoto).not.toHaveBeenCalled();
  });

  it('still serves a photo the viewer asked for, as a preview', async () => {
    mockArchive.available = false;
    seedIndex(2, 1);
    setSession(WIFI);
    requestPriority(1);
    await settle();

    expect(mockCacheThumb.mock.calls.map((call) => call[1])).toContain(1);
    expect(mockArchivePhoto).not.toHaveBeenCalled();
  });
});

describe('the sweep always makes progress', () => {
  it('moves on even when a fetch reports success but changes nothing', async () => {
    // The scan walks the archive with a cursor rather than rescanning from the
    // top. If the cursor only advanced when a photo's level changed, a store
    // that silently kept nothing would pin the queue on one object forever —
    // and the failure mode is a hang, not an error.
    jest.spyOn(photoBytes, 'publish').mockImplementation(() => undefined);
    seedIndex(3, 2, 1);
    const seen = recordPreviews();

    setSession(WIFI);
    await settle();

    expect(new Set(seen)).toEqual(new Set([3, 2, 1]));
  });
});

describe('a photo announced in Bluetooth mode', () => {
  it('is served first when Wi-Fi comes back, and nothing is requested meanwhile', async () => {
    // The announcement path calls requestPriority whatever the transport. In
    // Bluetooth the engine cannot run — the device's HTTP surface is down — so
    // the id has to WAIT rather than be dropped, and be honoured the moment the
    // link can carry it. Losing it here would mean the photo the user just took
    // is the last one to arrive.
    seedIndex(5, 4, 3, 2, 1);
    setSession(BLUETOOTH);
    requestPriority(1);
    await settle();
    expect(mockCacheThumb).not.toHaveBeenCalled();

    const seen = recordPreviews();
    setSession(WIFI);
    await settle();

    expect(seen[0]).toBe(1);
  });
});

describe('never asking twice', () => {
  it('skips photos the phone already holds', async () => {
    seedIndex(3, 2, 1);
    levels.set(3, 'full');
    levels.set(2, 'full');

    setSession(WIFI);
    await settle();

    const previewed = mockCacheThumb.mock.calls.map((call) => call[1]);
    expect(previewed).toEqual([1]);
  });

  it('re-downloads nothing on a resume', async () => {
    seedIndex(2, 1);
    setSession(WIFI);
    await settle();
    const firstPass = mockCacheThumb.mock.calls.length + mockArchivePhoto.mock.calls.length;

    setSession(null);
    setSession(WIFI);
    await settle();

    expect(mockCacheThumb.mock.calls.length + mockArchivePhoto.mock.calls.length).toBe(firstPass);
  });
});

describe('pausing and resuming', () => {
  it('stops when the app is backgrounded and resumes where it was', async () => {
    seedIndex(3, 2, 1);
    setAppActive(false);
    setSession(WIFI);
    await settle();
    expect(mockCacheThumb).not.toHaveBeenCalled();

    setAppActive(true);
    await settle();
    expect(mockCacheThumb).toHaveBeenCalled();
  });

  it('stops on a user pause and reports it', async () => {
    seedIndex(3, 2, 1);
    setUserPaused(true);
    setSession(WIFI);
    await settle();

    expect(getProgress().paused).toBe(true);
    expect(mockCacheThumb).not.toHaveBeenCalled();
  });

  it('goes quiet while something the user asked for is in flight', async () => {
    seedIndex(3, 2, 1);
    const release = hold();
    setSession(WIFI);
    await settle();
    expect(mockCacheThumb).not.toHaveBeenCalled();

    release();
    await settle();
    expect(mockCacheThumb).toHaveBeenCalled();
  });

  it('does NOT stop on wifiState error — the caller keeps runnable true', async () => {
    // One failed /health probe is usually a blip; tearing the queue down would
    // discard every byte in flight. The hook keeps `runnable` true for 'error',
    // and the engine simply carries on.
    seedIndex(2, 1);
    setSession({ ...WIFI, runnable: true });
    await settle();
    expect(mockCacheThumb).toHaveBeenCalled();
  });
});

describe('failures', () => {
  it('parks a photo that keeps failing and carries on', async () => {
    seedIndex(3, 2, 1);
    mockCacheThumb.mockImplementation(async (_d: string, id: number) => {
      if (id === 3) {
        throw new Error('device said no');
      }
      return { uri: `file:///${id}`, level: 'preview' };
    });

    setSession(WIFI);
    await settle();

    expect(levels.get(2)).toBe(SYNC_FULL_PHOTOS ? 'full' : 'thumb');
    expect(levels.get(3)).toBeUndefined();
  });

  it('never leaves a request in flight after it settles', async () => {
    seedIndex(1);
    mockCacheThumb.mockRejectedValue(new Error('boom'));
    setSession(WIFI);
    await settle();
    expect(getProgress().syncing).toBe(false);
  });
});

describe('the readout', () => {
  it('counts what the phone holds, not what was requested', async () => {
    seedIndex(3, 2, 1);
    setSession(WIFI);
    await settle();

    expect(getProgress().total).toBe(3);
    expect(getProgress().withThumb).toBe(3);
  });

  it('notifies only when a rendered field changes', async () => {
    seedIndex(1);
    const listener = jest.fn();
    subscribeProgress(listener);

    setSession(WIFI);
    await settle();
    const afterFirst = listener.mock.calls.length;

    // Nothing left to do: another kick must not re-notify.
    setVisible([1]);
    await settle();
    expect(listener.mock.calls.length).toBe(afterFirst);
  });
});

describe('forceSync', () => {
  it('re-runs the index phase', async () => {
    seedIndex(1);
    setSession(WIFI);
    await settle();
    const before = mockFetchPhotoIndex.mock.calls.length;

    forceSync();
    await settle();

    expect(mockFetchPhotoIndex.mock.calls.length).toBeGreaterThan(before);
  });
});

describe('index paging', () => {
  it('walks backwards until the device stops advancing the cursor', async () => {
    usePhotoIndexStore.setState({ byDevice: {} });
    mockFetchPhotoIndex
      .mockResolvedValueOnce({ latest: 4, photos: photos(4, 3) })
      .mockResolvedValueOnce({ latest: 4, photos: photos(2, 1) })
      .mockResolvedValue({ latest: 4, photos: [] });

    setSession(WIFI);
    await settle();

    expect(mockFetchPhotoIndex.mock.calls[1]?.[1]).toEqual({ before: 3, limit: 200 });
    expect(getProgress().total).toBe(4);
  });
});
