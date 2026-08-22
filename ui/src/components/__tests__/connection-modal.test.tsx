import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import {
  expectSoftApManualFallback,
  makeDevice as makeBaseDevice,
  requestSoftApRejoinMock,
} from '@/__tests__/test-support';
import type { Device, ConnectionSwitchStep } from '@/types/device';

import ConnectionModal from '@/components/ConnectionModal';
import { WIFI_SCAN_MAX_ATTEMPTS, WIFI_SCAN_RESPONSE_TIMEOUT_MS } from '@/constants/ble';

type ProvisioningHandlers = {
  onNetworks: (list: string[]) => void;
  onReady: (ip: string) => void;
  onFailed: () => void;
};

const mockScanWifi = jest.fn().mockResolvedValue(undefined);
const mockConnectWifi = jest.fn().mockResolvedValue(undefined);
const mockRemove = jest.fn();
let mockHandlers: ProvisioningHandlers | null = null;

jest.mock('@/services/ble', () => ({
  __esModule: true,
  scanWifi: (...args: unknown[]) => mockScanWifi(...args),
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
  ssid: 'home-wifi',
  storage_free: 1024,
});
jest.mock('@/services/http', () => ({
  __esModule: true,
  fetchHealth: (...args: unknown[]) => mockFetchHealth(...args),
  fetchStatus: (...args: unknown[]) => mockFetchStatus(...args),
}));

const mockSwitchToWifiDirect = jest.fn().mockResolvedValue(undefined);
const mockSwitchToWifiNetwork = jest.fn().mockResolvedValue(undefined);
jest.mock('@/services/transport-switch', () => ({
  __esModule: true,
  switchToWifiDirect: (...args: unknown[]) => mockSwitchToWifiDirect(...args),
  switchToWifiNetwork: (...args: unknown[]) => mockSwitchToWifiNetwork(...args),
  switchToBluetooth: jest.fn(),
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
  // A real RN TextInput, not a Text stub: the password is half of what gates
  // the Connect button, so the field has to be typeable for the submit path to
  // be testable at all.
  const TextInput = (props: {
    accessibilityLabel?: string;
    onChangeText?: (v: string) => void;
  }) => (
    <ReactNative.TextInput
      accessibilityLabel={props.accessibilityLabel}
      onChangeText={props.onChangeText}
    />
  );
  // Named consts, not inline arrows on the property: react/display-name cannot
  // infer a name from a member assignment and fails the lint gate.
  const TextInputIcon = () => null;
  TextInput.Icon = TextInputIcon;
  const Portal = ({ children }: { children: React.ReactNode }) => (
    <ReactNative.View>{children}</ReactNative.View>
  );
  // `dismissable` is surfaced as assertable text — it is the whole "you cannot
  // close this mid-switch" contract, and there is no other way to observe it.
  const Dialog = ({
    visible,
    dismissable,
    children,
  }: {
    visible: boolean;
    dismissable?: boolean;
    children: React.ReactNode;
  }) =>
    visible ? (
      <ReactNative.View>
        <ReactNative.Text>{`dismissable:${dismissable === true}`}</ReactNative.Text>
        {children}
      </ReactNative.View>
    ) : null;
  const DialogTitle = ({ children }: { children: React.ReactNode }) => (
    <ReactNative.Text>{children}</ReactNative.Text>
  );
  const DialogSection = ({ children }: { children: React.ReactNode }) => (
    <ReactNative.View>{children}</ReactNative.View>
  );
  Dialog.Title = DialogTitle;
  Dialog.Content = DialogSection;
  Dialog.Actions = DialogSection;
  // The step glyphs are the only thing distinguishing a done row from a pending
  // one, so the mock keeps the mapped icon name visible.
  const Icon = ({ source }: { source: string }) => (
    <ReactNative.Text>{`icon:${source}`}</ReactNative.Text>
  );
  return { Text: ReactNative.Text, Button, TextInput, Portal, Dialog, Icon };
});

function makeDevice(overrides: Partial<Device> = {}): Device {
  return makeBaseDevice({ currentTransport: 'idle', ...overrides });
}

function switchingHigh(step: ConnectionSwitchStep, overrides: Partial<Device> = {}): Device {
  return makeDevice({
    connectionSwitch: { target: 'wifi_network', state: 'switching', step },
    ...overrides,
  });
}

function failedHigh(step: ConnectionSwitchStep, overrides: Partial<Device> = {}): Device {
  return makeDevice({
    connectionSwitch: { target: 'wifi_network', state: 'failed', step },
    ...overrides,
  });
}

/** Settle whatever promise chain the last interaction started. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 4; i++) {
      await Promise.resolve();
    }
  });
}

function renderModal(device: Device) {
  return render(<ConnectionModal device={device} onNotify={jest.fn()} />);
}

/** Open the inline SSID dropdown, pick a network, and fill the password. */
function fillCredentials(ssid: string): void {
  fireEvent.press(screen.getByLabelText('wifi.selectNetwork'));
  fireEvent.press(screen.getByLabelText(ssid));
  fireEvent.changeText(screen.getByLabelText('wifi.password'), 'hunter2');
}

/** Mount on a failed hotspot attempt and get the manual form past its scan. */
async function renderScannedFallback(device: Device = failedHigh('joining')) {
  const view = renderModal(device);
  await settle();
  await act(async () => {
    mockHandlers?.onNetworks(['home-wifi']);
  });
  return view;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockHandlers = null;
  mockIsJoinSupported.mockReturnValue(true);
  mockScanWifi.mockResolvedValue(undefined);
  mockFetchHealth.mockResolvedValue(true);
});

describe('ConnectionModal — visibility', () => {
  it('stays closed while no switch is in flight', () => {
    renderModal(makeDevice());
    expect(screen.queryByText('settings.modeSwitchingWifi')).toBeNull();
  });

  it('opens off the connectionSwitch marker alone — no second wiring path', () => {
    renderModal(switchingHigh('requesting'));
    expect(screen.getByText('settings.modeSwitchingWifi')).toBeTruthy();
  });

  it('cannot be dismissed mid-switch, but can once it has failed', () => {
    // The tappable scrim IS the dismiss affordance: offering one mid-switch
    // would promise an abort the device cannot honour.
    const { rerender } = renderModal(switchingHigh('bringUp'));
    expect(screen.queryByLabelText('common.close')).toBeNull();

    rerender(<ConnectionModal device={failedHigh('bringUp')} onNotify={jest.fn()} />);
    fireEvent.press(screen.getByLabelText('common.close'));
    expect(mockUpdateDevice).toHaveBeenCalledWith('device-1', { connectionSwitch: undefined });
  });
});

describe('ConnectionModal — step list', () => {
  it('walks the hotspot sequence: done behind, spinner on, dim ahead', () => {
    renderModal(switchingHigh('joining'));

    // Every row is present, so the user can see what is still to come.
    expect(screen.getByText('connectSteps.requestingWifi')).toBeTruthy();
    expect(screen.getByText('connectSteps.bringUpWifi')).toBeTruthy();
    expect(screen.getByText('connectSteps.joining')).toBeTruthy();
    expect(screen.getByText('connectSteps.verifyingWifi')).toBeTruthy();
    // Only the live row carries its subtitle.
    expect(screen.getByText('connectSteps.joiningSub')).toBeTruthy();
    expect(screen.queryByText('connectSteps.requestingWifiSub')).toBeNull();
    // Two rows behind it are complete; the one ahead is still dim.
    expect(screen.getAllByText('icon:check-circle')).toHaveLength(2);
    expect(screen.getAllByText('icon:circle-outline')).toHaveLength(1);
  });

  it('drops the join row on the station path (web / iOS have no hotspot)', () => {
    mockIsJoinSupported.mockReturnValue(false);
    renderModal(switchingHigh('bringUp'));

    expect(screen.getByText('connectSteps.bringUpWifi')).toBeTruthy();
    expect(screen.queryByText('connectSteps.joining')).toBeNull();
  });

  it('a joining report pulls the list onto the hotspot sequence regardless', () => {
    // Only `useSoftApJoin` reports this step, so it is proof of the route even
    // if the attempt started elsewhere or the app restarted mid-flow.
    mockIsJoinSupported.mockReturnValue(false);
    renderModal(switchingHigh('joining'));

    expect(screen.getByText('connectSteps.joining')).toBeTruthy();
  });

  it('uses the Bluetooth copy for a switch back to Bluetooth', () => {
    renderModal(
      makeDevice({
        connectionSwitch: { target: 'bluetooth', state: 'switching', step: 'bringUp' },
      }),
    );

    expect(screen.getByText('settings.modeSwitchingBluetooth')).toBeTruthy();
    expect(screen.getByText('connectSteps.bringUpBluetooth')).toBeTruthy();
    expect(screen.queryByText('connectSteps.bringUpWifi')).toBeNull();
  });

  it('marks the failed row with the error glyph and stops the spinner', () => {
    renderModal(failedHigh('verifying'));

    expect(screen.getByText('icon:alert-circle')).toBeTruthy();
    // Everything before it still reads as complete — the failure is located,
    // not smeared across the whole attempt. Four rows precede `verifying` on the
    // wifi_network list (scanning · selecting · requesting · bringUp), which is
    // the provisioning run every household-network join now walks.
    expect(screen.getAllByText('icon:check-circle')).toHaveLength(4);
  });
});

describe('ConnectionModal — success', () => {
  it('holds the completed list briefly, then closes itself', async () => {
    jest.useFakeTimers();
    try {
      const { rerender } = renderModal(switchingHigh('verifying'));

      // The switch resolves by CLEARING the marker, so without the hold the
      // modal would vanish having never shown a completed list.
      await act(async () => {
        rerender(
          <ConnectionModal
            device={makeDevice({ connectionMode: 'wifi_network', connectionSwitch: undefined })}
            onNotify={jest.fn()}
          />,
        );
      });
      expect(screen.getByText('connectSteps.doneWifi')).toBeTruthy();
      // All five rows of the provisioning list complete.
      expect(screen.getAllByText('icon:check-circle')).toHaveLength(5);

      await act(async () => {
        jest.advanceTimersByTime(1000);
      });
      expect(screen.queryByText('connectSteps.doneWifi')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a cleared marker that did NOT reach the target is not a success', async () => {
    // Cancelling a failed attempt clears the same field; treating that as
    // success would congratulate the user on a switch that never happened.
    const { rerender } = renderModal(failedHigh('bringUp'));
    await act(async () => {
      rerender(<ConnectionModal device={makeDevice()} onNotify={jest.fn()} />);
    });

    expect(screen.queryByText('connectSteps.doneWifi')).toBeNull();
    expect(screen.queryByText('settings.modeSwitchingWifi')).toBeNull();
  });
});

describe('ConnectionModal — failure surface', () => {
  it('offers cancel, home Wi-Fi and retry-hotspot on a hotspot-capable platform', () => {
    renderModal(failedHigh('joining'));

    expect(screen.getByText('settings.hotspotFailedBody')).toBeTruthy();
    expect(screen.getByLabelText('common.cancel')).toBeTruthy();
    expect(screen.getByLabelText('settings.useHomeWifi')).toBeTruthy();
    expect(screen.getByLabelText('settings.retryHotspot')).toBeTruthy();
  });

  it('hides the hotspot retry where no hotspot exists (web / iOS)', () => {
    mockIsJoinSupported.mockReturnValue(false);
    renderModal(failedHigh('verifying'));

    expect(screen.getByText('settings.modeSwitchFailed')).toBeTruthy();
    expect(screen.queryByLabelText('settings.retryHotspot')).toBeNull();
    expect(screen.getByLabelText('settings.useHomeWifi')).toBeTruthy();
  });

  it('a failed switch back to Bluetooth offers only cancel — there is no Wi-Fi remedy', () => {
    renderModal(
      makeDevice({ connectionSwitch: { target: 'bluetooth', state: 'failed', step: 'verifying' } }),
    );

    expect(screen.getByLabelText('common.cancel')).toBeTruthy();
    expect(screen.queryByLabelText('settings.useHomeWifi')).toBeNull();
    expect(screen.queryByLabelText('settings.retryHotspot')).toBeNull();
  });

  // The failure surface still offers both Wi-Fi routes, but they are now two
  // distinct entry points rather than one function taking a `preferHotspot`
  // flag — the mode IS the choice.
  it.each([
    ['settings.retryHotspot', () => mockSwitchToWifiDirect, () => mockSwitchToWifiNetwork],
    ['settings.useHomeWifi', () => mockSwitchToWifiNetwork, () => mockSwitchToWifiDirect],
  ])('%s re-dispatches only its own route', (label, taken, notTaken) => {
    const device = failedHigh('joining');
    renderModal(device);

    fireEvent.press(screen.getByLabelText(label));

    expect(taken()).toHaveBeenCalledWith(device, { updateDevice: mockUpdateDevice });
    expect(notTaken()).not.toHaveBeenCalled();
  });

  it('cancel clears the marker, which is what closes the modal', () => {
    renderModal(failedHigh('bringUp'));

    fireEvent.press(screen.getByLabelText('common.cancel'));

    expect(mockUpdateDevice).toHaveBeenCalledWith('device-1', { connectionSwitch: undefined });
  });
});

describe('ConnectionModal — SoftAP manual join', () => {
  it.each(['manual', 'unsupported'] as const)(
    'shows the credentials card + instructions + retry on %s',
    (apJoinState) => {
      renderModal(switchingHigh('joining', { apJoinState }));

      expectSoftApManualFallback();
    },
  );

  it('stays out of the way while the automatic join is still trying', () => {
    renderModal(switchingHigh('joining', { apJoinState: 'joining' }));

    expect(screen.queryByText('wifi.hotspotInstructions')).toBeNull();
  });

  it('hands a retry tap back to the hook that owns the network binding', () => {
    renderModal(switchingHigh('joining', { apJoinState: 'manual' }));

    fireEvent.press(screen.getByLabelText('wifi.joinAutomatically'));
    expect(requestSoftApRejoinMock).toHaveBeenCalledWith('device-1');
  });
});

describe('ConnectionModal — manual Wi-Fi fallback', () => {
  it('never scans without a switch asking for one', async () => {
    // THE regression the old standalone Settings section caused: merely being
    // connected over BLE must never write SCAN_WIFI. Still the invariant — what
    // changed is what DOES ask for one (below).
    renderModal(makeDevice({ connectionSwitch: undefined }));
    await settle();

    expect(mockScanWifi).not.toHaveBeenCalled();
    expect(screen.queryByText('wifi.setUp')).toBeNull();
  });

  it('scans as soon as a household-network switch starts — it IS the first step', async () => {
    // The device stores no credentials, so joining a network is always scan,
    // pick, password. This used to be reachable only by letting an automatic
    // SWITCH:wifi fail first, which meant the ordinary way to join a network was
    // to watch the app report an error.
    await renderScannedFallback(switchingHigh('scanning'));

    expect(mockScanWifi).toHaveBeenCalledWith('device-1');
    expect(screen.getByText('wifi.setUp')).toBeTruthy();
    expect(screen.getByLabelText('wifi.selectNetwork')).toBeTruthy();
  });

  it('still offers the form after a failed hotspot attempt', async () => {
    // The wifi_direct route keeps its post-failure fallback onto the household
    // network — that path is unchanged.
    await renderScannedFallback(
      makeDevice({
        connectionSwitch: { target: 'wifi_direct', state: 'failed', step: 'joining' },
      }),
    );

    expect(mockScanWifi).toHaveBeenCalledWith('device-1');
    expect(screen.getByText('wifi.setUp')).toBeTruthy();
  });

  it('stays hidden when there is no BLE link left to write it over', async () => {
    renderModal(failedHigh('joining', { btState: 'disconnected' }));
    await settle();

    expect(screen.queryByText('wifi.setUp')).toBeNull();
    expect(mockScanWifi).not.toHaveBeenCalled();
  });

  it('re-sends SCAN_WIFI when NETWORKS: never arrives, then surfaces failure', async () => {
    // The device notifies NETWORKS: inside the coex-degraded window after
    // SCAN_DONE, where it is often dropped (firmware retransmits, but even that
    // can be lost). SCAN_WIFI is fire-and-forget, so without a response timeout
    // the form hangs on "Looking for networks" forever. It must re-send a
    // bounded number of times, then fall to its Rescan surface.
    jest.useFakeTimers();
    try {
      renderModal(switchingHigh('scanning'));
      // Let the mount effect await `ready` and fire the first SCAN_WIFI.
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockScanWifi).toHaveBeenCalledTimes(1);

      // No onNetworks. Each expiry re-sends, up to WIFI_SCAN_MAX_ATTEMPTS.
      for (let sent = 1; sent < WIFI_SCAN_MAX_ATTEMPTS; sent += 1) {
        await act(async () => {
          await jest.advanceTimersByTimeAsync(WIFI_SCAN_RESPONSE_TIMEOUT_MS);
        });
        expect(mockScanWifi).toHaveBeenCalledTimes(sent + 1);
      }

      // The last expiry gives up rather than sending an unbounded stream.
      await act(async () => {
        await jest.advanceTimersByTimeAsync(WIFI_SCAN_RESPONSE_TIMEOUT_MS);
      });
      expect(mockScanWifi).toHaveBeenCalledTimes(WIFI_SCAN_MAX_ATTEMPTS);
      expect(screen.getByText('wifi.failed')).toBeTruthy();
      expect(screen.getByLabelText('common.rescan')).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a NETWORKS: reply cancels the scan-response timeout — no needless re-send', async () => {
    jest.useFakeTimers();
    try {
      renderModal(switchingHigh('scanning'));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockScanWifi).toHaveBeenCalledTimes(1);

      await act(async () => {
        mockHandlers?.onNetworks(['home-wifi']);
      });
      // Well past the timeout: the answer arrived, so nothing re-sends.
      await act(async () => {
        await jest.advanceTimersByTimeAsync(WIFI_SCAN_RESPONSE_TIMEOUT_MS * 2);
      });
      expect(mockScanWifi).toHaveBeenCalledTimes(1);
      expect(screen.getByLabelText('wifi.selectNetwork')).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it('writes CONNECT: and takes over the step list on submit', async () => {
    await renderScannedFallback();

    fillCredentials('home-wifi');
    await act(async () => {
      fireEvent.press(screen.getByLabelText('common.connect'));
    });

    expect(mockConnectWifi).toHaveBeenCalledWith('device-1', 'home-wifi', expect.any(String));
    expect(mockUpdateDevice).toHaveBeenCalledWith('device-1', {
      connectionSwitch: { target: 'wifi_network', state: 'switching', step: 'requesting' },
    });
  });

  it('stays mounted across the submit — it owns the subscription the answer arrives on', async () => {
    // Gating the form's mount on the failure state alone unmounted it the
    // instant the user pressed Connect, tearing down the BLE subscription
    // `WIFI_READY:` / `WIFI_FAILED` arrive on. The modal then sat on the first
    // step forever, because nothing was left listening for the answer.
    const { rerender } = await renderScannedFallback();
    fillCredentials('home-wifi');
    await act(async () => {
      fireEvent.press(screen.getByLabelText('common.connect'));
    });
    mockRemove.mockClear();

    // The switch is now in flight, which is what used to unmount the form.
    await act(async () => {
      rerender(<ConnectionModal device={switchingHigh('requesting')} onNotify={jest.fn()} />);
    });
    expect(mockRemove).not.toHaveBeenCalled();

    // …and the device's answer still lands.
    await act(async () => {
      mockHandlers?.onFailed();
    });
    expect(mockUpdateDevice).toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({
        connectionSwitch: { target: 'wifi_network', state: 'failed', step: 'bringUp' },
      }),
    );
  });

  it('proves reachability before declaring Wi-Fi mode — association alone is not enough', async () => {
    mockFetchHealth.mockResolvedValue(false);
    await renderScannedFallback();

    await act(async () => {
      mockHandlers?.onReady('192.168.1.42');
    });
    await settle();

    expect(mockFetchHealth).toHaveBeenCalledWith('http://192.168.1.42', expect.anything());
    // The device associated, so the switch is not silently abandoned — it lands
    // on the verify row of the same modal, which still offers every route out.
    expect(mockUpdateDevice).toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({
        connectionSwitch: { target: 'wifi_network', state: 'failed', step: 'verifying' },
      }),
    );
    expect(mockUpdateDevice).not.toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({ connectionMode: 'wifi_network' }),
    );
  });

  it('records the joined network and flips to Wi-Fi mode once health passes', async () => {
    await renderScannedFallback();
    fillCredentials('home-wifi');

    await act(async () => {
      mockHandlers?.onReady('192.168.1.42');
    });
    await settle();

    // The SSID is kept for the Settings connection-details section — the app
    // has no other way to learn the name of a network it just joined.
    expect(mockUpdateDevice).toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({ ip: '192.168.1.42', ssid: 'home-wifi' }),
    );
    expect(mockUpdateDevice).toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({ connectionMode: 'wifi_network', connectionSwitch: undefined }),
    );
  });
});
