import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import {
  expectSoftApManualFallback,
  makeDevice as makeBaseDevice,
  requestSoftApRejoinMock,
} from '@/__tests__/test-support';
import type { Device } from '@/types/device';

import WifiSetup from '@/components/WifiSetup';

type ProvisioningHandlers = {
  onNetworks: (list: string[]) => void;
  onReady: (ip: string) => void;
  onFailed: () => void;
};

const mockScanWifi = jest.fn().mockResolvedValue(undefined);
const mockStartAccessPoint = jest.fn().mockResolvedValue(undefined);
const mockConnectWifi = jest.fn().mockResolvedValue(undefined);
const mockRemove = jest.fn();
let mockHandlers: ProvisioningHandlers | null = null;

jest.mock('@/services/ble', () => ({
  __esModule: true,
  scanWifi: (...args: unknown[]) => mockScanWifi(...args),
  startAccessPoint: (...args: unknown[]) => mockStartAccessPoint(...args),
  connectWifi: (...args: unknown[]) => mockConnectWifi(...args),
  subscribeWifiProvisioning: (_deviceId: string, handlers: ProvisioningHandlers) => {
    mockHandlers = handlers;
    return { ready: Promise.resolve(), remove: mockRemove };
  },
}));

const mockFetchHealth = jest.fn().mockResolvedValue(true);
const mockFetchStatus = jest.fn().mockResolvedValue({
  mode: 'STA',
  current_transport: 'wifi_sta',
  provisioning_strategy: 'rejoin_first',
  storage_free: 1024,
});
jest.mock('@/services/http', () => ({
  __esModule: true,
  fetchHealth: (...args: unknown[]) => mockFetchHealth(...args),
  fetchStatus: (...args: unknown[]) => mockFetchStatus(...args),
}));

// Shared stubs — see `@/__tests__/test-support` for why they are not inline.
// require(), not import: babel-plugin-jest-hoist moves jest.mock() above every
// import in the file, so a factory may only reference `mock*`-prefixed
// bindings or call require() directly — an imported helper name would hit
// "Invalid variable access" at hoist time.
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('@/hooks/useSoftApJoin', () => require('@/__tests__/test-support').useSoftApJoinMock());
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
  // Types are inlined: babel-plugin-jest-hoist treats a `type` alias declared in
  // the factory body as an out-of-scope variable reference and refuses the mock.
  const Button = (props: {
    children?: React.ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
  }) => (
    <ReactNative.Pressable
      accessibilityLabel={props.accessibilityLabel}
      disabled={props.disabled}
      onPress={props.onPress}
    >
      <ReactNative.Text>{props.children}</ReactNative.Text>
    </ReactNative.Pressable>
  );
  const TextInput = ({ accessibilityLabel }: { accessibilityLabel?: string }) => (
    <ReactNative.Text>{accessibilityLabel}</ReactNative.Text>
  );
  // Named consts, not inline arrows on the property: react/display-name cannot
  // infer a name from a member assignment and fails the lint gate.
  const TextInputIcon = () => null;
  TextInput.Icon = TextInputIcon;
  const Menu = ({ anchor, children }: { anchor: React.ReactNode; children: React.ReactNode }) => (
    <ReactNative.View>
      {anchor}
      {children}
    </ReactNative.View>
  );
  const MenuItem = ({ title }: { title: string }) => <ReactNative.Text>{title}</ReactNative.Text>;
  Menu.Item = MenuItem;
  return { Text: ReactNative.Text, Button, TextInput, Menu };
});

const AP_IP = '192.168.4.1';

function makeDevice(overrides: Partial<Device> = {}): Device {
  return makeBaseDevice({ currentTransport: 'idle', ...overrides });
}

/** Settle whatever promise chain the last interaction started. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 4; i++) {
      await Promise.resolve();
    }
  });
}

/** Mount and get as far as `phase === 'selecting'` — the shared prologue. */
async function renderScanned(device: Device) {
  const view = render(<WifiSetup device={device} onNotify={jest.fn()} />);
  await settle();
  await act(async () => {
    mockHandlers?.onNetworks(['home-wifi']);
  });
  return view;
}

/**
 * Drive the component to `phase === 'softap'` the way the device does: the user
 * taps "Use device hotspot" → `START_AP` → `WIFI_READY:<ip>`.
 */
