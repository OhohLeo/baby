import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { makeDevice } from '@/__tests__/test-support';
import type { Device } from '@/types/device';

import EnergyModePicker from '@/components/EnergyModePicker';

const mockSwitchToHigh = jest.fn().mockResolvedValue(undefined);
const mockSwitchToLow = jest.fn().mockResolvedValue(undefined);
jest.mock('@/services/transport-switch', () => ({
  __esModule: true,
  switchToHigh: (...args: unknown[]) => mockSwitchToHigh(...args),
  switchToLow: (...args: unknown[]) => mockSwitchToLow(...args),
}));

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
  const Portal = ({ children }: { children: React.ReactNode }) => (
    <ReactNative.View>{children}</ReactNative.View>
  );
  const Dialog = ({ visible, children }: { visible: boolean; children: React.ReactNode }) =>
    visible ? <ReactNative.View>{children}</ReactNative.View> : null;
  const DialogTitle = ({ children }: { children: React.ReactNode }) => (
    <ReactNative.Text>{children}</ReactNative.Text>
  );
  const DialogSection = ({ children }: { children: React.ReactNode }) => (
    <ReactNative.View>{children}</ReactNative.View>
  );
  Dialog.Title = DialogTitle;
  Dialog.Content = DialogSection;
  Dialog.Actions = DialogSection;
  return { Text: ReactNative.Text, Button, SegmentedButtons, Portal, Dialog };
});

/** Low-energy BLE device (the migration default — no explicit energyMode). */
function makeLowDevice(overrides: Partial<Device> = {}): Device {
  return makeDevice(overrides);
}

