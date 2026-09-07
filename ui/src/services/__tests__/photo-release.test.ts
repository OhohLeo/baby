import { forgetClaims, releaseCollected, safeUpTo } from '@/services/photo-release';
import { usePhotoIndexStore } from '@/stores/photo-index-store';

/**
 * The most dangerous call in the module: after it, the phone holds the only
 * copy. Every test here is about refusing to claim more than is verifiably on
 * disk, because the cost of over-claiming is a destroyed photograph.
 */
const mockArchived = new Set<number>();
jest.mock('@/utils/photo-archive', () => ({
  __esModule: true,
  listArchivedPhotos: () => [...mockArchived].map((id) => ({ id, bytes: 1, uri: `f/${id}` })),
  purgeDeviceArchive: jest.fn(),
}));

const mockReleasePhotos = jest.fn();
jest.mock('@/services/http', () => ({
  __esModule: true,
  releasePhotos: (...args: unknown[]) => mockReleasePhotos(...args),
}));

jest.mock('@/utils/photo-cache', () => ({ __esModule: true, purgeDeviceThumbs: jest.fn() }));
jest.mock('@/services/photo-bytes', () => ({ __esModule: true, clearDevice: jest.fn() }));

const DEV = 'AA:BB';
const BASE = 'http://192.168.4.1';

function seed(...ids: number[]) {
  usePhotoIndexStore.setState({ byDevice: {} });
  usePhotoIndexStore.getState().mergeIndex(
    DEV,
    ids.map((id) => ({ id, bytes: 1000 })),
    Math.max(...ids),
    1,
  );
}

beforeEach(() => {
  mockArchived.clear();
  mockReleasePhotos.mockReset();
  mockReleasePhotos.mockResolvedValue({ deleted: 1, freed: 1000 });
  forgetClaims();
  usePhotoIndexStore.setState({ byDevice: {} });
});

describe('safeUpTo', () => {
  it('claims nothing when the phone holds nothing', () => {
    seed(3, 2, 1);
    expect(safeUpTo(DEV)).toBe(0);
  });

  it('claims an unbroken run from the oldest photo', () => {
    seed(4, 3, 2, 1);
    mockArchived.add(1);
    mockArchived.add(2);
    expect(safeUpTo(DEV)).toBe(2);
  });

  it('stops at the first gap, however much lies beyond it', () => {
    // The engine collects newest-first, so a suffix is the normal shape — and a
    // suffix can be claimed for nothing: releasing "below the top of what I
    // have" would delete the older photos the phone has NOT collected.
    seed(5, 4, 3, 2, 1);
    mockArchived.add(1);
    mockArchived.add(3);
    mockArchived.add(4);
    mockArchived.add(5);
    expect(safeUpTo(DEV)).toBe(1);
  });

  it('claims nothing at all when only the newest are held', () => {
    seed(5, 4, 3, 2, 1);
    mockArchived.add(4);
    mockArchived.add(5);
    expect(safeUpTo(DEV)).toBe(0);
  });

  it('retreats when a file disappears from disk', () => {
    // An archive cleared between sessions, a write that never completed, the OS
    // reclaiming a directory: the claim must fall back, never stay high.
    seed(3, 2, 1);
    mockArchived.add(1);
    mockArchived.add(2);
    expect(safeUpTo(DEV)).toBe(2);

    mockArchived.delete(2);
    expect(safeUpTo(DEV)).toBe(1);
  });

  it('reads the disk, not the index', () => {
    // The index says the photo exists on the DEVICE. It says nothing about
    // whether this phone holds it, and confusing the two destroys photographs.
    seed(3, 2, 1);
    expect(safeUpTo(DEV)).toBe(0);
  });

  it('is 0 for a device it has never seen', () => {
    expect(safeUpTo('NOPE')).toBe(0);
  });
});

describe('releaseCollected', () => {
  it('claims one past the confirmed id, so that photo is released too', async () => {
    seed(3, 2, 1);
    mockArchived.add(1);
    mockArchived.add(2);

    await expect(releaseCollected(DEV, BASE)).resolves.toBe(3);
    expect(mockReleasePhotos).toHaveBeenCalledWith(BASE, 3, expect.anything());
  });

  it('says nothing when there is nothing to claim', async () => {
    seed(3, 2, 1);
    await expect(releaseCollected(DEV, BASE)).resolves.toBeNull();
    expect(mockReleasePhotos).not.toHaveBeenCalled();
  });

  it('does not repeat a claim that has not moved', async () => {
    seed(3, 2, 1);
    mockArchived.add(1);
    await releaseCollected(DEV, BASE);
    mockReleasePhotos.mockClear();

    await expect(releaseCollected(DEV, BASE)).resolves.toBeNull();
    expect(mockReleasePhotos).not.toHaveBeenCalled();
  });

  it('claims again once more photos are held', async () => {
    seed(3, 2, 1);
    mockArchived.add(1);
    await releaseCollected(DEV, BASE);

    mockArchived.add(2);
    await expect(releaseCollected(DEV, BASE)).resolves.toBe(3);
  });

  it('does not record a claim the device refused', async () => {
    // A device that answered 404, 503, or nothing at all has released nothing.
    // Recording the claim anyway would mean never asking again.
    seed(3, 2, 1);
    mockArchived.add(1);
    mockReleasePhotos.mockResolvedValue(null);

    await expect(releaseCollected(DEV, BASE)).resolves.toBeNull();
    mockReleasePhotos.mockResolvedValue({ deleted: 1, freed: 1 });
    await expect(releaseCollected(DEV, BASE)).resolves.toBe(2);
  });
});
