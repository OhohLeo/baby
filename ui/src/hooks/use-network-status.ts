import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import NetInfo, { NetInfoStateType } from '@react-native-community/netinfo';

/**
 * The host network kind the provisioning decision tree branches on
 * (feature.md §1). Mapped from the platform's connectivity signal:
 *
 * - `'wifi'` / `'ethernet'` ⇒ Station mode (host on a LAN the device can
 *   scan and join).
 * - `'cellular'` / `'none'` ⇒ SoftAP mode (host has no LAN to share; the
 *   device hosts its own AP the user joins).
 *
 * `unknown` is collapsed to `'none'` so an uninitialized radio never silently
 * selects Station mode (per spec §4.2).
 */
export type NetworkKind = 'wifi' | 'ethernet' | 'cellular' | 'none';

export interface NetworkStatus {
  kind: NetworkKind;
  /** `kind === 'wifi' || kind === 'ethernet'` — drives the Station/SoftAP fork. */
  prefersStationMode: boolean;
}

const INITIAL: NetworkStatus = {
  kind: 'none',
  prefersStationMode: false,
};

function fromNetInfoType(type: NetInfoStateType | string | undefined): NetworkKind {
  switch (type) {
    case 'wifi':
      return 'wifi';
    case 'ethernet':
      return 'ethernet';
    case 'cellular':
      return 'cellular';
    case 'none':
    case 'unknown':
    default:
      // `unknown` collapses to `'none'` so we never silently pick Station
      // mode on an uninitialized radio.
      return 'none';
  }
}

/**
 * Probe the host connectivity once (synchronously on mount and on every
 * `online`/`offline` / NetInfo event). Browser `navigator.connection.type`
 * is deprecated and often undefined; where it is missing the hook falls back
 * to `navigator.onLine` and treats online-but-unknown as `'wifi'` (a desktop
 * browser on an unknown link is the Station-mode case per feature.md §1:
 * "host on Wi-Fi/ethernet").
 */
function readWebKind(): NetworkKind {
  const conn =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { connection?: { effectiveType?: string; type?: string } })
          .connection
      : undefined;
  const effective = conn?.effectiveType;
  if (effective === 'slow-2g' || effective === '2g' || effective === '3g' || effective === '4g') {
    return 'cellular';
  }
  if (conn?.type === 'wifi') {
    return 'wifi';
  }
  if (conn?.type === 'ethernet') {
    return 'ethernet';
  }
  // No exposed connection type. Treat online-but-unknown as `'wifi'` and a
  // real offline as `'none'`.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'none';
  }
  return 'wifi';
}

/**
 * React hook that returns the host's current connectivity kind and the
 * `prefersStationMode` boolean the WifiSetup decision tree forks on.
 *
 * - Native: subscribes to `@react-native-community/netinfo` (an installed,
 *   previously-unused dependency). The listener is unsubscribed in cleanup
 *   so a re-render drop never stacks NetInfo subscriptions.
 * - Web: reads `navigator.connection` / `navigator.onLine` and re-evaluates
 *   on `online`/`offline` listeners attached once per mount.
 *
 * Returns a stable snapshot — the same `{ kind, prefersStationMode }` shape —
 * which only flips when the underlying kind actually changes.
 */
export function useNetworkStatus(): NetworkStatus {
  const [status, setStatus] = useState<NetworkStatus>(INITIAL);

  useEffect(() => {
    let active = true;

    if (Platform.OS === 'web') {
      const apply = () => {
        if (!active) {
          return;
        }
        const kind = readWebKind();
        setStatus((prev) =>
          prev.kind === kind
            ? prev
            : { kind, prefersStationMode: kind === 'wifi' || kind === 'ethernet' },
        );
      };
      apply();
      if (typeof window !== 'undefined') {
        window.addEventListener('online', apply);
        window.addEventListener('offline', apply);
      }
      return () => {
        active = false;
        if (typeof window !== 'undefined') {
          window.removeEventListener('online', apply);
          window.removeEventListener('offline', apply);
        }
      };
    }

    let unsubscribe: (() => void) | undefined;
    void NetInfo.fetch().then((state) => {
      if (!active) {
        return;
      }
      const kind = fromNetInfoType(state.type);
      setStatus({
        kind,
        prefersStationMode: kind === 'wifi' || kind === 'ethernet',
      });
    });
    unsubscribe = NetInfo.addEventListener((state) => {
      if (!active) {
        return;
      }
      const kind = fromNetInfoType(state.type);
      setStatus((prev) =>
        prev.kind === kind
          ? prev
          : { kind, prefersStationMode: kind === 'wifi' || kind === 'ethernet' },
      );
    });

    return () => {
      active = false;
      if (unsubscribe) {
        unsubscribe();
      }
    };
  }, []);

  return status;
}
