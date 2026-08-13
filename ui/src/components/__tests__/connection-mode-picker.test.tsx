import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { makeDevice } from '@/__tests__/test-support';
import type { Device } from '@/types/device';

import ConnectionModePicker from '@/components/ConnectionModePicker';

const mockSwitchToHigh = jest.fn().mockResolvedValue(undefined);
const mockSwitchToLow = jest.fn().mockResolvedValue(undefined);
jest.mock('@/services/transport-switch', () => ({
  __esModule: true,
  switchToWifi: (...args: unknown[]) => mockSwitchToHigh(...args),
  switchToBluetooth: (...args: unknown[]) => mockSwitchToLow(...args),
}));

// Shared stubs — see `@/__tests__/test-support` for why they are not inline.
// require(), not import: babel-plugin-jest-hoist moves jest.mock() above every
// import in the file, so a factory may only reference `mock*`-prefixed
// bindings or call require() directly.
jest.mock('@/contexts/LocaleContext', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/__tests__/test-support').localeContextMock(),
);
jest.mock(
  '@/hooks/use-theme-tokens',
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  () => require('@/__tests__/test-support').themeTokensMock(),
);

const mockUpdateDevice = jest.fn();
jest.mock('@/contexts/DevicesContext', () => ({
  useDevicesPanel: () => ({ updateDevice: mockUpdateDevice }),
}));

jest.mock('react-native-paper', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- see the require() note above
  const ReactNative = require('react-native');
  const Button = (props: {
    children?: React.ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
  }) => (
    <ReactNative.Pressable accessibilityLabel={props.accessibilityLabel} onPress={props.onPress}>
      <ReactNative.Text>{props.children}</ReactNative.Text>
    </ReactNative.Pressable>
  );
  // Types inlined (a `type` alias in the factory body trips the hoist guard).
  const SegmentedButtons = (props: {
    value: string;
    onValueChange: (value: string) => void;
    buttons: {
      value: string;
      label: string;
      disabled?: boolean;
      accessibilityLabel?: string;
    }[];
  }) => (
    <ReactNative.View>
      {/* The optimistic value, made assertable as plain text. */}
      <ReactNative.Text>{`selected:${props.value}`}</ReactNative.Text>
      {props.buttons.map((button) => (
        <ReactNative.Pressable
          key={button.value}
          accessibilityLabel={button.accessibilityLabel}
          disabled={button.disabled}
          onPress={() => {
            // Paper never fires onValueChange for a disabled segment.
            if (!button.disabled) {
              props.onValueChange(button.value);
            }
          }}
        >
          <ReactNative.Text>{button.label}</ReactNative.Text>
        </ReactNative.Pressable>
      ))}
    </ReactNative.View>
  );
  return { Text: ReactNative.Text, Button, SegmentedButtons };
});

/** Bluetooth-mode BLE device (the migration default — no explicit connectionMode). */
function makeLowDevice(overrides: Partial<Device> = {}): Device {
  return makeDevice(overrides);
}

