import {
  applyBleV2StatusToken,
  autoRescanDelayMs,
  canProvisionWifi,
  clearedProvisionedState,
  connectedDeviceUpdate,
  connectionModeWifiUpdate,
  connectionSwitchFailedUpdate,
  softApLostUpdate,
  statusSyncUpdate,
  wifiReachabilityErrorUpdate,
  WIFI_AUTO_RESCAN_MAX,
} from '@/utils/wifi-provisioning';
import { makeDevice } from '@/__tests__/test-support';

describe('wifi-provisioning helpers', () => {
  it('connectedDeviceUpdate paints STA green with IP + transport (WIFI_READY)', () => {
    expect(connectedDeviceUpdate('192.168.1.42', 'sta')).toEqual({
      ip: '192.168.1.42',
      wifiState: 'connected',
      connected: true,
      currentTransport: 'wifi_sta',
    });
  });

  it('connectedDeviceUpdate can omit SoftAP transport so credentials stay mounted', () => {
    expect(connectedDeviceUpdate('192.168.4.1', 'ap', { omitTransport: true })).toEqual({
      ip: '192.168.4.1',
      wifiState: 'connected',
      connected: true,
    });
  });

  it('connectedDeviceUpdate paints SoftAP with wifi_ap when transport is latched', () => {
    expect(connectedDeviceUpdate('192.168.4.1', 'ap')).toEqual({
      ip: '192.168.4.1',
      wifiState: 'connected',
      connected: true,
      currentTransport: 'wifi_ap',
    });
  });

  it('clearedProvisionedState drops association paint after a failed association', () => {
    expect(clearedProvisionedState()).toEqual({
      ip: undefined,
      wifiState: 'disconnected',
      currentTransport: 'idle',
      httpRetrying: false,
    });
  });

  it('wifiReachabilityErrorUpdate paints red and clears retry spinner', () => {
    expect(wifiReachabilityErrorUpdate()).toEqual({
      wifiState: 'error',
      httpRetrying: false,
    });
  });

  it('softApLostUpdate moves the device back to BLE — which IS Bluetooth mode', () => {
    // exclusive-energy-modes: `connectionMode: 'bluetooth'` rides along so every caller
    // (fallback edge, completed Bluetooth switch) flips the mode in the same patch
    // that drops the Wi-Fi paint. The `connectionSwitch` marker is deliberately
    // NOT included — callers decide (failure surfaced vs. switch completed).
    expect(softApLostUpdate()).toEqual({
      ip: undefined,
      wifiState: 'disconnected',
      currentTransport: 'ble',
      httpRetrying: false,
      apJoinState: undefined,
      connectionMode: 'bluetooth',
    });
  });

  it('connectionModeWifiUpdate encodes "arriving on Wi-Fi implies BLE is gone"', () => {
    // Exclusivity invariant: one patch flips the mode, resolves any in-flight
    // switch, and drops the stale BLE-connected paint.
    expect(connectionModeWifiUpdate('wifi_network')).toEqual({
      connectionMode: 'wifi_network',
      connectionSwitch: undefined,
      btState: 'disconnected',
      paired: false,
    });
  });

  it('statusSyncUpdate maps HTTP status onto Device fields (health already passed)', () => {
    expect(
      statusSyncUpdate({
        current_transport: 'wifi_sta',
        ssid: 'home-net',
      }),
    ).toEqual({
      ssid: 'home-net',
      currentTransport: 'wifi_sta',
      wifiState: 'connected',
    });
  });

  it('statusSyncUpdate ignores ethernet_reserved transport', () => {
    expect(
      statusSyncUpdate({
        current_transport: 'ethernet_reserved',
      }),
    ).toEqual({});
  });

  it('statusSyncUpdate treats ble as not-on-Wi-Fi', () => {
    // Regression: the old "anything that is not idle/ethernet_reserved" test
    // painted wifiState green for a device that had just torn Wi-Fi down.
    expect(
      statusSyncUpdate({
        current_transport: 'ble',
      }),
    ).toEqual({
      currentTransport: 'ble',
      wifiState: 'disconnected',
    });
  });

  it('canProvisionWifi needs a live BLE link and no Wi-Fi transport', () => {
    // Only ever asked from INSIDE the connection modal, which a failed switch
    // to Wi-Fi is what opens — so this is a reachability guard, not a trigger.
    // Merely pairing over Bluetooth still writes no SCAN_WIFI, because nothing
    // mounts the form until the user has asked for Wi-Fi and it has failed.
    const paired = makeDevice();
    expect(canProvisionWifi(paired)).toBe(true);
    expect(canProvisionWifi({ ...paired, currentTransport: 'idle' })).toBe(true);
    // `ble` must not lock the form out the way wifi_* does: it means "no Wi-Fi
    // to speak of", which is exactly when provisioning applies.
    expect(canProvisionWifi({ ...paired, currentTransport: 'ble' })).toBe(true);
    // SoftAP mid-flow: green glyph + IP but transport still idle → still ours.
    expect(
      canProvisionWifi({
        ...paired,
        wifiState: 'connected',
        ip: '192.168.4.1',
        currentTransport: 'idle',
      }),
    ).toBe(true);

    // Provisioning is written over BLE, and a device already on Wi-Fi has
    // nothing left to provision.
    expect(canProvisionWifi({ ...paired, btState: 'disconnected' })).toBe(false);
    expect(canProvisionWifi({ ...paired, currentTransport: 'wifi_sta' })).toBe(false);
    // Reachability error on STA — the form has nothing to offer.
    expect(
      canProvisionWifi({
        ...paired,
        wifiState: 'error',
        ip: '192.168.1.42',
        currentTransport: 'wifi_sta',
      }),
    ).toBe(false);
    // Wi-Fi mode is HTTP-only and already on Wi-Fi by definition — offering
    // provisioning there is circular, whatever the transport says.
    expect(canProvisionWifi({ ...paired, connectionMode: 'wifi_network' })).toBe(false);
    expect(
      canProvisionWifi({ ...paired, connectionMode: 'wifi_network', currentTransport: 'ble' }),
    ).toBe(false);
  });

  it('connectionSwitchFailedUpdate records the row that broke', () => {
    // `step` is what the modal paints its failure marker on, so it is part of
    // the contract, not a debugging detail.
    expect(connectionSwitchFailedUpdate('wifi_network', 'verifying')).toEqual({
      connectionSwitch: { target: 'wifi_network', state: 'failed', step: 'verifying' },
    });
    expect(connectionSwitchFailedUpdate('bluetooth', 'requesting')).toEqual({
      connectionSwitch: { target: 'bluetooth', state: 'failed', step: 'requesting' },
    });
  });

  it('applyBleV2StatusToken maps TRANSPORT without painting wifiState green', () => {
    expect(applyBleV2StatusToken('TRANSPORT:wifi_ap')).toEqual({
      currentTransport: 'wifi_ap',
    });
    // The boot Wi-Fi policy is gone from the app: its token is now just
    // another unknown one.
    expect(applyBleV2StatusToken('PREF:scan_first')).toBeNull();
    expect(applyBleV2StatusToken('PONG')).toBeNull();
  });

  it('applyBleV2StatusToken ignores TRANSPORT:wifi_* while a Bluetooth switch is in flight', () => {
    // Coexistence window: the device still reports the Wi-Fi transport it is
    // leaving until the app subscribes on the new link. Only the `ble`
    // confirmation may land.
    const inFlight = { bluetoothSwitchInFlight: true };
    expect(applyBleV2StatusToken('TRANSPORT:wifi_sta', inFlight)).toBeNull();
    expect(applyBleV2StatusToken('TRANSPORT:wifi_ap', inFlight)).toBeNull();
    expect(applyBleV2StatusToken('TRANSPORT:ble', inFlight)).toEqual({
      currentTransport: 'ble',
      wifiState: 'disconnected',
      connectionMode: 'bluetooth',
    });
    // Not in flight: the Wi-Fi kinds apply as before.
    expect(applyBleV2StatusToken('TRANSPORT:wifi_sta', { bluetoothSwitchInFlight: false })).toEqual(
      {
        currentTransport: 'wifi_sta',
      },
    );
  });

  it('applyBleV2StatusToken claims Bluetooth mode from TRANSPORT:ble', () => {
    // The device coming back on BLE by itself (long-press wake, switch revert)
    // has to clear a stale `'off'`, or the picker reads "No connection" for a
    // link that is demonstrably alive.
    expect(applyBleV2StatusToken('TRANSPORT:ble')).toEqual({
      currentTransport: 'ble',
      wifiState: 'disconnected',
      connectionMode: 'bluetooth',
    });
  });

  it('applyBleV2StatusToken does NOT claim a mode from TRANSPORT:idle', () => {
    // `idle` is also the pre-connection state — claiming Bluetooth from it
    // would overwrite `'off'` for a device that is merely advertising.
    expect(applyBleV2StatusToken('TRANSPORT:idle')).toEqual({
      currentTransport: 'idle',
      wifiState: 'disconnected',
    });
  });

  it.each([
    // The device only reports SWITCHING: once it has accepted, so the write
    // step is behind us — both tokens land on `bringUp`.
    [
      'SWITCHING:wifi',
      { connectionSwitch: { target: 'wifi_network', state: 'switching', step: 'bringUp' } },
    ],
    [
      'SWITCHING:ble',
      { connectionSwitch: { target: 'bluetooth', state: 'switching', step: 'bringUp' } },
    ],
    // A device-reported failure reaches the modal exactly like an app-side one
    // — both go through `connectionSwitchFailedUpdate`.
    [
      'SWITCH_FAILED:wifi',
      { connectionSwitch: { target: 'wifi_network', state: 'failed', step: 'bringUp' } },
    ],
    [
      'SWITCH_FAILED:ble',
      { connectionSwitch: { target: 'bluetooth', state: 'failed', step: 'bringUp' } },
    ],
  ] as const)('applyBleV2StatusToken maps %s onto connectionSwitch', (token, expected) => {
    expect(applyBleV2StatusToken(token)).toEqual(expected);
  });

  it.each(['SWITCHING:bogus', 'SWITCHING:', 'SWITCH_FAILED:bogus', 'SWITCH_FAILED:'])(
    'applyBleV2StatusToken drops the unknown-kind switch token %s',
    (token) => {
      expect(applyBleV2StatusToken(token)).toBeNull();
    },
  );

  it('autoRescanDelayMs backs off then caps', () => {
    expect(autoRescanDelayMs(1)).toBe(0);
    expect(autoRescanDelayMs(2)).toBe(2000);
    expect(autoRescanDelayMs(3)).toBe(5000);
    expect(autoRescanDelayMs(99)).toBe(5000);
    expect(WIFI_AUTO_RESCAN_MAX).toBe(2);
  });
});
