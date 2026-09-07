import { clearDevice, getBytes, publish, reconcile, subscribeBytes } from '@/services/photo-bytes';

const mockArchive = new Map<string, string>();
const mockThumbs = new Map<string, string>();

function key(deviceId: string, id: number): string {
  return `${deviceId}:${id}`;
}

/** The `listStored` shape, over whichever map backs a store. `mock`-prefixed so
 *  babel-plugin-jest-hoist lets the factories below close over it. */
const mockListFrom = (map: Map<string, string>, deviceId: string) =>
  [...map.keys()]
    .filter((k) => k.startsWith(`${deviceId}:`))
    .map((k) => ({ id: Number(k.split(':').pop()), bytes: 1, uri: map.get(k)! }));

jest.mock('@/utils/photo-archive', () => ({
  __esModule: true,
  getArchivedPhoto: (deviceId: string, id: number) => {
    const uri = mockArchive.get(`${deviceId}:${id}`);
    return uri === undefined ? null : { uri, bytes: 1 };
  },
  listArchivedPhotos: (deviceId: string) => mockListFrom(mockArchive, deviceId),
}));

jest.mock('@/utils/photo-cache', () => ({
  __esModule: true,
  getCachedThumb: (deviceId: string, id: number) => {
    const uri = mockThumbs.get(`${deviceId}:${id}`);
    return uri === undefined ? null : { uri, level: 'preview' };
  },
  listCachedThumbs: (deviceId: string) => mockListFrom(mockThumbs, deviceId),
}));

const DEV = 'AA:BB';

beforeEach(() => {
  mockArchive.clear();
  mockThumbs.clear();
  clearDevice(DEV);
  clearDevice('OTHER');
});

describe('lazy resolution', () => {
  it('reports index-only when the phone holds nothing', () => {
    expect(getBytes(DEV, 7)).toEqual({ level: 'index' });
  });

  it('returns the SAME object for every unresolved photo', () => {
    // useSyncExternalStore compares by identity: a fresh object per call would
    // make every tile believe it changed on every render.
    expect(getBytes(DEV, 7)).toBe(getBytes(DEV, 8));
  });

  it('finds a preview on disk on the first ask, with no round trip', () => {
    mockThumbs.set(key(DEV, 7), 'file:///t/7.jpg');
    expect(getBytes(DEV, 7)).toEqual({ level: 'thumb', uri: 'file:///t/7.jpg' });
  });

  it('prefers the archive when a photo is held at both levels', () => {
    mockThumbs.set(key(DEV, 7), 'file:///t/7.jpg');
    mockArchive.set(key(DEV, 7), 'file:///f/7.jpg');
    expect(getBytes(DEV, 7)).toEqual({ level: 'full', uri: 'file:///f/7.jpg' });
  });

  it('memoises, so a second ask does not stat again', () => {
    expect(getBytes(DEV, 7)).toEqual({ level: 'index' });
    mockThumbs.set(key(DEV, 7), 'file:///t/7.jpg');
    // Still index-only: the disk changed behind our back, and only `publish`
    // or `reconcile` may say so. This is what keeps rendering off the disk.
    expect(getBytes(DEV, 7)).toEqual({ level: 'index' });
  });
});

describe('subscriptions', () => {
  it('notifies only the photo that changed', () => {
    const seven = jest.fn();
    const eight = jest.fn();
    subscribeBytes(DEV, 7, seven);
    subscribeBytes(DEV, 8, eight);

    publish(DEV, 7, { level: 'thumb', uri: 'file:///t/7.jpg' });

    expect(seven).toHaveBeenCalledTimes(1);
    expect(eight).not.toHaveBeenCalled();
  });

  it('does not notify when nothing actually changed', () => {
    const listener = jest.fn();
    publish(DEV, 7, { level: 'thumb', uri: 'file:///t/7.jpg' });
    subscribeBytes(DEV, 7, listener);
    publish(DEV, 7, { level: 'thumb', uri: 'file:///t/7.jpg' });
    expect(listener).not.toHaveBeenCalled();
  });

  it('stops notifying after unsubscribe', () => {
    const listener = jest.fn();
    const off = subscribeBytes(DEV, 7, listener);
    off();
    publish(DEV, 7, { level: 'thumb', uri: 'file:///t/7.jpg' });
    expect(listener).not.toHaveBeenCalled();
  });

  it('accepts a network url, which is how web works at all', () => {
    // On web the cache stores nothing, so the engine publishes the network URL
    // and the timeline needs no platform branch.
    publish(DEV, 7, { level: 'thumb', uri: 'http://device/photos/7?size=preview' });
    expect(getBytes(DEV, 7)).toEqual({
      level: 'thumb',
      uri: 'http://device/photos/7?size=preview',
    });
  });
});

describe('reconcile', () => {
  it('picks up bytes that arrived without going through publish', () => {
    expect(getBytes(DEV, 7)).toEqual({ level: 'index' });
    mockArchive.set(key(DEV, 7), 'file:///f/7.jpg');
    reconcile(DEV);
    expect(getBytes(DEV, 7)).toEqual({ level: 'full', uri: 'file:///f/7.jpg' });
  });

  it('reports bytes the OS reclaimed, so the queue re-fetches them', () => {
    // The store tells the truth about the disk; not regressing on screen is
    // the tile's job, and the engine must know the photo is gone.
    mockThumbs.set(key(DEV, 7), 'file:///t/7.jpg');
    expect(getBytes(DEV, 7)).toEqual({ level: 'thumb', uri: 'file:///t/7.jpg' });

    mockThumbs.clear();
    reconcile(DEV);
    expect(getBytes(DEV, 7)).toEqual({ level: 'index' });
  });

  it('leaves other devices alone', () => {
    publish('OTHER', 7, { level: 'thumb', uri: 'file:///t/other.jpg' });
    reconcile(DEV);
    expect(getBytes('OTHER', 7)).toEqual({ level: 'thumb', uri: 'file:///t/other.jpg' });
  });
});

describe('clearDevice', () => {
  it('forgets one device and notifies its subscribers', () => {
    const listener = jest.fn();
    publish(DEV, 7, { level: 'thumb', uri: 'file:///t/7.jpg' });
    subscribeBytes(DEV, 7, listener);

    clearDevice(DEV);

    expect(listener).toHaveBeenCalled();
    expect(getBytes(DEV, 7)).toEqual({ level: 'index' });
  });
});
