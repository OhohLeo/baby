import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { PHOTO_CAPTURE_TIMEOUT_MS } from '@/constants/ble';
import type { Device } from '@/types/device';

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

jest.mock('@/contexts/LocaleContext', () => ({
  useLocale: () => ({
    t: (key: string) => key,
    locale: 'en',
    setLocale: jest.fn(),
  }),
}));

jest.mock('@/hooks/use-theme-tokens', () => ({
  useThemeTokens: () => ({
    bg: '#fff',
    onSurface: '#000',
    onSurfaceVar: '#666',
    primary: '#00f',
    error: '#f00',
    surface: '#eee',
  }),
}));

const mockBaseDevice: Device = {
  id: 'device-1',
  name: 'baby',
  short: 'baby',
  type: 'Generic ESP32',
  icon: 'memory',
  transport: 'bluetooth',
  connected: true,
  btState: 'connected',
  wifiState: 'connected',
  ip: '192.168.1.42',
  paired: true,
};

let mockPanelDevice: Device | null = mockBaseDevice;
jest.mock('@/contexts/DevicesContext', () => ({
  useDevicesPanel: () => ({
    devices: mockPanelDevice ? [mockPanelDevice] : [],
    selectedDevice: mockPanelDevice,
    openDevices: jest.fn(),
  }),
}));

const mockLatestByDeviceId: Record<string, number> = {};
jest.mock('@/stores/photos-store', () => ({
  usePhotosStore: (selector: (state: { latestByDeviceId: Record<string, number> }) => unknown) =>
    selector({ latestByDeviceId: mockLatestByDeviceId }),
  selectLatestPhotoId: (state: { latestByDeviceId: Record<string, number> }, deviceId: string) =>
    state.latestByDeviceId[deviceId],
}));

jest.mock('@/components/AppBar', () => {
  const { Text } = require('react-native');
  return {
    __esModule: true,
    default: ({ title }: { title: string }) => <Text>{title}</Text>,
  };
});

jest.mock('@/components/M3Card', () => {
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: ({ children }: { children: React.ReactNode }) => <View>{children}</View>,
  };
});

jest.mock('react-native-paper', () => {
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

import PhotosScreen from '@/screens/PhotosScreen';

describe('PhotosScreen', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockCapturePhoto.mockClear();
    mockSubscribePhotoEvents.mockReset();
    mockSubscribePhotoEvents.mockReturnValue({
      remove: jest.fn(),
      ready: Promise.resolve(),
    });
    mockPhotoHandlers = null;
    mockPanelDevice = { ...mockBaseDevice };
    Object.keys(mockLatestByDeviceId).forEach((k) => delete mockLatestByDeviceId[k]);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('tapping capture calls ble.capturePhoto and disables the control', async () => {
    render(<PhotosScreen />);
    const button = screen.getByLabelText('photos.capture');
    await act(async () => {
      fireEvent.press(button);
      await Promise.resolve();
    });
    expect(mockCapturePhoto).toHaveBeenCalledWith('device-1');
    expect(screen.getByText('photos.capturing')).toBeTruthy();
  });

  it('onPhoto re-enables the control', async () => {
    render(<PhotosScreen />);
    await act(async () => {
      fireEvent.press(screen.getByLabelText('photos.capture'));
      await Promise.resolve();
    });
    await act(async () => {
      mockPhotoHandlers?.onPhoto(42);
    });
    expect(screen.getByLabelText('photos.capture')).toBeTruthy();
  });

  it('timeout expiry shows captureFailed and re-enables the control', async () => {
    render(<PhotosScreen />);
    await act(async () => {
      fireEvent.press(screen.getByLabelText('photos.capture'));
      await Promise.resolve();
    });
    await act(async () => {
      jest.advanceTimersByTime(PHOTO_CAPTURE_TIMEOUT_MS);
    });
    expect(screen.getByText('photos.captureFailed')).toBeTruthy();
    expect(screen.getByLabelText('photos.capture')).toBeTruthy();
  });

  it('shows needsWifi when an id is known but preview is unreachable', () => {
    mockLatestByDeviceId['device-1'] = 42;
    mockPanelDevice = {
      ...mockBaseDevice,
      ip: undefined,
      wifiState: 'disconnected',
    };
    render(<PhotosScreen />);
    expect(screen.getByText('photos.needsWifi')).toBeTruthy();
    expect(screen.getByLabelText('photos.capture')).toBeTruthy();
  });

  it('shows empty when no identifier is known', () => {
    render(<PhotosScreen />);
    expect(screen.getByText('photos.empty')).toBeTruthy();
  });
});
