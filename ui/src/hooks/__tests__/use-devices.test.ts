import { act, renderHook } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { makeDevice } from '@/__tests__/test-support';
import { useDevices } from '@/hooks/use-devices';

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(), setItem: jest.fn().mockResolvedValue(undefined) },
}));

const getItem = AsyncStorage.getItem as jest.Mock;

describe('useDevices — load', () => {
  it('drops a persisted clock state: it was one session’s answer, not a fact', async () => {
    // The whole record is persisted, so a clock read in an earlier session
    // would otherwise come back claiming a time nobody re-checked.
    getItem.mockResolvedValue(
      JSON.stringify([
        makeDevice({ clock: { set: true, utc: 1765625400, utc_offset: 60 } }),
        makeDevice({ id: 'device-2', clock: { set: false } }),
      ]),
    );

    const { result } = renderHook(() => useDevices());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.devices).toHaveLength(2);
    for (const device of result.current.devices) {
      expect(device.clock).toBeUndefined();
    }
  });

  it('keeps a clock patched in by updateDevice for the session', async () => {
    getItem.mockResolvedValue(JSON.stringify([makeDevice()]));
    const { result } = renderHook(() => useDevices());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    act(() => {
      result.current.updateDevice('device-1', { clock: { set: false } });
    });
    expect(result.current.devices[0]?.clock).toEqual({ set: false });

    // A later unrelated patch must not drop it either.
    act(() => {
      result.current.updateDevice('device-1', { short: 'renamed' });
    });
    expect(result.current.devices[0]?.clock).toEqual({ set: false });
  });
});