async function reachSoftApPhase(device: Device) {
  const view = await renderScanned(device);
  await act(async () => {
    fireEvent.press(screen.getByLabelText('wifi.useHotspot'));
  });
  await settle();
  await act(async () => {
    mockHandlers?.onReady(AP_IP);
  });
  await settle();
  return view;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockHandlers = null;
  mockScanWifi.mockResolvedValue(undefined);
  mockStartAccessPoint.mockResolvedValue(undefined);
  mockFetchHealth.mockResolvedValue(true);
});

describe('WifiSetup — energy mode copy', () => {
  it('says up front that provisioning switches the device to High energy', async () => {
    // exclusive-energy-modes: "Set up Wi-Fi" IS a Low→High switch on success —
    // the notice is the transparency the feature is about.
    await renderScanned(makeDevice());
    expect(screen.getByText('wifi.switchesToHigh')).toBeTruthy();
  });
});

describe('WifiSetup — SoftAP hand-off', () => {
  it('writes START_AP and leaves the health probe to useSoftApJoin', async () => {
    // The probe moved to a hook mounted at AppShell level; probing here as well
    // re-created the double-probe race (two budgets, loser overwrites winner) and
    // died with this component the moment the user left Settings.
    await reachSoftApPhase(makeDevice({ apJoinState: 'joining' }));

    expect(mockStartAccessPoint).toHaveBeenCalledWith('device-1');
    expect(mockFetchHealth).not.toHaveBeenCalled();
    expect(mockFetchStatus).not.toHaveBeenCalled();
  });

  it('does NOT flip High on WIFI_READY — the AP path waits for proven reachability', async () => {
    // `useSoftApJoin` owns the flip (health OK ⇒ energyModeHighUpdate); doing
    // it here would tear the manual-join UX down while the user can still
    // need it, and would clear the BLE paint before the AP is proven.
    await reachSoftApPhase(makeDevice({ apJoinState: 'joining' }));

    expect(mockUpdateDevice).not.toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({ energyMode: 'high' }),
    );
  });

  it('shows the joining copy while the automatic join is in flight', async () => {
    await reachSoftApPhase(makeDevice({ apJoinState: 'joining' }));

    expect(screen.getByText('wifi.joiningHotspot')).toBeTruthy();
    expect(screen.queryByText('wifi.hotspotInstructions')).toBeNull();
  });

  it('shows the re-joining copy, not the manual instructions, during recovery', async () => {
    await reachSoftApPhase(makeDevice({ apJoinState: 'rejoining' }));

    expect(screen.getByText('wifi.rejoiningHotspot')).toBeTruthy();
    expect(screen.queryByText('wifi.hotspotInstructions')).toBeNull();
  });

  it.each(['manual', 'unsupported'] as const)(
    'falls back to the credentials card + instructions + retry on %s',
    async (apJoinState) => {
      await reachSoftApPhase(makeDevice({ apJoinState }));

      expectSoftApManualFallback();
    },
  );

  it('hands a retry tap back to the hook that owns the binding', async () => {
    await reachSoftApPhase(makeDevice({ apJoinState: 'manual' }));

    fireEvent.press(screen.getByLabelText('wifi.joinAutomatically'));
    expect(requestSoftApRejoinMock).toHaveBeenCalledWith('device-1');
  });
});

describe('WifiSetup — Station path', () => {
  it('still probes health itself after a CONNECT succeeds', async () => {
    // STA has no human step and no separate join session, so the probe stays here.
    await renderScanned(makeDevice());
    await act(async () => {
      mockHandlers?.onReady('192.168.1.42');
    });
    await settle();

    expect(mockFetchHealth).toHaveBeenCalledWith('http://192.168.1.42', expect.anything());
    expect(mockFetchStatus).toHaveBeenCalledWith('http://192.168.1.42', expect.anything());
  });

  it('flips High energy in the WIFI_READY patch — BLE paint drops in the same update', async () => {
    // exclusive-energy-modes: STA success IS the switch to High, and the
    // firmware tears BLE down on every Wi-Fi bring-up, so `energyModeHighUpdate`
    // rides with `connectedDeviceUpdate` in one patch (no intermediate state
    // where the device is on Wi-Fi but still painted BLE-connected).
    await renderScanned(makeDevice());
    await act(async () => {
      mockHandlers?.onReady('192.168.1.42');
    });
    await settle();

    expect(mockUpdateDevice).toHaveBeenCalledWith('device-1', {
      ip: '192.168.1.42',
      connected: true,
      wifiState: 'connected',
      currentTransport: 'wifi_sta',
      energyMode: 'high',
      energySwitch: undefined,
      btState: 'disconnected',
      paired: false,
    });
  });
});