function makeHighDevice(overrides: Partial<Device> = {}): Device {
  return makeDevice({
    energyMode: 'high',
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

describe('EnergyModePicker — rendering', () => {
  it('renders both segments, the hint, and the current mode for a Low device', () => {
    render(<EnergyModePicker device={makeLowDevice()} />);

    expect(screen.getByText('settings.energyModeHint')).toBeTruthy();
    expect(screen.getByLabelText('settings.energyLow')).toBeTruthy();
    expect(screen.getByLabelText('settings.energyHigh')).toBeTruthy();
    expect(screen.getByText('selected:low')).toBeTruthy();
    expect(screen.queryByText('settings.energyLowUnavailable')).toBeNull();
  });

  it('shows High selected for a High device', () => {
    render(<EnergyModePicker device={makeHighDevice()} />);
    expect(screen.getByText('selected:high')).toBeTruthy();
  });
});

describe('EnergyModePicker — dispatch', () => {
  it('selecting High dispatches switchToHigh with the platform hotspot preference', () => {
    const device = makeLowDevice();
    render(<EnergyModePicker device={device} />);

    fireEvent.press(screen.getByLabelText('settings.energyHigh'));

    expect(mockSwitchToHigh).toHaveBeenCalledWith(device, {
      updateDevice: mockUpdateDevice,
      preferHotspot: true,
    });
    expect(mockSwitchToLow).not.toHaveBeenCalled();
  });

  it('selecting Low on a High device dispatches switchToLow', () => {
    const device = makeHighDevice();
    render(<EnergyModePicker device={device} />);

    fireEvent.press(screen.getByLabelText('settings.energyLow'));

    expect(mockSwitchToLow).toHaveBeenCalledWith(device, { updateDevice: mockUpdateDevice });
    expect(mockSwitchToHigh).not.toHaveBeenCalled();
  });

  it('re-selecting the current mode is a no-op', () => {
    render(<EnergyModePicker device={makeLowDevice()} />);

    fireEvent.press(screen.getByLabelText('settings.energyLow'));

    expect(mockSwitchToLow).not.toHaveBeenCalled();
    expect(mockSwitchToHigh).not.toHaveBeenCalled();
  });
});

describe('EnergyModePicker — in-flight switch', () => {
  const switchingDevice = () =>
    makeLowDevice({ energySwitch: { target: 'high', state: 'switching' } });

  it('optimistically shows the TARGET mode with the switching row', () => {
    render(<EnergyModePicker device={switchingDevice()} />);

    // Still a Low device, but the picker must not snap back mid-flight.
    expect(screen.getByText('selected:high')).toBeTruthy();
    expect(screen.getByText('settings.energySwitchingHigh')).toBeTruthy();
  });

  it('disables both segments while switching — the re-entrancy guard', () => {
    render(<EnergyModePicker device={switchingDevice()} />);

    fireEvent.press(screen.getByLabelText('settings.energyHigh'));
    fireEvent.press(screen.getByLabelText('settings.energyLow'));

    expect(mockSwitchToHigh).not.toHaveBeenCalled();
    expect(mockSwitchToLow).not.toHaveBeenCalled();
  });

  it('labels a Low-bound switch with the Low copy', () => {
    render(
      <EnergyModePicker
        device={makeHighDevice({ energySwitch: { target: 'low', state: 'switching' } })}
      />,
    );
    expect(screen.getByText('settings.energySwitchingLow')).toBeTruthy();
  });
});

describe('EnergyModePicker — Wi-Fi-added device (no BLE identity)', () => {
  const wifiAdded = () => makeHighDevice({ transport: 'wifi' });

  it('locks Low with the explanatory hint', () => {
    render(<EnergyModePicker device={wifiAdded()} />);
    expect(screen.getByText('settings.energyLowUnavailable')).toBeTruthy();
  });

  it('a Low tap never dispatches', () => {
    render(<EnergyModePicker device={wifiAdded()} />);
    fireEvent.press(screen.getByLabelText('settings.energyLow'));
    expect(mockSwitchToLow).not.toHaveBeenCalled();
  });
});

describe('EnergyModePicker — unreachable device (canEdit gate)', () => {
  it('disables both segments when there is no channel to switch over', () => {
    render(
      <EnergyModePicker
        device={makeLowDevice({ btState: 'disconnected', wifiState: 'disconnected' })}
      />,
    );

    fireEvent.press(screen.getByLabelText('settings.energyHigh'));

    expect(mockSwitchToHigh).not.toHaveBeenCalled();
  });
});

describe('EnergyModePicker — failed switch surfaces', () => {
  const failedHigh = () => makeLowDevice({ energySwitch: { target: 'high', state: 'failed' } });

  it('a failed High switch on a hotspot-capable platform opens the dialog', () => {
    render(<EnergyModePicker device={failedHigh()} />);

    expect(screen.getByText('settings.hotspotFailedTitle')).toBeTruthy();
    expect(screen.getByText('settings.hotspotFailedBody')).toBeTruthy();
    // The dialog replaces the inline error, not doubles it.
    expect(screen.queryByText('settings.energySwitchFailed')).toBeNull();
  });

  it('dialog: Cancel clears the failure marker', () => {
    const device = failedHigh();
    render(<EnergyModePicker device={device} />);

    fireEvent.press(screen.getByLabelText('common.cancel'));

    expect(mockUpdateDevice).toHaveBeenCalledWith('device-1', { energySwitch: undefined });
    expect(mockSwitchToHigh).not.toHaveBeenCalled();
  });

  it('dialog: Use home Wi-Fi retries over STA', () => {
    const device = failedHigh();
    render(<EnergyModePicker device={device} />);

    fireEvent.press(screen.getByLabelText('settings.useHomeWifi'));

    expect(mockSwitchToHigh).toHaveBeenCalledWith(device, {
      updateDevice: mockUpdateDevice,
      preferHotspot: false,
    });
  });

  it('dialog: Retry hotspot retries the SoftAP path', () => {
    const device = failedHigh();
    render(<EnergyModePicker device={device} />);

    fireEvent.press(screen.getByLabelText('settings.retryHotspot'));

    expect(mockSwitchToHigh).toHaveBeenCalledWith(device, {
      updateDevice: mockUpdateDevice,
      preferHotspot: true,
    });
  });

  it('a failed High switch on an STA-only platform is an inline error, not the dialog', () => {
    mockIsJoinSupported.mockReturnValue(false);
    render(<EnergyModePicker device={failedHigh()} />);

    expect(screen.getByText('settings.energySwitchFailed')).toBeTruthy();
    expect(screen.queryByText('settings.hotspotFailedTitle')).toBeNull();
  });

  it('a failed Low switch is an inline error with an OK dismiss', () => {
    render(
      <EnergyModePicker
        device={makeHighDevice({ energySwitch: { target: 'low', state: 'failed' } })}
      />,
    );

    expect(screen.getByText('settings.energySwitchFailed')).toBeTruthy();
    expect(screen.queryByText('settings.hotspotFailedTitle')).toBeNull();

    fireEvent.press(screen.getByLabelText('common.ok'));
    expect(mockUpdateDevice).toHaveBeenCalledWith('device-1', { energySwitch: undefined });
  });
});
