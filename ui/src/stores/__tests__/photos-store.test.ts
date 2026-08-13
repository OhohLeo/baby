import { selectLatestPhotoId, usePhotosStore } from '@/stores/photos-store';

const mockMemory = new Map<string, string>();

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
});
