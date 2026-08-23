import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { makeDevice } from '@/__tests__/test-support';
import { PHOTO_CAPTURE_TIMEOUT_MS } from '@/constants/ble';
import { PHOTO_THUMB_TIMEOUT_MS } from '@/constants/photos';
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

/**
 * `LOAD_FULL_PHOTO` ships defaulted OFF, but the full-resolution leg is live,
 * contract-required code — so its behaviour has to stay asserted. A getter
 * rather than a fixed value: the screen reads the flag on every render, so
 * flipping `mockFlags` mid-suite switches modes without re-requiring modules.
 * Defaults to the real shipped value so anything that does not opt in
 * exercises what users actually get.
 */
const mockFlags = { loadFullPhoto: false };
jest.mock('@/constants/photos', () => {
  const actual = jest.requireActual('@/constants/photos');
  // `defineProperty` rather than a getter inside the object literal: the
  // spread would INVOKE the getter while building the module object, which
  // happens on the first import — before `mockFlags` has been initialised.
  return Object.defineProperty({ ...actual }, 'LOAD_FULL_PHOTO', {
    get: () => mockFlags.loadFullPhoto,
    enumerable: true,
  });
});

/** Force the full-resolution leg on for one test. */
function withFullPhoto() {
  mockFlags.loadFullPhoto = true;
}

const mockGetCachedThumb = jest.fn();
const mockCacheThumb = jest.fn();
const mockPurgeDeviceThumbs = jest.fn();
jest.mock('@/utils/photo-cache', () => ({
  __esModule: true,
  getCachedThumb: (...args: unknown[]) => mockGetCachedThumb(...args),
  cacheThumb: (...args: unknown[]) => mockCacheThumb(...args),
  purgeDeviceThumbs: (...args: unknown[]) => mockPurgeDeviceThumbs(...args),
}));

