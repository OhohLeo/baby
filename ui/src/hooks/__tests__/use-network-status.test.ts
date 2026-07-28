import { Platform } from 'react-native';
import { renderHook, act } from '@testing-library/react-native';
import NetInfo from '@react-native-community/netinfo';
import { useNetworkStatus } from '@/hooks/use-network-status';

// `addEventListener` is captured per-test so the suite can drive NetInfo state
// updates the way the real API does. A no-op default keeps the hook from
// throwing when `Platform.OS` is reset between describes.
type NetInfoCb = (state: { type: string }) => void;
let listener: NetInfoCb | undefined;
let unsubFn: jest.Mock | undefined;

jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    addEventListener: jest.fn((cb: NetInfoCb) => {
      listener = cb;
      const unsub = jest.fn(() => {
        listener = undefined;
      });
      unsubFn = unsub;
      return unsub;
    }),
    fetch: jest.fn(async () => ({ type: 'none' })),
  },
  // Named type re-export — type-only, keep a placeholder shape.
  NetInfoStateType: {},
}));

const netinfo = NetInfo as unknown as {
  addEventListener: jest.Mock;
  fetch: jest.Mock;
};

const originalOS = Platform.OS;
const originalConnection = (navigator as Navigator & { connection?: unknown }).connection;

function fireNetInfo(type: string): void {
  act(() => {
    listener?.({ type });
  });
}

describe('useNetworkStatus — native (default react-native platform)', () => {
  beforeEach(() => {
    Platform.OS = 'android';
    netinfo.fetch.mockResolvedValue({ type: 'wifi' });
    listener = undefined;
    unsubFn = undefined;
    netinfo.addEventListener.mockClear();
  });
  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('registers a NetInfo listener on mount', () => {
    renderHook(() => useNetworkStatus());
    expect(netinfo.addEventListener).toHaveBeenCalledTimes(1);
    expect(typeof netinfo.addEventListener.mock.calls[0][0]).toBe('function');
  });

  it('maps wifi → prefersStationMode = true', () => {
    const { result } = renderHook(() => useNetworkStatus());
    fireNetInfo('wifi');
    expect(result.current).toEqual({ kind: 'wifi', prefersStationMode: true });
  });

  it('maps ethernet → prefersStationMode = true', () => {
    const { result } = renderHook(() => useNetworkStatus());
    fireNetInfo('ethernet');
    expect(result.current).toEqual({ kind: 'ethernet', prefersStationMode: true });
  });

  it('maps cellular → prefersStationMode = false', () => {
    const { result } = renderHook(() => useNetworkStatus());
    fireNetInfo('cellular');
    expect(result.current).toEqual({ kind: 'cellular', prefersStationMode: false });
  });

  it('maps none → prefersStationMode = false', () => {
    const { result } = renderHook(() => useNetworkStatus());
    fireNetInfo('none');
    expect(result.current).toEqual({ kind: 'none', prefersStationMode: false });
  });

  it('collapses unknown → none so we never silently pick Station mode', () => {
    const { result } = renderHook(() => useNetworkStatus());
    fireNetInfo('unknown');
    expect(result.current).toEqual({ kind: 'none', prefersStationMode: false });
  });

  it('calls the NetInfo unsubscribe on unmount so re-renders never stack subscriptions', () => {
    const { unmount } = renderHook(() => useNetworkStatus());
    expect(unsubFn).toBeDefined();
    expect(unsubFn).not.toHaveBeenCalled();
    unmount();
    expect(unsubFn).toHaveBeenCalledTimes(1);
  });
});

describe('useNetworkStatus — web (navigator.connection / onLine)', () => {
  let originalOnLine: boolean | undefined;

  beforeEach(() => {
    Platform.OS = 'web';
    originalOnLine = navigator.onLine;
    Object.defineProperty(navigator, 'onLine', {
      value: true,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(navigator, 'connection', {
      value: undefined,
      configurable: true,
      writable: true,
    });
  });
  afterEach(() => {
    Platform.OS = originalOS;
    if (originalOnLine !== undefined) {
      Object.defineProperty(navigator, 'onLine', {
        value: originalOnLine,
        configurable: true,
        writable: true,
      });
    }
    Object.defineProperty(navigator, 'connection', {
      value: originalConnection,
      configurable: true,
      writable: true,
    });
  });

  it('resolves online-but-unknown to wifi (the Station-mode default)', () => {
    const { result } = renderHook(() => useNetworkStatus());
    expect(result.current).toEqual({ kind: 'wifi', prefersStationMode: true });
  });

  it('resolves offline to none (the SoftAP case)', () => {
    Object.defineProperty(navigator, 'onLine', {
      value: false,
      configurable: true,
      writable: true,
    });
    const { result } = renderHook(() => useNetworkStatus());
    expect(result.current).toEqual({ kind: 'none', prefersStationMode: false });
  });

  it('maps effectiveType cellular to cellular (regardless of onLine)', () => {
    Object.defineProperty(navigator, 'connection', {
      value: { effectiveType: '4g' },
      configurable: true,
      writable: true,
    });
    const { result } = renderHook(() => useNetworkStatus());
    expect(result.current).toEqual({ kind: 'cellular', prefersStationMode: false });
  });
});
