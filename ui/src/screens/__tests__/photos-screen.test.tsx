import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import {
  expectSoftApManualFallback,
  makeDevice,
  requestSoftApRejoinMock,
} from '@/__tests__/test-support';
import { PHOTO_CAPTURE_TIMEOUT_MS } from '@/constants/ble';
import type { Device } from '@/types/device';

import PhotosScreen from '@/screens/PhotosScreen';

const mockCapturePhoto = jest.fn().mockResolvedValue(undefined);
const mockSubscribePhotoEvents = jest.fn();
let mockPhotoHandlers: { onPhoto: (id: number) => void; onFailed: () => void } | null = null;

jest.mock('@/services/ble', () => ({
  __esModule: true,
  capturePhoto: (...args: unknown[]) => mockCapturePhoto(...args),
  subscribePhotoEvents: (
    deviceId: string,
    handlers: { onPhoto: (id: number) => void; onFailed: () => void },
  ) => {
    mockPhotoHandlers = handlers;
    return mockSubscribePhotoEvents(deviceId, handlers);
  },
}));

const mockPostCapture = jest.fn();
jest.mock('@/services/http', () => ({
  __esModule: true,
  postCapture: (...args: unknown[]) => mockPostCapture(...args),
}));

// Shared stubs — see `@/__tests__/test-support` for why they are not inline.
// require(), not import: babel-plugin-jest-hoist moves jest.mock() above every
// import in the file, so a factory may only reference `mock*`-prefixed
// bindings or call require() directly — an imported helper name would hit
// "Invalid variable access" at hoist time.
jest.mock('@/contexts/LocaleContext', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/__tests__/test-support').localeContextMock(),
);
jest.mock(
  '@/hooks/use-theme-tokens',
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  () => require('@/__tests__/test-support').themeTokensMock(),
);

// Bluetooth mode (default: a BLE-added device with no explicit `connectionMode` — the
// migration default resolves 'bluetooth'): capture goes over BLE, preview is
// structurally impossible whatever the Wi-Fi fields say.
const mockBaseDevice: Device = makeDevice({ wifiState: 'connected', ip: '192.168.1.42' });

/**
 * Wi-Fi mode: HTTP-only. `btState: 'disconnected'` is the POINT — the
 * firmware tears BLE down on every Wi-Fi bring-up (exclusivity invariant), so
 * a Wi-Fi-mode device with no BLE must still capture and preview over HTTP.
 */
function makeHighDevice(overrides: Partial<Device> = {}): Device {
  return makeDevice({
    connectionMode: 'wifi_network',
    currentTransport: 'wifi_ap',
    ip: '192.168.4.1',
    wifiState: 'connected',
    btState: 'disconnected',
    ...overrides,
  });
}

let mockPanelDevice: Device | null = mockBaseDevice;
jest.mock('@/contexts/DevicesContext', () => ({
  useDevicesPanel: () => ({
    devices: mockPanelDevice ? [mockPanelDevice] : [],
    selectedDevice: mockPanelDevice,
    openDevices: jest.fn(),
  }),
}));

const mockLatestByDeviceId: Record<string, number> = {};
const mockSetLatestPhotoId = jest.fn();
jest.mock('@/stores/photos-store', () => ({
  usePhotosStore: (
    selector: (state: {
      latestByDeviceId: Record<string, number>;
      setLatestPhotoId: jest.Mock;
    }) => unknown,
  ) => selector({ latestByDeviceId: mockLatestByDeviceId, setLatestPhotoId: mockSetLatestPhotoId }),
  selectLatestPhotoId: (state: { latestByDeviceId: Record<string, number> }, deviceId: string) =>
    state.latestByDeviceId[deviceId],
}));

jest.mock('@/components/AppBar', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- see the require() note above
  const { Text } = require('react-native');
  return {
    __esModule: true,
    default: ({ title }: { title: string }) => <Text>{title}</Text>,
  };
});

jest.mock('@/components/M3Card', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- see the require() note above
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: ({ children }: { children: React.ReactNode }) => <View>{children}</View>,
  };
});

jest.mock(
  '@/hooks/useSoftApJoin',
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- see the require() note above
  () => require('@/__tests__/test-support').useSoftApJoinMock(),
);

