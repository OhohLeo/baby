import {
  fsState,
  NEVER_ABORTED,
  okPhotoResponse,
  resetPhotoStoreSuite,
  seedFile,
} from '@/__tests__/fs-fake';
import { PHOTO_ARCHIVE_MIN_FREE_BYTES } from '@/constants/photos';
import {
  archivePhoto,
  getArchivedPhoto,
  listArchivedPhotos,
  purgeDeviceArchive,
} from '@/utils/photo-archive';

/**
 * The archive is the preview cache's opposite on every axis that matters, and
 * these are the differences — not the shared choreography, which
 * `photo-cache.test.ts` already covers through the same fake.
 */
const mockFs = fsState;

jest.mock('expo-file-system', () =>
  jest.requireActual('@/__tests__/fs-fake').createExpoFileSystemFake(),
);

const mockFetch = jest.fn();
jest.mock('expo/fetch', () => ({ fetch: (...a: unknown[]) => mockFetch(...a) }));

const DEV = 'AA:BB:CC:DD:EE:FF';
const DIR = 'file:///document/photo-full';
const KEY = `${DIR}/AA_BB_CC_DD_EE_FF-7.jpg`;

beforeEach(() => {
  resetPhotoStoreSuite(mockFetch);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('where the archive lives', () => {
  it('stores under the document directory, not the reclaimable cache', async () => {
    mockFetch.mockResolvedValue(okPhotoResponse('full'));
    await archivePhoto(DEV, 7, 'http://d/photos/7', NEVER_ABORTED);
    expect([...mockFs.files.keys()]).toEqual([KEY]);
  });

  it('keeps devices apart for the same photo id', () => {
    seedFile(`${DIR}/AA_BB_CC_DD_EE_FF-7.jpg`, 'mine', 1);
    expect(getArchivedPhoto('AA:BB:CC:DD:EE:FF', 7)).not.toBeNull();
    expect(getArchivedPhoto('11:22:33:44:55:66', 7)).toBeNull();
  });
});

describe('what the archive accepts', () => {
  it('stores a full photo and reports its size', async () => {
    mockFetch.mockResolvedValue(okPhotoResponse('full', 'ABCDE'));
    const result = await archivePhoto(DEV, 7, 'http://d/photos/7', NEVER_ABORTED);
    expect(result).toEqual({ uri: KEY, bytes: 5 });
  });

  it('reads an absent X-Photo-Size as full, per the contract', async () => {
    mockFetch.mockResolvedValue(okPhotoResponse('', 'ABCDE'));
    const result = await archivePhoto(DEV, 7, 'http://d/photos/7', NEVER_ABORTED);
    expect(result).not.toBeNull();
  });

  it('refuses a preview served under a full request, writing nothing', async () => {
    mockFetch.mockResolvedValue(okPhotoResponse('preview'));
    const result = await archivePhoto(DEV, 7, 'http://d/photos/7', NEVER_ABORTED);
    // Storing it would make every later read believe the full photo is held,
    // and the real one would never be fetched.
    expect(result).toBeNull();
    expect(mockFs.files.size).toBe(0);
  });
});

describe('what the archive refuses to take from the phone', () => {
  it('does not write when free space is below the floor', async () => {
    mockFs.availableDiskSpace = PHOTO_ARCHIVE_MIN_FREE_BYTES - 1;
    mockFetch.mockResolvedValue(okPhotoResponse('full'));
    const result = await archivePhoto(DEV, 7, 'http://d/photos/7', NEVER_ABORTED);
    expect(result).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('writes when free space is exactly at the floor', async () => {
    mockFs.availableDiskSpace = PHOTO_ARCHIVE_MIN_FREE_BYTES;
    mockFetch.mockResolvedValue(okPhotoResponse('full'));
    expect(await archivePhoto(DEV, 7, 'http://d/photos/7', NEVER_ABORTED)).not.toBeNull();
  });

  it('NEVER evicts, however much it holds', async () => {
    // The device deletes its own copy once this store confirms holding a photo,
    // so from that moment the phone holds the only one. Evicting would not be
    // reclaiming a cache, it would be destroying a photograph — silently, and
    // oldest first, which is the worst possible order.
    const big = 'x'.repeat(4096);
    seedFile(`${DIR}/AA_BB_CC_DD_EE_FF-1.jpg`, big, 1_000);
    seedFile(`${DIR}/AA_BB_CC_DD_EE_FF-2.jpg`, big, 2_000);
    mockFetch.mockResolvedValue(okPhotoResponse('full', big));

    await archivePhoto(DEV, 7, 'http://d/photos/7', NEVER_ABORTED);

    expect([...mockFs.files.keys()].sort()).toEqual(
      [`${DIR}/AA_BB_CC_DD_EE_FF-1.jpg`, `${DIR}/AA_BB_CC_DD_EE_FF-2.jpg`, KEY].sort(),
    );
  });
});

describe('listArchivedPhotos', () => {
  it('reports id and size for that device only', () => {
    seedFile(`${DIR}/AA_BB_CC_DD_EE_FF-7.jpg`, 'abc', 1);
    seedFile(`${DIR}/AA_BB_CC_DD_EE_FF-9.jpg`, 'ab', 2);
    seedFile(`${DIR}/11_22-4.jpg`, 'zzzz', 3);
    expect(listArchivedPhotos(DEV).sort((a, b) => a.id - b.id)).toEqual([
      { id: 7, bytes: 3, uri: `${DIR}/AA_BB_CC_DD_EE_FF-7.jpg` },
      { id: 9, bytes: 2, uri: `${DIR}/AA_BB_CC_DD_EE_FF-9.jpg` },
    ]);
  });

  it('ignores .part debris, which is not a complete photo', () => {
    seedFile(`${DIR}/AA_BB_CC_DD_EE_FF-7.jpg.part`, 'half', 1);
    expect(listArchivedPhotos(DEV)).toEqual([]);
  });
});

describe('failure never propagates', () => {
  it('returns null when the directory cannot be created', async () => {
    mockFs.dirExists = false;
    mockFs.failCreate = true;
    mockFetch.mockResolvedValue(okPhotoResponse('full'));
    await expect(archivePhoto(DEV, 7, 'http://d/photos/7', NEVER_ABORTED)).resolves.toBeNull();
  });

  it('returns null and leaves no debris when the request fails', async () => {
    mockFetch.mockRejectedValue(new Error('link dropped'));
    await expect(archivePhoto(DEV, 7, 'http://d/photos/7', NEVER_ABORTED)).resolves.toBeNull();
    expect(mockFs.files.size).toBe(0);
  });

  it('never throws when the directory is gone', () => {
    mockFs.dirExists = false;
    expect(() => purgeDeviceArchive(DEV)).not.toThrow();
    expect(listArchivedPhotos(DEV)).toEqual([]);
  });
});

describe('purgeDeviceArchive', () => {
  it('drops that device only', () => {
    seedFile(`${DIR}/AA_BB_CC_DD_EE_FF-7.jpg`, 'a', 1);
    seedFile(`${DIR}/11_22-4.jpg`, 'b', 2);
    purgeDeviceArchive(DEV);
    expect([...mockFs.files.keys()]).toEqual([`${DIR}/11_22-4.jpg`]);
  });
});
