import { PermissionsAndroid, Platform } from 'react-native';
import LocalHotspot from '../../../modules/local-hotspot';
import {
  activeHotspotSsid,
  ensureHotspotPermission,
  isHotspotSupported,
  startHotspot,
  stopHotspot,
} from '@/services/hotspot';

const native = LocalHotspot as unknown as {
  isSupported: jest.Mock;
  activeSsid: jest.Mock;
  startHotspot: jest.Mock;
  stopHotspot: jest.Mock;
};

const requestMock = PermissionsAndroid.request as unknown as jest.Mock;

/** `Platform` is a frozen module object; its fields are redefined per test. */
function setPlatform(os: string, version: number): void {
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
  Object.defineProperty(Platform, 'Version', { value: version, configurable: true });
}

beforeEach(() => {
  jest.clearAllMocks();
  setPlatform('android', 33);
  native.isSupported.mockReturnValue(true);
  native.activeSsid.mockReturnValue(null);
  native.startHotspot.mockResolvedValue({
    kind: 'started',
    ssid: 'AndroidShare_1234',
    passphrase: 'hunter2hunter2',
  });
  requestMock.mockResolvedValue('granted');
});

describe('isHotspotSupported', () => {
  it('is false off Android — no public API creates a hotspot on iOS or web', () => {
    setPlatform('ios', 17);
    expect(isHotspotSupported()).toBe(false);
    setPlatform('web', 0);
    expect(isHotspotSupported()).toBe(false);
  });

  it('is false below API 26, where startLocalOnlyHotspot does not exist', () => {
    setPlatform('android', 25);
    expect(isHotspotSupported()).toBe(false);
  });

  it('defers to the native answer on a supported Android', () => {
    native.isSupported.mockReturnValue(false);
    expect(isHotspotSupported()).toBe(false);
    native.isSupported.mockReturnValue(true);
    expect(isHotspotSupported()).toBe(true);
  });
});

describe('ensureHotspotPermission', () => {
  it('asks for NEARBY_WIFI_DEVICES on API 33+', async () => {
    setPlatform('android', 33);
    await ensureHotspotPermission();
    expect(requestMock).toHaveBeenCalledWith(PermissionsAndroid.PERMISSIONS.NEARBY_WIFI_DEVICES);
  });

  it('asks for ACCESS_FINE_LOCATION below API 33 — the gate moved at 33', async () => {
    setPlatform('android', 30);
    await ensureHotspotPermission();
    expect(requestMock).toHaveBeenCalledWith(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION);
  });

  it('is false when the user denies', async () => {
    requestMock.mockResolvedValue('denied');
    expect(await ensureHotspotPermission()).toBe(false);
  });
});

describe('startHotspot', () => {
  it('returns the generated credentials the device has to be told', async () => {
    expect(await startHotspot()).toEqual({
      kind: 'started',
      ssid: 'AndroidShare_1234',
      passphrase: 'hunter2hunter2',
    });
  });

  it('refuses without asking the native side when the platform cannot host one', async () => {
    setPlatform('ios', 17);
    expect(await startHotspot()).toEqual({ kind: 'unsupported' });
    expect(native.startHotspot).not.toHaveBeenCalled();
  });

  it('reports a denied permission as its own outcome, not a generic failure', async () => {
    // The remedy differs per reason — the modal names the one that applies, so
    // collapsing these to `failed` would leave the user with nothing to do.
    requestMock.mockResolvedValue('denied');
    expect(await startHotspot()).toEqual({ kind: 'permission' });
    expect(native.startHotspot).not.toHaveBeenCalled();
  });

  it.each(['wifi-off', 'tethering-active', 'unsupported'] as const)(
    'passes the native %s refusal through unchanged',
    async (kind) => {
      native.startHotspot.mockResolvedValue({ kind });
      expect(await startHotspot()).toEqual({ kind });
    },
  );

  it('turns a native throw into a failed outcome rather than rejecting', async () => {
    // Callers treat this as "the switch failed"; an unhandled rejection would
    // instead strand the connection modal on its spinner.
    native.startHotspot.mockRejectedValue(new Error('boom'));
    expect(await startHotspot()).toEqual({ kind: 'failed', message: 'boom' });
  });
});

describe('stopHotspot', () => {
  it('is safe to call when nothing is up', async () => {
    await expect(stopHotspot()).resolves.toBeUndefined();
    expect(native.stopHotspot).toHaveBeenCalled();
  });

  it('swallows a native failure — teardown must never throw at a caller', async () => {
    native.stopHotspot.mockRejectedValue(new Error('already closed'));
    await expect(stopHotspot()).resolves.toBeUndefined();
  });
});

describe('activeHotspotSsid', () => {
  it('reports the SSID this app currently owns', () => {
    native.activeSsid.mockReturnValue('AndroidShare_1234');
    expect(activeHotspotSsid()).toBe('AndroidShare_1234');
  });
});