// `Image.prefetch` does not exist on the jest react-native mock, where Image is
// a host string — which is exactly why the call lives in its own module.
const mockSeedImageCache = jest.fn();
jest.mock('@/utils/image-prefetch', () => ({
  __esModule: true,
  seedImageCache: (...args: unknown[]) => mockSeedImageCache(...args),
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
    currentTransport: 'wifi_sta',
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
    mockPostCapture.mockReset();
    mockSetLatestPhotoId.mockClear();
    mockPhotoHandlers = null;
    mockPanelDevice = { ...mockBaseDevice };
    Object.keys(mockLatestByDeviceId).forEach((k) => delete mockLatestByDeviceId[k]);
    mockFlags.loadFullPhoto = false;
    mockGetCachedThumb.mockReset().mockReturnValue(null);
    mockCacheThumb.mockReset().mockResolvedValue(null);
    mockPurgeDeviceThumbs.mockClear();
    mockSeedImageCache.mockClear();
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
  });

  /**
   * Two-tier preview: a small `?size=preview` layer shown immediately, with
   * the full-resolution photo revealed over it once it lands.
   */
  describe('two-tier preview', () => {
    const THUMB_URL = 'http://192.168.4.1/photos/7?size=preview';
    const FULL_URL = 'http://192.168.4.1/photos/7';

    /** Every mounted <Image>, in tree order: thumb first, full second. */
    function images() {
      return screen.UNSAFE_root.findAll((n) => String(n.type) === 'Image');
    }
    function uris() {
      return images().map((n) => (n.props as { source: { uri: string } }).source.uri);
    }

    function renderWithPhoto() {
      mockPanelDevice = makeHighDevice();
      mockLatestByDeviceId[mockPanelDevice.id] = 7;
      render(<PhotosScreen />);
    }

    async function settle() {
      await act(async () => {
        await Promise.resolve();
      });
    }

    /** Fire a load-lifecycle event on one layer and let React flush. */
    async function fireOn(layer: number, event: 'load' | 'error' | 'loadStart') {
      await act(async () => {
        fireEvent(images()[layer], event);
      });
    }

    /**
     * Render with a cached-miss thumb that resolves to `level`, then walk the
     * thumb layer to `outcome`. Returns with the full layer mounted (unless
     * the device substituted the full photo, in which case there isn't one).
     */
    async function thumbArrives(level: 'preview' | 'full' | 'unknown', uri = 'file:///t.jpg') {
      mockCacheThumb.mockResolvedValue({ uri, level });
      renderWithPhoto();
      await settle();
      await fireOn(0, 'load');
    }

    it('renders a cached thumb with no network request at all', async () => {
      mockGetCachedThumb.mockReturnValue({ uri: 'file:///cache/dev-7.jpg', level: 'preview' });
      renderWithPhoto();
      await settle();

      expect(uris()).toContain('file:///cache/dev-7.jpg');
      expect(mockCacheThumb).not.toHaveBeenCalled();
    });

    it('requests the preview level on a cache miss and renders the file it wrote', async () => {
      mockCacheThumb.mockResolvedValue({ uri: 'file:///cache/dev-7.jpg', level: 'preview' });
      renderWithPhoto();
      await settle();

      expect(mockCacheThumb).toHaveBeenCalledTimes(1);
      expect(mockCacheThumb.mock.calls[0][2]).toBe(THUMB_URL);
      expect(uris()).toContain('file:///cache/dev-7.jpg');
    });

    it('falls back to the network URL when the cache fails, with no error shown', async () => {
      mockCacheThumb.mockResolvedValue(null);
      renderWithPhoto();
      await settle();

      expect(uris()).toContain(THUMB_URL);
      expect(screen.queryByText('photos.loadFailed')).toBeNull();
    });

    it('mounts the full layer only after the thumb settles, and keeps the thumb', async () => {
      withFullPhoto();
      mockCacheThumb.mockResolvedValue({ uri: 'file:///t.jpg', level: 'preview' });
      renderWithPhoto();
      await settle();

      // Thumb alone until its load resolves — the full leg must not race it
      // onto a server that serves one connection at a time.
      expect(uris()).toEqual(['file:///t.jpg']);

      await fireOn(0, 'load');
      expect(uris()).toEqual(['file:///t.jpg', FULL_URL]);
    });

    it('shows the full photo without unmounting the thumb underneath', async () => {
      withFullPhoto();
      await thumbArrives('preview');
      await fireOn(1, 'load');

      // Both layers still mounted: dropping the bottom one at the swap is the
      // classic blank-frame bug.
      expect(uris()).toEqual(['file:///t.jpg', FULL_URL]);
      expect(screen.getByLabelText('photos.previewLabel')).toBeTruthy();
      expect(screen.queryByText('photos.loadFailed')).toBeNull();
      expect(screen.queryByLabelText('photos.loadingFull')).toBeNull();
    });

    it('KEEPS the preview on screen when the full photo fails', async () => {
      withFullPhoto();
      // The acceptance criterion this whole feature turns on: a visible
      // picture is never replaced by an error message.
      await thumbArrives('preview');
      await fireOn(1, 'error');

      expect(uris()).toContain('file:///t.jpg');
      expect(screen.queryByText('photos.loadFailed')).toBeNull();
      // Its own label, not `photos.retry`: this marker is the only thing that
      // tells "preview up, full photo failed" from "full photo up" for an E2E
      // runner, since both render nothing but an image.
      expect(screen.getByLabelText('photos.retryFullPhoto')).toBeTruthy();
    });

    it('surfaces an error only when BOTH levels fail', async () => {
      withFullPhoto();
      mockCacheThumb.mockResolvedValue(null);
      renderWithPhoto();
      await settle();
      await fireOn(0, 'error');
      await fireOn(1, 'error');

      expect(screen.getByText('photos.loadFailed')).toBeTruthy();
      expect(screen.getByLabelText('photos.retry')).toBeTruthy();
    });

    it('promotes to the full leg silently when the thumb fails', async () => {
      withFullPhoto();
      mockCacheThumb.mockResolvedValue(null);
      renderWithPhoto();
      await settle();
      await fireOn(0, 'error');

      expect(uris()).toContain(FULL_URL);
      expect(screen.queryByText('photos.loadFailed')).toBeNull();
    });

    it('suppresses the second request when the device served the full photo', async () => {
      withFullPhoto();
      // X-Photo-Size: full — old firmware, or a preview it could not produce.
      // The bytes on screen ARE the full photo; fetching again would put two
      // 250-500 KB streams on a single-connection server.
      await thumbArrives('full', THUMB_URL);

      expect(uris()).toEqual([THUMB_URL]);
      expect(uris()).not.toContain(FULL_URL);
      expect(screen.getByLabelText('photos.previewLabel')).toBeTruthy();
    });

    it('still runs the full leg when the served level is unknown', async () => {
      withFullPhoto();
      // The header-blind path. Collapsing 'unknown' to 'full' here would pin
      // the app at preview resolution forever.
      await thumbArrives('unknown', THUMB_URL);

      expect(uris()).toEqual([THUMB_URL, FULL_URL]);
    });

    it('keeps every load handler identity-stable across the thumb resolving', async () => {
      withFullPhoto();
      // THE regression guard. react-native-web keeps onLoadStart/onLoad/
      // onError in the deps of its internal load effect, and that effect
      // aborts the in-flight request when it re-runs. A full-layer handler
      // whose identity changed when the thumb finished would restart a
      // half-downloaded 250-500 KB photo — silently, with no failing test
      // anywhere else.
      mockCacheThumb.mockResolvedValue({ uri: 'file:///t.jpg', level: 'preview' });
      mockPanelDevice = makeHighDevice();
      mockLatestByDeviceId[mockPanelDevice.id] = 7;
      const { rerender } = render(<PhotosScreen />);
      await settle();
      await act(async () => {
        fireEvent(images()[0], 'load');
      });

      type Handlers = { onLoad: unknown; onError: unknown; onLoadStart: unknown };
      const before = images()[1].props as Handlers;
      // The realistic churn: `updateDevice` rebuilds the Device object on
      // every patch (a TRANSPORT: token, an HTTP status sync, a retry tick),
      // so the screen re-renders constantly with the same photo on screen.
      await act(async () => {
        mockPanelDevice = makeHighDevice();
        rerender(<PhotosScreen />);
      });
      const after = images()[1].props as Handlers;

      expect(Object.is(before.onLoad, after.onLoad)).toBe(true);
      expect(Object.is(before.onError, after.onError)).toBe(true);
      expect(Object.is(before.onLoadStart, after.onLoadStart)).toBe(true);
    });

    it('seeds the platform image cache once per thumb', async () => {
      await thumbArrives('preview');
      await fireOn(0, 'load');

      expect(mockSeedImageCache).toHaveBeenCalledTimes(1);
      expect(mockSeedImageCache).toHaveBeenCalledWith('file:///t.jpg');
    });

    it('does not touch the network when the device is not reachable', async () => {
      mockPanelDevice = makeHighDevice({ wifiState: 'disconnected', ip: undefined });
      mockLatestByDeviceId[mockPanelDevice.id] = 7;
      render(<PhotosScreen />);
      await settle();

      expect(screen.getAllByText('photos.waitingForWifi').length).toBeGreaterThan(0);
      expect(mockCacheThumb).not.toHaveBeenCalled();
      expect(images()).toHaveLength(0);
    });

    it('gives up on the thumb after PHOTO_THUMB_TIMEOUT_MS and moves on', async () => {
      withFullPhoto();
      mockCacheThumb.mockResolvedValue(null);
      renderWithPhoto();
      await settle();
      await fireOn(0, 'loadStart');
      await act(async () => {
        jest.advanceTimersByTime(PHOTO_THUMB_TIMEOUT_MS + 1);
      });

      expect(uris()).toContain(FULL_URL);
      expect(screen.queryByText('photos.loadFailed')).toBeNull();
    });
    /**
     * The shipped default. `LOAD_FULL_PHOTO` is off, so no second leg ever
     * runs and `full` stays `'idle'` forever — which makes a settled thumb the
     * TERMINAL state. Get this wrong and the card strands: a loaded thumb sits
     * under a permanent "loading the full photo" badge, and a failed thumb
     * spins forever waiting for a leg that will never report.
     */
    describe('with LOAD_FULL_PHOTO off (the shipped default)', () => {
      it('never requests the full-resolution photo', async () => {
        await thumbArrives('preview');

        expect(uris()).toEqual(['file:///t.jpg']);
        expect(uris()).not.toContain(FULL_URL);
        // Only the preview level was ever asked for.
        expect(mockCacheThumb.mock.calls[0][2]).toBe(THUMB_URL);
      });

      it('treats a settled thumb as the finished state, not a loading one', async () => {
        await thumbArrives('preview');

        // The photo is labelled and no progress affordance is left behind.
        expect(screen.getByLabelText('photos.previewLabel')).toBeTruthy();
        expect(screen.queryByLabelText('photos.loadingFull')).toBeNull();
        expect(screen.queryByLabelText('photos.retryFullPhoto')).toBeNull();
        expect(screen.queryByText('photos.loadFailed')).toBeNull();
      });

      it('surfaces an error when the thumb fails, rather than spinning forever', async () => {
        // With no second leg to wait on, a failed thumb is the end of the
        // road. The old condition required `full === 'failed'`, which can
        // never happen while the switch is off.
        mockCacheThumb.mockResolvedValue(null);
        renderWithPhoto();
        await settle();
        await fireOn(0, 'error');

        expect(screen.getByText('photos.loadFailed')).toBeTruthy();
        expect(screen.getByLabelText('photos.retry')).toBeTruthy();
      });

      it('still displays full-resolution bytes the device substituted', async () => {
        // `X-Photo-Size: full` handling is independent of the switch: whatever
        // the device sent for the preview request is simply displayed.
        await thumbArrives('full', THUMB_URL);

        expect(uris()).toEqual([THUMB_URL]);
        expect(screen.getByLabelText('photos.previewLabel')).toBeTruthy();
      });

      it('still serves a cached thumb with no network request', async () => {
        // The disk cache is untouched by the switch.
        mockGetCachedThumb.mockReturnValue({ uri: 'file:///cache/x.jpg', level: 'preview' });
        renderWithPhoto();
        await settle();

        expect(uris()).toEqual(['file:///cache/x.jpg']);
        expect(mockCacheThumb).not.toHaveBeenCalled();
      });
    });
  });
});