jest.mock('react-native-paper', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- see the require() note above
  const ReactNative = require('react-native');
  return {
    Text: ReactNative.Text,
    Button: ({
      children,
      onPress,
      disabled,
      accessibilityLabel,
    }: {
      children: React.ReactNode;
      onPress?: () => void;
      disabled?: boolean;
      accessibilityLabel?: string;
    }) => (
      <ReactNative.Pressable
        accessibilityLabel={accessibilityLabel}
        disabled={disabled}
        onPress={onPress}
      >
        <ReactNative.Text>{children}</ReactNative.Text>
      </ReactNative.Pressable>
    ),
  };
});

/** Press Capture and flush the promise chain the press started. */
async function pressCapture(): Promise<void> {
  await act(async () => {
    fireEvent.press(screen.getByLabelText('photos.capture'));
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('PhotosScreen', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockCapturePhoto.mockClear();
    mockSubscribePhotoEvents.mockReset();
    mockSubscribePhotoEvents.mockReturnValue({
      remove: jest.fn(),
      ready: Promise.resolve(),
    });
    requestSoftApRejoinMock.mockClear();
    mockPostCapture.mockReset();
    mockSetLatestPhotoId.mockClear();
    mockPhotoHandlers = null;
    mockPanelDevice = { ...mockBaseDevice };
    Object.keys(mockLatestByDeviceId).forEach((k) => delete mockLatestByDeviceId[k]);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('Bluetooth mode — BLE capture', () => {
    it('tapping capture calls ble.capturePhoto and disables the control', async () => {
      render(<PhotosScreen />);
      await pressCapture();
      expect(mockCapturePhoto).toHaveBeenCalledWith('device-1');
      expect(mockPostCapture).not.toHaveBeenCalled();
      expect(screen.getByText('photos.capturing')).toBeTruthy();
    });

    it('onPhoto re-enables the control', async () => {
      render(<PhotosScreen />);
      await pressCapture();
      await act(async () => {
        mockPhotoHandlers?.onPhoto(42);
      });
      expect(screen.getByLabelText('photos.capture')).toBeTruthy();
    });

    it('timeout expiry shows captureFailed and re-enables the control', async () => {
      render(<PhotosScreen />);
      await pressCapture();
      await act(async () => {
        jest.advanceTimersByTime(PHOTO_CAPTURE_TIMEOUT_MS);
      });
      expect(screen.getByText('photos.captureFailed')).toBeTruthy();
      expect(screen.getByLabelText('photos.capture')).toBeTruthy();
    });

    it('survives a Device object identity change mid-capture', async () => {
      // `updateDevice` rebuilds the Device object on every patch, so a
      // TRANSPORT:/PREF: token arriving during a capture used to re-run the
      // subscription effect. Its cleanup cleared the capture timer without
      // re-arming it, stranding capturingRef true: the spinner stayed up
      // forever and the Capture button never came back.
      const { rerender } = render(<PhotosScreen />);
      await pressCapture();
      expect(screen.getByText('photos.capturing')).toBeTruthy();

      // Same device, brand-new object identity — exactly what updateDevice does.
      mockPanelDevice = { ...mockBaseDevice, ssid: 'home-net' };
      await act(async () => {
        rerender(<PhotosScreen />);
      });

      // The pending capture is still pending, and the timeout still fires.
      expect(screen.getByText('photos.capturing')).toBeTruthy();
      await act(async () => {
        jest.advanceTimersByTime(PHOTO_CAPTURE_TIMEOUT_MS);
      });
      expect(screen.getByText('photos.captureFailed')).toBeTruthy();
      expect(screen.getByLabelText('photos.capture')).toBeTruthy();
    });

    it('resubscribes and drops a pending capture when the selected device changes', async () => {
      const { rerender } = render(<PhotosScreen />);
      await pressCapture();
      expect(screen.getByText('photos.capturing')).toBeTruthy();

      mockPanelDevice = { ...mockBaseDevice, id: 'device-2' };
      await act(async () => {
        rerender(<PhotosScreen />);
      });

      expect(mockSubscribePhotoEvents).toHaveBeenLastCalledWith('device-2', expect.anything());
      expect(screen.getByLabelText('photos.capture')).toBeTruthy();
    });

    it('shows needsBle as the capture hint when BLE is down', () => {
      mockPanelDevice = { ...mockBaseDevice, btState: 'disconnected' };
      render(<PhotosScreen />);
      expect(screen.getByLabelText('photos.capture').props.disabled).toBe(true);
      expect(screen.getByText('photos.needsBle')).toBeTruthy();
    });

    it('renders the capture button and NOTHING from the preview card', () => {
      // Bluetooth mode can capture and nothing else, so the screen is that one action —
      // no preview card standing there explaining what Bluetooth mode cannot do. Whatever
      // the Wi-Fi fields say (this Bluetooth-mode device even has an ip and a green
      // wifiState), and whether or not a photo id is known.
      mockLatestByDeviceId['device-1'] = 42;
      render(<PhotosScreen />);
      expect(screen.getByLabelText('photos.capture')).toBeTruthy();
      for (const key of [
        'photos.empty',
        'photos.waitingForWifi',
        'photos.loading',
        'photos.loadFailed',
        'photos.retry',
      ]) {
        expect(screen.queryByText(key)).toBeNull();
      }
      expect(screen.queryByLabelText('photos.previewLabel')).toBeNull();
    });

    it('shows no preview card either when no photo id is known', () => {
      render(<PhotosScreen />);
      expect(screen.getByLabelText('photos.capture')).toBeTruthy();
      expect(screen.queryByText('photos.empty')).toBeNull();
    });
  });

  describe('Wi-Fi mode — HTTP capture + preview', () => {
    it('captures over HTTP — never BLE — even though BLE is disconnected', async () => {
      mockPanelDevice = makeHighDevice();
      mockPostCapture.mockResolvedValue({ kind: 'captured', id: 7 });
      render(<PhotosScreen />);

      await pressCapture();

      expect(mockPostCapture).toHaveBeenCalledWith(
        'http://192.168.4.1',
        expect.objectContaining({ timeoutMs: expect.any(Number) }),
      );
      expect(mockCapturePhoto).not.toHaveBeenCalled();
      expect(mockSetLatestPhotoId).toHaveBeenCalledWith('device-1', 7);
      expect(screen.queryByText('photos.captureFailed')).toBeNull();
      expect(screen.getByLabelText('photos.capture')).toBeTruthy();
    });

    it('never mounts the BLE photo subscription — the result is the HTTP response', () => {
      // Even with a live BLE link this would be wrong (two racing capture-result
      // deliveries) — and on Wi-Fi there IS no BLE by contract anyway.
      mockPanelDevice = makeHighDevice({ btState: 'connected' });
      render(<PhotosScreen />);
      expect(mockSubscribePhotoEvents).not.toHaveBeenCalled();
    });

    it.each([
      ['in_progress (409)', { kind: 'in_progress' }],
      ['failed (503)', { kind: 'failed' }],
    ])('shows captureFailed on a %s outcome', async (_label, outcome) => {
      mockPanelDevice = makeHighDevice();
      mockPostCapture.mockResolvedValue(outcome);
      render(<PhotosScreen />);

      await pressCapture();

      expect(mockSetLatestPhotoId).not.toHaveBeenCalled();
      expect(screen.getByText('photos.captureFailed')).toBeTruthy();
      expect(screen.getByLabelText('photos.capture')).toBeTruthy();
    });

    it('shows captureFailed when postCapture rejects (network error)', async () => {
      mockPanelDevice = makeHighDevice();
      mockPostCapture.mockRejectedValue(new Error('unreachable'));
      render(<PhotosScreen />);

      await pressCapture();

      expect(screen.getByText('photos.captureFailed')).toBeTruthy();
      expect(screen.getByLabelText('photos.capture')).toBeTruthy();
    });

    it('the BLE 15s capture timer never arms on the HTTP path', async () => {
      // Regression guard: PHOTO_CAPTURE_TIMEOUT_MS / captureTimerRef belong to
      // the async PHOTO:<id> BLE wait, which does not exist on this path —
      // postCapture's own promise is the only thing `onCapture` awaits.
      mockPanelDevice = makeHighDevice();
      let resolveCapture: (outcome: { kind: 'captured'; id: number }) => void = () => undefined;
      mockPostCapture.mockReturnValue(
        new Promise((resolve) => {
          resolveCapture = resolve;
        }),
      );
      render(<PhotosScreen />);

      await act(async () => {
        fireEvent.press(screen.getByLabelText('photos.capture'));
        await Promise.resolve();
      });
      expect(screen.getByText('photos.capturing')).toBeTruthy();

      // Advancing well past the BLE timeout must NOT fail the capture — only
      // the still-pending `postCapture` promise governs it on this path.
      act(() => {
        jest.advanceTimersByTime(PHOTO_CAPTURE_TIMEOUT_MS * 2);
      });
      expect(screen.getByText('photos.capturing')).toBeTruthy();

      await act(async () => {
        resolveCapture({ kind: 'captured', id: 1 });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(screen.queryByText('photos.captureFailed')).toBeNull();
    });

    it('disables capture while unreachable and hints waitingForWifi, not the BLE copy', () => {
      mockPanelDevice = makeHighDevice({ ip: undefined, wifiState: 'disconnected' });
      render(<PhotosScreen />);

      expect(screen.getByLabelText('photos.capture').props.disabled).toBe(true);
      expect(screen.getByText('photos.waitingForWifi')).toBeTruthy();
      expect(screen.queryByText('photos.needsBle')).toBeNull();
    });

    it('shows waitingForWifi in the preview card while unreachable with a known id', () => {
      mockLatestByDeviceId['device-1'] = 42;
      mockPanelDevice = makeHighDevice({ ip: undefined, wifiState: 'disconnected' });
      render(<PhotosScreen />);

      // Twice on purpose: once as the preview state, once as the capture hint.
      expect(screen.getAllByText('photos.waitingForWifi').length).toBeGreaterThan(0);
    });

    it('shows the transient re-join state instead of waitingForWifi', () => {
      // A re-join is the app reattaching to a SoftAP the OS tore down while we
      // were backgrounded. It is transient and self-healing, so it must not
      // read as "waiting on the device" (or worse, as a mode problem).
      mockLatestByDeviceId['device-1'] = 42;
      mockPanelDevice = makeHighDevice({
        ip: undefined,
        wifiState: 'disconnected',
        apJoinState: 'rejoining',
      });
      render(<PhotosScreen />);
      expect(screen.getByText('wifi.rejoiningHotspot')).toBeTruthy();
      // Exactly one occurrence — the capture hint. The preview card shows the
      // re-join notice INSTEAD of the waiting copy (which would read as
      // "nothing is happening"), so the second occurrence is what is missing.
      expect(screen.getAllByText('photos.waitingForWifi')).toHaveLength(1);
    });
  });

  describe('SoftAP manual-fallback banner', () => {
    // `useSoftApJoin` is mounted at AppShell level (`DeviceBleSession`), not from
    // the connection modal, which unmounts the instant the user leaves Settings for
    // Photos. This banner is what makes 'manual'/'unsupported' reachable again
    // once the user is on the Photos screen.
    it.each(['manual', 'unsupported'] as const)(
      'shows the credentials + instructions + retry when apJoinState is %s on wifi_ap',
      (apJoinState) => {
        mockPanelDevice = { ...mockBaseDevice, currentTransport: 'wifi_ap', apJoinState };
        render(<PhotosScreen />);

        expect(screen.getByText('photos.hotspotJoinTitle')).toBeTruthy();
        expectSoftApManualFallback();
      },
    );

    it('wires the retry button to requestSoftApRejoin for this device', () => {
      mockPanelDevice = {
        ...mockBaseDevice,
        currentTransport: 'wifi_ap',
        apJoinState: 'manual',
      };
      render(<PhotosScreen />);

      fireEvent.press(screen.getByLabelText('wifi.joinAutomatically'));
      expect(requestSoftApRejoinMock).toHaveBeenCalledWith('device-1');
    });

    it('stays hidden while the automatic join is still in progress', () => {
      mockPanelDevice = {
        ...mockBaseDevice,
        currentTransport: 'wifi_ap',
        apJoinState: 'joining',
      };
      render(<PhotosScreen />);
      expect(screen.queryByText('photos.hotspotJoinTitle')).toBeNull();
    });

    it('does not show a stale manual/unsupported state once off wifi_ap', () => {
      // `apJoinState` is never cleared by the hook when the device moves off
      // SoftAP — without this gate a device that later switches to `wifi_sta`
      // or `ble` would keep showing "join the hotspot" advice forever.
      mockPanelDevice = {
        ...mockBaseDevice,
        currentTransport: 'wifi_sta',
        apJoinState: 'manual',
      };
      render(<PhotosScreen />);
      expect(screen.queryByText('photos.hotspotJoinTitle')).toBeNull();
    });
  });
});
