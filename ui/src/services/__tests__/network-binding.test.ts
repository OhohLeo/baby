import { PermissionsAndroid, Platform } from 'react-native';
// Same relative specifier as `@/services/network-binding` uses, so both resolve
// to the one module instance that `jest.setup.ts` mocks. `@/*` cannot reach it:
// the alias maps to `src/*`, and Expo requires local modules to live in
// `ui/modules`.
import LocalNetwork from '../../../modules/local-network';
import { SOFTAP_JOIN_TIMEOUT_MS } from '@/constants/ble';
import {
  addNetworkLostListener,
  ensureJoinPermission,
  isLocalNetworkJoinSupported,
  joinLocalNetwork,
  joinedSsid,
  releaseLocalNetwork,
  type JoinOutcome,
} from '@/services/network-binding';

type NativeMock = {
  isSupported: jest.Mock;
  joinedSsid: jest.Mock;
  joinLocalNetwork: jest.Mock;
  releaseLocalNetwork: jest.Mock;
  addListener: jest.Mock;
};
const native = LocalNetwork as unknown as NativeMock;

type PlatformMock = { OS: string; Version: number };
const platform = Platform as unknown as PlatformMock;

const permissions = PermissionsAndroid as unknown as { request: jest.Mock };

beforeEach(() => {
  jest.clearAllMocks();
  platform.OS = 'android';
  platform.Version = 33;
  native.isSupported.mockReturnValue(true);
  native.joinedSsid.mockReturnValue(null);
  native.joinLocalNetwork.mockResolvedValue({ kind: 'joined', ssid: 'baby' });
  native.releaseLocalNetwork.mockResolvedValue(undefined);
  native.addListener.mockReturnValue({ remove: jest.fn() });
  permissions.request.mockResolvedValue('granted');
});

describe('joinLocalNetwork', () => {
  // The native module resolves every expected outcome rather than rejecting, so
  // the service is a pass-through. Asserting that explicitly is what stops
  // someone reintroducing an interpretation layer — the library this replaced
  // failed precisely because it second-guessed `onAvailable`.
  const outcomes: JoinOutcome[] = [
    { kind: 'joined', ssid: 'baby' },
    { kind: 'unavailable' },
    { kind: 'unsupported' },
    { kind: 'permission' },
    { kind: 'wifi-off' },
    { kind: 'failed', message: 'boom' },
  ];

  it.each(outcomes)('maps the native %p outcome straight through', async (outcome) => {
    native.joinLocalNetwork.mockResolvedValueOnce(outcome);
    await expect(joinLocalNetwork({ ssid: 'baby', password: 'pw' })).resolves.toEqual(outcome);
  });

  it('defaults the request timeout to SOFTAP_JOIN_TIMEOUT_MS', async () => {
    await joinLocalNetwork({ ssid: 'baby', password: 'pw' });
    expect(native.joinLocalNetwork).toHaveBeenCalledWith('baby', 'pw', SOFTAP_JOIN_TIMEOUT_MS);
  });

  it('forwards an explicit timeout', async () => {
    await joinLocalNetwork({ ssid: 'baby', password: 'pw', timeoutMs: 1234 });
    expect(native.joinLocalNetwork).toHaveBeenCalledWith('baby', 'pw', 1234);
  });

  it('turns an unexpected native rejection into a failed outcome, keeping the message', async () => {
    native.joinLocalNetwork.mockRejectedValueOnce(new Error('missing CHANGE_NETWORK_STATE'));
    await expect(joinLocalNetwork({ ssid: 'baby', password: 'pw' })).resolves.toEqual({
      kind: 'failed',
      message: 'missing CHANGE_NETWORK_STATE',
    });
  });

  it('is unsupported on iOS without touching the native module', async () => {
    platform.OS = 'ios';
    await expect(joinLocalNetwork({ ssid: 'baby', password: 'pw' })).resolves.toEqual({
      kind: 'unsupported',
    });
    expect(native.joinLocalNetwork).not.toHaveBeenCalled();
  });
});

describe('isLocalNetworkJoinSupported', () => {
  it('is true on a modern Android', () => {
    expect(isLocalNetworkJoinSupported()).toBe(true);
  });

  it('is false below API 29, where WifiNetworkSpecifier does not exist', () => {
    platform.Version = 28;
    expect(isLocalNetworkJoinSupported()).toBe(false);
  });

  it('is false on iOS', () => {
    platform.OS = 'ios';
    expect(isLocalNetworkJoinSupported()).toBe(false);
  });
});

describe('ensureJoinPermission', () => {
  it('requests NEARBY_WIFI_DEVICES on API 33+ and reports the grant', async () => {
    await expect(ensureJoinPermission()).resolves.toBe(true);
    expect(permissions.request).toHaveBeenCalledWith('android.permission.NEARBY_WIFI_DEVICES');
  });

  it('reports a denial rather than throwing — JS owns the fallback', async () => {
    permissions.request.mockResolvedValueOnce('denied');
    await expect(ensureJoinPermission()).resolves.toBe(false);
  });

  it('asks for nothing below API 33, where CHANGE_WIFI_STATE is manifest-only', async () => {
    platform.Version = 32;
    await expect(ensureJoinPermission()).resolves.toBe(true);
    expect(permissions.request).not.toHaveBeenCalled();
  });

  it('is false on iOS', async () => {
    platform.OS = 'ios';
    await expect(ensureJoinPermission()).resolves.toBe(false);
  });
});

describe('releaseLocalNetwork', () => {
  // Unbind-before-unregister ordering lives in Kotlin (`releaseInternal`) and is
  // not observable from JS. What JS guarantees is that calling it repeatedly is
  // safe — every teardown path calls it, and several of them overlap.
  it('is idempotent and never throws', async () => {
    await releaseLocalNetwork();
    await releaseLocalNetwork();
    expect(native.releaseLocalNetwork).toHaveBeenCalledTimes(2);
  });

  it('swallows a native rejection so teardown always completes', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    native.releaseLocalNetwork.mockRejectedValueOnce(new Error('already gone'));
    await expect(releaseLocalNetwork()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('joinedSsid / addNetworkLostListener', () => {
  it('reports the bound SSID from the native module', () => {
    native.joinedSsid.mockReturnValueOnce('baby');
    expect(joinedSsid()).toBe('baby');
  });

  it('subscribes to onNetworkLost — the event the old library could not emit', () => {
    const remove = jest.fn();
    native.addListener.mockReturnValueOnce({ remove });
    const listener = jest.fn();
    const sub = addNetworkLostListener(listener);
    expect(native.addListener).toHaveBeenCalledWith('onNetworkLost', listener);
    sub.remove();
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