function makeHighDevice(overrides: Partial<Device> = {}): Device {
  return makeDevice({
    connectionMode: 'wifi',
    currentTransport: 'wifi_ap',
    ip: '192.168.4.1',
    wifiState: 'connected',
    btState: 'disconnected',
    ...overrides,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('ConnectionModePicker — rendering', () => {
  it('renders both segments, the hint, and the current mode for a Bluetooth-mode device', () => {
    render(<ConnectionModePicker device={makeLowDevice()} />);

    expect(screen.getByText('settings.connectionModeHint')).toBeTruthy();
    expect(screen.getByLabelText('settings.modeBluetooth')).toBeTruthy();
    expect(screen.getByLabelText('settings.modeWifi')).toBeTruthy();
    expect(screen.getByText('selected:bluetooth')).toBeTruthy();
    expect(screen.queryByText('settings.modeBluetoothUnavailable')).toBeNull();
  });

  it('shows Wi-Fi selected for a Wi-Fi-mode device', () => {
    render(<ConnectionModePicker device={makeHighDevice()} />);
    expect(screen.getByText('selected:wifi')).toBeTruthy();
  });
});

describe('ConnectionModePicker — dispatch', () => {
  it('selecting Wi-Fi dispatches switchToWifi', () => {
    const device = makeLowDevice();
    render(<ConnectionModePicker device={device} />);

    fireEvent.press(screen.getByLabelText('settings.modeWifi'));

    // No `preferHotspot` — the picker is not where the route is chosen. The
    // orchestration defaults to the platform capability, and the connection
    // modal is what offers the alternative after a failure.
    expect(mockSwitchToHigh).toHaveBeenCalledWith(device, { updateDevice: mockUpdateDevice });
    expect(mockSwitchToLow).not.toHaveBeenCalled();
  });

  it('selecting Bluetooth on a Wi-Fi-mode device dispatches switchToBluetooth', () => {
    const device = makeHighDevice();
    render(<ConnectionModePicker device={device} />);

    fireEvent.press(screen.getByLabelText('settings.modeBluetooth'));

    expect(mockSwitchToLow).toHaveBeenCalledWith(device, { updateDevice: mockUpdateDevice });
    expect(mockSwitchToHigh).not.toHaveBeenCalled();
  });

  it('re-selecting the current mode never dispatches a switch', () => {
    render(<ConnectionModePicker device={makeLowDevice()} />);

    fireEvent.press(screen.getByLabelText('settings.modeBluetooth'));

    expect(mockSwitchToLow).not.toHaveBeenCalled();
    expect(mockSwitchToHigh).not.toHaveBeenCalled();
  });
});

describe('ConnectionModePicker — in-flight switch', () => {
  const switchingDevice = () =>
    makeLowDevice({ connectionSwitch: { target: 'wifi', state: 'switching', step: 'bringUp' } });

  it('optimistically shows the TARGET mode, and narrates nothing itself', () => {
    render(<ConnectionModePicker device={switchingDevice()} />);

    // Still a Bluetooth-mode device, but the picker must not snap back mid-flight.
    expect(screen.getByText('selected:wifi')).toBeTruthy();
    // The progress copy belongs to the connection modal now — Settings used to
    // narrate the same transition in three places at once.
    expect(screen.queryByText('settings.modeSwitchingWifi')).toBeNull();
  });

  it('disables both segments while switching — the re-entrancy guard', () => {
    render(<ConnectionModePicker device={switchingDevice()} />);

    fireEvent.press(screen.getByLabelText('settings.modeWifi'));
    fireEvent.press(screen.getByLabelText('settings.modeBluetooth'));

    expect(mockSwitchToHigh).not.toHaveBeenCalled();
    expect(mockSwitchToLow).not.toHaveBeenCalled();
  });

  it('shows the Bluetooth target optimistically for a Bluetooth-bound switch', () => {
    render(
      <ConnectionModePicker
        device={makeHighDevice({
          connectionSwitch: { target: 'bluetooth', state: 'switching', step: 'requesting' },
        })}
      />,
    );
    expect(screen.getByText('selected:bluetooth')).toBeTruthy();
  });
});

describe('ConnectionModePicker — Wi-Fi-added device (no BLE identity)', () => {
  const wifiAdded = () => makeHighDevice({ transport: 'wifi' });

  it('locks Bluetooth with the explanatory hint', () => {
    render(<ConnectionModePicker device={wifiAdded()} />);
    expect(screen.getByText('settings.modeBluetoothUnavailable')).toBeTruthy();
  });

  it('a Bluetooth tap never dispatches', () => {
    render(<ConnectionModePicker device={wifiAdded()} />);
    fireEvent.press(screen.getByLabelText('settings.modeBluetooth'));
    expect(mockSwitchToLow).not.toHaveBeenCalled();
  });
});

describe('ConnectionModePicker — unreachable device (canEdit gate)', () => {
  it('disables both segments when there is no channel to switch over', () => {
    render(
      <ConnectionModePicker
        device={makeLowDevice({ btState: 'disconnected', wifiState: 'disconnected' })}
      />,
    );

    fireEvent.press(screen.getByLabelText('settings.modeWifi'));

    expect(mockSwitchToHigh).not.toHaveBeenCalled();
  });
});
