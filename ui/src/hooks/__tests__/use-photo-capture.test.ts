import { act, renderHook } from '@testing-library/react-native';
import { makeDevice } from '@/__tests__/test-support';
import { postCapture } from '@/services/http';
import { usePhotoCapture } from '@/hooks/use-photo-capture';

// The HTTP capture path hands the device's capture time to the caller, which
// is what lets the library date a photo the user just took on Wi-Fi.

jest.mock('@/services/http', () => ({ __esModule: true, postCapture: jest.fn() }));
jest.mock('@/services/ble', () => ({
  __esModule: true,
  subscribePhotoEvents: jest.fn(() => ({ remove: jest.fn(), ready: Promise.resolve() })),
  capturePhoto: jest.fn(),
}));
jest.mock('@/stores/photos-store', () => ({
  usePhotosStore: (selector: (s: { setLatestPhotoId: jest.Mock }) => unknown) =>
    selector({ setLatestPhotoId: jest.fn() }),
}));

const mockPostCapture = postCapture as jest.Mock;

const WIFI_DEVICE = makeDevice({
  transport: 'wifi',
  connectionMode: 'wifi_network',
  ip: '192.168.1.5',
  wifiState: 'connected',
  btState: 'disconnected',
});

async function captureWith(outcome: unknown): Promise<jest.Mock> {
  mockPostCapture.mockResolvedValueOnce(outcome);
  const onCaptured = jest.fn();
  const { result } = renderHook(() => usePhotoCapture(WIFI_DEVICE, onCaptured));
  await act(async () => {
    await result.current.capture();
  });
  return onCaptured;
}

describe('usePhotoCapture — taken_at plumbing', () => {
  beforeEach(() => jest.clearAllMocks());

  it('forwards takenAt from the capture result', async () => {
    const onCaptured = await captureWith({ kind: 'captured', id: 42, takenAt: 1765622220 });
    expect(onCaptured).toHaveBeenCalledWith('device-1', 42, 1765622220);
  });

  it('forwards undefined when the device could not date the photo', async () => {
    const onCaptured = await captureWith({ kind: 'captured', id: 42 });
    expect(onCaptured).toHaveBeenCalledWith('device-1', 42, undefined);
  });

  it('does not call onCaptured for a failed capture', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const onCaptured = await captureWith({ kind: 'failed' });
    expect(onCaptured).not.toHaveBeenCalled();
  });
});
