import React from 'react';
import { Platform } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { makeDevice } from '@/__tests__/test-support';
import type { Device } from '@/types/device';

import ConnectionModePicker from '@/components/ConnectionModePicker';

const mockSwitchToWifiDirect = jest.fn().mockResolvedValue(undefined);
const mockSwitchToWifiNetwork = jest.fn().mockResolvedValue(undefined);
const mockSwitchToBluetooth = jest.fn().mockResolvedValue(undefined);
const mockSwitchToOff = jest.fn().mockResolvedValue(undefined);
jest.mock('@/services/transport-switch', () => ({
  __esModule: true,
  switchToWifiDirect: (...args: unknown[]) => mockSwitchToWifiDirect(...args),
  switchToWifiNetwork: (...args: unknown[]) => mockSwitchToWifiNetwork(...args),
  switchToBluetooth: (...args: unknown[]) => mockSwitchToBluetooth(...args),
  switchToOff: (...args: unknown[]) => mockSwitchToOff(...args),
}));

// Whether this platform can join a hotspot in-app decides whether the direct
// mode is OFFERED at all, so every rendering assertion below depends on it.
const mockIsJoinSupported = jest.fn(() => true);
jest.mock('@/services/network-binding', () => ({
  __esModule: true,
  isLocalNetworkJoinSupported: () => mockIsJoinSupported(),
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

/** On the household network (`wifi_sta`) — the Wi-Fi mode web can also reach. */
function makeNetworkDevice(overrides: Partial<Device> = {}): Device {
  return makeDevice({
    connectionMode: 'wifi_network',
    currentTransport: 'wifi_sta',
    ip: '192.168.1.42',
    wifiState: 'connected',
    btState: 'disconnected',
    ...overrides,
  });
}

/** On the device's own hotspot (`wifi_ap`). */
function makeDirectDevice(overrides: Partial<Device> = {}): Device {
  return makeDevice({
    connectionMode: 'wifi_direct',
    currentTransport: 'wifi_ap',
    ip: '192.168.4.1',
    wifiState: 'connected',
    btState: 'disconnected',
    ...overrides,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockIsJoinSupported.mockReturnValue(true);
});

describe('ConnectionModePicker — rendering', () => {
  it('offers every mode from Bluetooth — both Wi-Fi routes are reachable from there', () => {
    render(<ConnectionModePicker device={makeLowDevice()} />);

    // The caption naming the live mode is the ONLY standing text: the paragraph
    // explaining all four modes is gone, and the hints below appear only when
    // an option is missing.
    expect(screen.getByText('settings.modeBluetooth')).toBeTruthy();
    expect(screen.getByLabelText('settings.modeOff')).toBeTruthy();
    expect(screen.getByLabelText('settings.modeBluetooth')).toBeTruthy();
    expect(screen.getByLabelText('settings.modeWifiDirect')).toBeTruthy();
    expect(screen.getByLabelText('settings.modeWifiNetwork')).toBeTruthy();
    expect(screen.getByText('selected:bluetooth')).toBeTruthy();
    expect(screen.queryByText('settings.modeBluetoothUnavailable')).toBeNull();
    // Nothing is missing, so nothing needs explaining.
    expect(screen.queryByText('settings.modeWifiSwapHint')).toBeNull();
  });

  it('shows the active Wi-Fi mode selected', () => {
    render(<ConnectionModePicker device={makeNetworkDevice()} />);
    expect(screen.getByText('selected:wifi_network')).toBeTruthy();
  });
});

// The rule that keeps the picker honest: a Wi-Fi change is a Bluetooth request,
// and Bluetooth is torn down while Wi-Fi is up, so the OTHER Wi-Fi mode is not
// reachable from here. It is hidden rather than disabled — a disabled control
// would read as "not yet" — and the hint says how to get there.
describe('ConnectionModePicker — the other Wi-Fi mode is unreachable', () => {
  it('hides Direct while on the household network, and explains the absence', () => {
    render(<ConnectionModePicker device={makeNetworkDevice()} />);

    expect(screen.getByLabelText('settings.modeBluetooth')).toBeTruthy();
    expect(screen.getByLabelText('settings.modeWifiNetwork')).toBeTruthy();
    expect(screen.queryByLabelText('settings.modeWifiDirect')).toBeNull();
    expect(screen.getByText('settings.modeWifiSwapHint')).toBeTruthy();
  });

  it('hides Rejoin network while on the device hotspot, and explains the absence', () => {
    render(<ConnectionModePicker device={makeDirectDevice()} />);

    expect(screen.getByLabelText('settings.modeBluetooth')).toBeTruthy();
    expect(screen.getByLabelText('settings.modeWifiDirect')).toBeTruthy();
    expect(screen.queryByLabelText('settings.modeWifiNetwork')).toBeNull();
    expect(screen.getByText('settings.modeWifiSwapHint')).toBeTruthy();
  });
});

describe('ConnectionModePicker — platforms that cannot join a hotspot', () => {
  beforeEach(() => {
    mockIsJoinSupported.mockReturnValue(false);
  });

  it('hides Direct entirely on web/iOS and says why', () => {
    render(<ConnectionModePicker device={makeLowDevice()} />);

    expect(screen.queryByLabelText('settings.modeWifiDirect')).toBeNull();
    expect(screen.getByLabelText('settings.modeWifiNetwork')).toBeTruthy();
    expect(screen.getByText('settings.modeWifiDirectUnavailable')).toBeTruthy();
  });
});

describe('ConnectionModePicker — dispatch', () => {
  it('each Wi-Fi segment dispatches its OWN route — the mode is the choice', () => {
    // There is no `preferHotspot` any more: picking the mode picks the route,
    // rather than the orchestration inferring it from the platform.
    const device = makeLowDevice();
    render(<ConnectionModePicker device={device} />);

    fireEvent.press(screen.getByLabelText('settings.modeWifiDirect'));
    expect(mockSwitchToWifiDirect).toHaveBeenCalledWith(device, { updateDevice: mockUpdateDevice });
    expect(mockSwitchToWifiNetwork).not.toHaveBeenCalled();

    mockSwitchToWifiDirect.mockClear();
    fireEvent.press(screen.getByLabelText('settings.modeWifiNetwork'));
    expect(mockSwitchToWifiNetwork).toHaveBeenCalledWith(device, {
      updateDevice: mockUpdateDevice,
    });
    expect(mockSwitchToWifiDirect).not.toHaveBeenCalled();
  });

  it('selecting Bluetooth on a Wi-Fi-mode device dispatches switchToBluetooth', () => {
    const device = makeNetworkDevice();
    render(<ConnectionModePicker device={device} />);

    fireEvent.press(screen.getByLabelText('settings.modeBluetooth'));

    expect(mockSwitchToBluetooth).toHaveBeenCalledWith(device, { updateDevice: mockUpdateDevice });
    expect(mockSwitchToWifiNetwork).not.toHaveBeenCalled();
  });

  it('re-selecting the current mode never dispatches a switch', () => {
    render(<ConnectionModePicker device={makeLowDevice()} />);

    fireEvent.press(screen.getByLabelText('settings.modeBluetooth'));

    expect(mockSwitchToBluetooth).not.toHaveBeenCalled();
    expect(mockSwitchToWifiDirect).not.toHaveBeenCalled();
    expect(mockSwitchToWifiNetwork).not.toHaveBeenCalled();
  });
});

describe('ConnectionModePicker — in-flight switch', () => {
  const switchingDevice = () =>
    makeLowDevice({
      connectionSwitch: { target: 'wifi_network', state: 'switching', step: 'bringUp' },
    });

  it('optimistically shows the TARGET mode, and narrates nothing itself', () => {
    render(<ConnectionModePicker device={switchingDevice()} />);

    // Still a Bluetooth-mode device, but the picker must not snap back mid-flight.
    expect(screen.getByText('selected:wifi_network')).toBeTruthy();
    // The progress copy belongs to the connection modal now — Settings used to
    // narrate the same transition in three places at once.
    expect(screen.queryByText('settings.modeSwitchingWifi')).toBeNull();
  });

  it('disables every segment while switching — the re-entrancy guard', () => {
    render(<ConnectionModePicker device={switchingDevice()} />);

    fireEvent.press(screen.getByLabelText('settings.modeWifiDirect'));
    fireEvent.press(screen.getByLabelText('settings.modeWifiNetwork'));
    fireEvent.press(screen.getByLabelText('settings.modeBluetooth'));

    expect(mockSwitchToWifiDirect).not.toHaveBeenCalled();
    expect(mockSwitchToWifiNetwork).not.toHaveBeenCalled();
    expect(mockSwitchToBluetooth).not.toHaveBeenCalled();
  });

  it('shows the Bluetooth target optimistically for a Bluetooth-bound switch', () => {
    render(
      <ConnectionModePicker
        device={makeNetworkDevice({
          connectionSwitch: { target: 'bluetooth', state: 'switching', step: 'requesting' },
        })}
      />,
    );
    expect(screen.getByText('selected:bluetooth')).toBeTruthy();
  });
});

describe('ConnectionModePicker — Wi-Fi-added device (no BLE identity)', () => {
  const wifiAdded = () => makeNetworkDevice({ transport: 'wifi' });

  it('locks Bluetooth with the explanatory hint', () => {
    render(<ConnectionModePicker device={wifiAdded()} />);
    expect(screen.getByText('settings.modeBluetoothUnavailable')).toBeTruthy();
  });

  it('a Bluetooth tap never dispatches', () => {
    render(<ConnectionModePicker device={wifiAdded()} />);
    fireEvent.press(screen.getByLabelText('settings.modeBluetooth'));
    expect(mockSwitchToBluetooth).not.toHaveBeenCalled();
  });
});

describe('ConnectionModePicker — web cannot switch Wi-Fi → Bluetooth', () => {
  // Web Bluetooth has no reconnect-by-address, so the switch back to Bluetooth
  // cannot complete in the browser. The segment is disabled with a hint rather
  // than failing after the firmware's 30 s window. Native is unaffected — the
  // dispatch test above proves the switch still fires off web.
  const originalOS = Platform.OS;
  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('disables Bluetooth while on Wi-Fi and explains why', () => {
    Platform.OS = 'web';
    render(<ConnectionModePicker device={makeNetworkDevice()} />);

    expect(screen.getByText('settings.modeBluetoothWebUnavailable')).toBeTruthy();
    // The swap hint's advice ("switch to Bluetooth first") is impossible here,
    // so it is suppressed in favour of the web hint.
    expect(screen.queryByText('settings.modeWifiSwapHint')).toBeNull();
  });

  it('a Bluetooth tap never dispatches the switch on web', () => {
    Platform.OS = 'web';
    render(<ConnectionModePicker device={makeNetworkDevice()} />);

    fireEvent.press(screen.getByLabelText('settings.modeBluetooth'));

    expect(mockSwitchToBluetooth).not.toHaveBeenCalled();
  });

  it('leaves Bluetooth reachable from Wi-Fi on native', () => {
    Platform.OS = 'ios';
    render(<ConnectionModePicker device={makeNetworkDevice()} />);

    expect(screen.queryByText('settings.modeBluetoothWebUnavailable')).toBeNull();
    fireEvent.press(screen.getByLabelText('settings.modeBluetooth'));
    expect(mockSwitchToBluetooth).toHaveBeenCalled();
  });
});

// The follow-up `ble-heartbeat-deep-sleep-status` named: it shipped the SLEEP
// opcode with no user affordance, and this is the affordance.
describe('ConnectionModePicker — no connection (deep sleep)', () => {
  it('is offered from every live mode, because the live radio is what carries the request', () => {
    for (const device of [makeLowDevice(), makeNetworkDevice(), makeDirectDevice()]) {
      const view = render(<ConnectionModePicker device={device} />);
      expect(screen.getByLabelText('settings.modeOff')).toBeTruthy();
      view.unmount();
    }
  });

  it('dispatches switchToOff and nothing else', () => {
    const device = makeLowDevice();
    render(<ConnectionModePicker device={device} />);

    fireEvent.press(screen.getByLabelText('settings.modeOff'));

    expect(mockSwitchToOff).toHaveBeenCalledWith(device, { updateDevice: mockUpdateDevice });
    expect(mockSwitchToBluetooth).not.toHaveBeenCalled();
    expect(mockSwitchToWifiDirect).not.toHaveBeenCalled();
    expect(mockSwitchToWifiNetwork).not.toHaveBeenCalled();
  });

  it('disables everything once the device is asleep — there is no radio left to ask', () => {
    // Waking it belongs to the devices sheet, not to this picker.
    render(
      <ConnectionModePicker
        device={makeLowDevice({
          connectionMode: 'off',
          btState: 'sleeping',
          wifiState: 'disconnected',
        })}
      />,
    );

    expect(screen.getByText('selected:off')).toBeTruthy();
    fireEvent.press(screen.getByLabelText('settings.modeBluetooth'));
    fireEvent.press(screen.getByLabelText('settings.modeWifiNetwork'));

    expect(mockSwitchToBluetooth).not.toHaveBeenCalled();
    expect(mockSwitchToWifiNetwork).not.toHaveBeenCalled();
  });
});

describe('ConnectionModePicker — unreachable device (canEdit gate)', () => {
  it('disables both segments when there is no channel to switch over', () => {
    render(
      <ConnectionModePicker
        device={makeLowDevice({ btState: 'disconnected', wifiState: 'disconnected' })}
      />,
    );

    fireEvent.press(screen.getByLabelText('settings.modeWifiNetwork'));

    expect(mockSwitchToWifiNetwork).not.toHaveBeenCalled();
  });
});
