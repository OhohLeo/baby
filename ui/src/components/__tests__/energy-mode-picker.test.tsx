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
  it('selecting High dispatches switchToHigh', () => {
    const device = makeLowDevice();
    render(<EnergyModePicker device={device} />);

    fireEvent.press(screen.getByLabelText('settings.energyHigh'));

    // No `preferHotspot` — the picker is not where the route is chosen. The
    // orchestration defaults to the platform capability, and the connection
    // modal is what offers the alternative after a failure.
    expect(mockSwitchToHigh).toHaveBeenCalledWith(device, { updateDevice: mockUpdateDevice });
    expect(mockSwitchToLow).not.toHaveBeenCalled();
  });

  it('selecting Low on a High device dispatches switchToLow', () => {
    const device = makeHighDevice();
    render(<EnergyModePicker device={device} />);

    fireEvent.press(screen.getByLabelText('settings.energyLow'));

    expect(mockSwitchToLow).toHaveBeenCalledWith(device, { updateDevice: mockUpdateDevice });
    expect(mockSwitchToHigh).not.toHaveBeenCalled();
  });

  it('re-selecting the current mode never dispatches a switch', () => {
    render(<EnergyModePicker device={makeLowDevice()} />);

    fireEvent.press(screen.getByLabelText('settings.energyLow'));

    expect(mockSwitchToLow).not.toHaveBeenCalled();
    expect(mockSwitchToHigh).not.toHaveBeenCalled();
  });
});

describe('EnergyModePicker — in-flight switch', () => {
  const switchingDevice = () =>
    makeLowDevice({ energySwitch: { target: 'high', state: 'switching', step: 'bringUp' } });

  it('optimistically shows the TARGET mode, and narrates nothing itself', () => {
    render(<EnergyModePicker device={switchingDevice()} />);

    // Still a Low device, but the picker must not snap back mid-flight.
    expect(screen.getByText('selected:high')).toBeTruthy();
    // The progress copy belongs to the connection modal now — Settings used to
    // narrate the same transition in three places at once.
    expect(screen.queryByText('settings.energySwitchingHigh')).toBeNull();
  });

  it('disables both segments while switching — the re-entrancy guard', () => {
    render(<EnergyModePicker device={switchingDevice()} />);

    fireEvent.press(screen.getByLabelText('settings.energyHigh'));
    fireEvent.press(screen.getByLabelText('settings.energyLow'));

    expect(mockSwitchToHigh).not.toHaveBeenCalled();
    expect(mockSwitchToLow).not.toHaveBeenCalled();
  });

  it('shows the Low target optimistically for a Low-bound switch', () => {
    render(
      <EnergyModePicker
        device={makeHighDevice({
          energySwitch: { target: 'low', state: 'switching', step: 'requesting' },
        })}
      />,
    );
    expect(screen.getByText('selected:low')).toBeTruthy();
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
