import { selectLatestPhotoId, usePhotosStore } from '@/stores/photos-store';

const mockMemory = new Map<string, string>();

const mockPurgeDeviceThumbs = jest.fn();
jest.mock('@/utils/photo-cache', () => ({
  __esModule: true,
  purgeDeviceThumbs: (...args: unknown[]) => mockPurgeDeviceThumbs(...args),
}));

jest.mock('@/utils/mmkv', () => ({
  zustandStorage: {
    getItem: (name: string) => mockMemory.get(name) ?? null,
    setItem: (name: string, value: string) => {
      mockMemory.set(name, value);
    },
    removeItem: (name: string) => {
      mockMemory.delete(name);
    },
  },
}));

describe('photos-store', () => {
  beforeEach(() => {
    mockMemory.clear();
    mockPurgeDeviceThumbs.mockClear();
    usePhotosStore.setState({ latestByDeviceId: {} });
  });

  it('sets and overwrites the latest id for a device', () => {
    usePhotosStore.getState().setLatestPhotoId('device-a', 42);
    expect(selectLatestPhotoId(usePhotosStore.getState(), 'device-a')).toBe(42);
    usePhotosStore.getState().setLatestPhotoId('device-a', 43);
    expect(selectLatestPhotoId(usePhotosStore.getState(), 'device-a')).toBe(43);
  });

  it('isolates ids per device', () => {
    usePhotosStore.getState().setLatestPhotoId('device-a', 1);
    usePhotosStore.getState().setLatestPhotoId('device-b', 2);
    expect(selectLatestPhotoId(usePhotosStore.getState(), 'device-a')).toBe(1);
    expect(selectLatestPhotoId(usePhotosStore.getState(), 'device-b')).toBe(2);
    expect(selectLatestPhotoId(usePhotosStore.getState(), 'device-c')).toBeUndefined();
  });

  /**
   * Identifiers are per-photo and never reused, but only WITHIN one device
   * lifetime. Erase NVS or swap the SD card and the counter restarts, so
   * `/photos/0` becomes a different picture and every cached thumb for that
   * device may now be wrong. The counter is monotonic within a lifetime, so an
   * id that does not advance IS the reset signal.
   */
  describe('identifier reset detection', () => {
    const { setLatestPhotoId } = usePhotosStore.getState();

    it('purges the device cache when the counter goes backwards', () => {
      setLatestPhotoId('dev-1', 42);
      mockPurgeDeviceThumbs.mockClear();

      setLatestPhotoId('dev-1', 1);

      expect(mockPurgeDeviceThumbs).toHaveBeenCalledWith('dev-1');
      expect(selectLatestPhotoId(usePhotosStore.getState(), 'dev-1')).toBe(1);
    });

    it('purges on a repeated identifier too', () => {
      // Same id twice cannot happen within a lifetime, so it is also a reset.
      setLatestPhotoId('dev-1', 7);
      mockPurgeDeviceThumbs.mockClear();

      setLatestPhotoId('dev-1', 7);

      expect(mockPurgeDeviceThumbs).toHaveBeenCalledWith('dev-1');
    });

    it('does not purge on the normal advancing case', () => {
      setLatestPhotoId('dev-1', 42);
      mockPurgeDeviceThumbs.mockClear();

      setLatestPhotoId('dev-1', 43);

      expect(mockPurgeDeviceThumbs).not.toHaveBeenCalled();
    });

    it('does not purge the first time a device is seen', () => {
      setLatestPhotoId('brand-new', 0);
      expect(mockPurgeDeviceThumbs).not.toHaveBeenCalled();
    });

    it('leaves other devices alone', () => {
      setLatestPhotoId('dev-1', 42);
      setLatestPhotoId('dev-2', 9);
      mockPurgeDeviceThumbs.mockClear();

      setLatestPhotoId('dev-1', 1);

      expect(mockPurgeDeviceThumbs).toHaveBeenCalledTimes(1);
      expect(mockPurgeDeviceThumbs).toHaveBeenCalledWith('dev-1');
      expect(selectLatestPhotoId(usePhotosStore.getState(), 'dev-2')).toBe(9);
    });
  });
});
