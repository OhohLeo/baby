import React, { useEffect, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Text } from 'react-native-paper';
import type { Device, ConnectionMode, ConnectionSwitchStep } from '@/types/device';
import type { NotifyPayload } from '@/types/notification';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { isLocalNetworkJoinSupported } from '@/services/network-binding';
import { switchToWifiDirect, switchToWifiNetwork } from '@/services/transport-switch';
import { requestSoftApRejoin } from '@/hooks/useSoftApJoin';
import { connectionModeOf, isWifiMode } from '@/utils/device-helpers';
import { canProvisionWifi } from '@/utils/wifi-provisioning';
import ConnectionSteps, {
  WIFI_HOTSPOT_STEPS,
  WIFI_STA_STEPS,
  BLUETOOTH_STEPS,
  MANUAL_STEPS,
  OFF_STEPS,
} from './ConnectionSteps';
import SoftApManualFallback from './SoftApManualFallback';
import WifiManualForm from './WifiManualForm';

/** How long the completed step list stays up before the modal closes itself. */
const CONNECTION_SUCCESS_HOLD_MS = 900;

function doneKey(target: ConnectionMode) {
  if (target === 'off') {
    return 'connectSteps.doneOff' as const;
  }
  return isWifiMode(target)
    ? ('connectSteps.doneWifi' as const)
    : ('connectSteps.doneBluetooth' as const);
}

function switchingKey(target: ConnectionMode) {
  if (target === 'off') {
    return 'settings.modeSwitchingOff' as const;
  }
  return isWifiMode(target)
    ? ('settings.modeSwitchingWifi' as const)
    : ('settings.modeSwitchingBluetooth' as const);
}

/** Which sequence of steps the current attempt walks. */
type SwitchPath = 'hotspot' | 'sta' | 'manual';

type ConnectionModalProps = {
  device: Device;
  onNotify: (payload: NotifyPayload) => void;
};

/**
 * Which route a target implies, given what the attempt has reported so far.
 *
 * `wifi_network` is ALWAYS the provisioning run now — the device stores no
 * credentials, so joining a network is always scan, pick, password — which makes
 * it independent of the stateful `path` below. A `joining` report can only come
 * from the hotspot route, so it corrects the list even if the attempt started
 * elsewhere (or the app restarted mid-flow).
 */
function pathFor(
  target: ConnectionMode,
  step: ConnectionSwitchStep | undefined,
  fallback: SwitchPath,
): SwitchPath {
  if (step === 'joining') {
    return 'hotspot';
  }
  if (target === 'wifi_network') {
    return 'manual';
  }
  return fallback;
}

function stepsFor(target: ConnectionMode, path: SwitchPath): ConnectionSwitchStep[] {
  if (target === 'off') {
    return OFF_STEPS;
  }
  if (target === 'bluetooth') {
    return BLUETOOTH_STEPS;
  }
  if (path === 'manual') {
    return MANUAL_STEPS;
  }
  return path === 'hotspot' ? WIFI_HOTSPOT_STEPS : WIFI_STA_STEPS;
}

/**
 * The one place a connection is established. Opening is DERIVED, not stateful:
 * `device.connectionSwitch` existing is what puts it on screen, so the picker only
 * has to dispatch the switch and every producer of that marker (the
 * orchestration, `useSoftApJoin`, a device-reported `SWITCH_FAILED:`) reaches
 * the user without a second wiring path.
 *
 * Blocking while the switch runs — there is no clean way to abort one
 * mid-flight, so offering a close button would only produce a lie. Two states
 * do carry buttons: a failure, and the network-choosing steps of a provisioning
 * run, where nothing has been asked of the device beyond a scan and the user
 * must be able to back out.
 *
 * It closes itself once the target mode is reached (after a short hold on the
 * completed list).
 *
 * On failure it owns EVERY remaining route: retry the hotspot, fall back to
 * home Wi-Fi, or provision by hand — the last of which is why the standalone
 * "Set up Wi-Fi" Settings section no longer exists.
 */
const ConnectionModal: React.FC<ConnectionModalProps> = ({ device, onNotify }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const { updateDevice } = useDevicesPanel();

  const hotspotCapable = isLocalNetworkJoinSupported();
  const [path, setPath] = useState<SwitchPath>(hotspotCapable ? 'hotspot' : 'sta');
  /**
   * The one piece of state here that is not derived. `connectionSwitch` is cleared
   * the instant the target mode is reached, so without a latch the modal would
   * vanish on success without ever showing the completed list. It holds the
   * finished attempt for `CONNECTION_SUCCESS_HOLD_MS`.
   */
  const [succeeded, setSucceeded] = useState<{
    target: ConnectionMode;
    steps: ConnectionSwitchStep[];
  } | null>(null);

  const sw = device.connectionSwitch;
  const effectivePath: SwitchPath = sw ? pathFor(sw.target, sw.step, path) : path;
  const steps = sw ? stepsFor(sw.target, effectivePath) : (succeeded?.steps ?? BLUETOOTH_STEPS);
  const target: ConnectionMode = sw?.target ?? succeeded?.target ?? 'wifi_network';
  const failed = sw?.state === 'failed';

  /**
   * Identity of the attempt, deliberately WITHOUT `step`: only appearing,
   * disappearing and failing change what the latch has to do, and every
   * `updateDevice` hands us a fresh `connectionSwitch` object, so comparing by
   * identity would re-run the adjustment on every step tick.
   */
  const switchKey = sw ? `${sw.target}:${sw.state}` : '';
  const [prevKey, setPrevKey] = useState(switchKey);
  const mode = connectionModeOf(device);

  // React's "adjusting state when props change" pattern rather than an effect:
  // a setState in an effect body costs an extra committed render (and trips
  // `react-hooks/set-state-in-effect`). Same idiom the old provisioning picker
  // used to clear its optimistic selection.
  if (prevKey !== switchKey) {
    setPrevKey(switchKey);
    if (sw != null) {
      // A fresh attempt (nothing was in flight) resets the assumed route back
      // to the platform default — the picker always starts there.
      if (prevKey === '') {
        setPath(isLocalNetworkJoinSupported() ? 'hotspot' : 'sta');
      }
      setSucceeded(null);
    } else if (prevKey.endsWith(':switching')) {
      // Cleared while a switch was RUNNING and the device is now in the mode
      // that switch was after — that is the success signal, and the only one.
      // A cancelled failure clears the same field and must not qualify.
      const prevTarget = prevKey.split(':')[0] as ConnectionMode;
      if (mode === prevTarget) {
        setSucceeded({
          target: prevTarget,
          // `sw` is already gone, so ask what the TARGET implies rather than
          // what the last render happened to be showing — otherwise a finished
          // provisioning run holds up the three-step automatic list.
          steps: stepsFor(prevTarget, pathFor(prevTarget, undefined, effectivePath)),
        });
      }
    }
  }

  useEffect(() => {
    if (succeeded === null) {
      return;
    }
    const timer = setTimeout(() => setSucceeded(null), CONNECTION_SUCCESS_HOLD_MS);
    return () => clearTimeout(timer);
  }, [succeeded]);

  const visible = sw != null || succeeded !== null;

  /** Abandon a failed attempt. Clearing the marker is what closes the modal. */
  const dismiss = () => {
    updateDevice(device.id, { connectionSwitch: undefined });
  };

  /**
   * Re-run the switch on the OTHER Wi-Fi route after a failure. Still offered
   * from here even though the picker now names both modes: this is the failure
   * the user is looking at, and making them dismiss it to re-pick would lose
   * the context of what just broke.
   */
  const retry = (preferHotspot: boolean) => {
    setPath(preferHotspot ? 'hotspot' : 'sta');
    if (preferHotspot) {
      void switchToWifiDirect(device, { updateDevice });
      return;
    }
    void switchToWifiNetwork(device, { updateDevice });
  };

  // The automatic join gave up: the credentials + instructions are the way in,
  // and the retry has to run inside `useSoftApJoin` (it owns the binding).
  const switchingToWifi = sw != null && isWifiMode(sw.target);
  const showApManualFallback =
    switchingToWifi && (device.apJoinState === 'manual' || device.apJoinState === 'unsupported');
  /**
   * The form appears on the failure, and then STAYS for the whole attempt it
   * starts — even though it renders nothing while the switch runs. It owns the
   * BLE subscription that `WIFI_READY:` / `WIFI_FAILED` arrive on, so gating
   * its mount on `failed` alone unmounted it the instant the user pressed
   * Connect and the device's answer was never heard: the modal sat on
   * "Asking the device to switch" forever.
   */
  // `effectivePath`, not `path`: a `wifi_network` attempt IS the provisioning
  // run from its first render, so the form has to be on screen straight away
  // rather than after a failure. A failed `wifi_direct` attempt still reaches it
  // through the second clause, which is how the hotspot route falls back to
  // provisioning the household network.
  const manualInFlight = effectivePath === 'manual' && switchingToWifi;
  /**
   * The user is still choosing a network — nothing has been asked of the device
   * beyond a scan. The modal is otherwise deliberately un-dismissable while a
   * switch runs (there is no clean way to abort one mid-flight, so a close
   * button would only lie), but that reasoning does not hold here: with the
   * provisioning run now STARTING in this state, having no way out would trap
   * the user the moment they picked the mode.
   */
  const userIsChoosing = sw?.step === 'scanning' || sw?.step === 'selecting';
  const showManualForm =
    switchingToWifi && (manualInFlight || (failed && canProvisionWifi(device)));
  const title = succeeded ? translate(doneKey(succeeded.target)) : translate(switchingKey(target));

  // Same early return as `DevicesSheet`: RN's `Modal` gates on `visible`, but
  // returning null keeps the subtree (and the manual form's BLE subscription)
  // from existing at all while there is nothing to show.
  if (!visible) {
    return null;
  }

  return (
    <Modal
      visible
      transparent
      // react-native-web has no native animation driver, so Modal's JS-based
      // animations are unreliable there (the surface can stay hidden even when
      // visible). Skip the animation on web; keep it on native. Same workaround
      // as `DevicesSheet`.
      animationType={Platform.OS === 'web' ? 'none' : 'fade'}
      onRequestClose={dismiss}
    >
      <View style={styles.overlay}>
        {/* The scrim exists ONLY on the failure state: while a switch is in
            flight there is nothing to dismiss to, and a tappable backdrop
            would promise an abort the device cannot honour. */}
        {failed ? (
          <Pressable
            style={[styles.scrim, { backgroundColor: t.scrim }]}
            onPress={dismiss}
            accessible
            accessibilityRole="button"
            accessibilityLabel={translate('common.close')}
          />
        ) : (
          <View style={[styles.scrim, { backgroundColor: t.scrim }]} />
        )}
        {/* No `accessibilityViewIsModal` here: RN's `Modal` already provides
            the modality, and the flag hides SIBLINGS from assistive tech —
            which would make the scrim, the only dismiss affordance on the
            failure state, unreachable. */}
        <View style={[styles.card, { backgroundColor: t.surface }]}>
          <Text style={[styles.title, { color: t.onSurface }]}>{title}</Text>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
            <ConnectionSteps
              steps={steps}
              current={sw?.step ?? 'requesting'}
              target={target}
              failed={failed}
              succeeded={succeeded !== null}
            />

            {failed ? (
              <Text style={[styles.error, { color: t.error }]}>
                {translate(
                  switchingToWifi && effectivePath === 'hotspot'
                    ? 'settings.hotspotFailedBody'
                    : 'settings.modeSwitchFailed',
                )}
              </Text>
            ) : null}

            {showApManualFallback ? (
              <View style={styles.block}>
                <SoftApManualFallback onRetry={() => requestSoftApRejoin(device.id)} />
              </View>
            ) : null}

            {showManualForm ? (
              <View style={styles.block}>
                <WifiManualForm
                  device={device}
                  onNotify={onNotify}
                  onSubmit={() => setPath('manual')}
                />
              </View>
            ) : null}
          </ScrollView>
          {failed || userIsChoosing ? (
            <View style={styles.actions}>
              <Button onPress={dismiss} accessibilityLabel={translate('common.cancel')}>
                {translate('common.cancel')}
              </Button>
              {failed && switchingToWifi ? (
                <Button
                  onPress={() => retry(false)}
                  accessibilityLabel={translate('settings.useHomeWifi')}
                >
                  {translate('settings.useHomeWifi')}
                </Button>
              ) : null}
              {failed && switchingToWifi && hotspotCapable ? (
                <Button
                  onPress={() => retry(true)}
                  accessibilityLabel={translate('settings.retryHotspot')}
                >
                  {translate('settings.retryHotspot')}
                </Button>
              ) : null}
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  scrim: {
    ...StyleSheet.absoluteFill,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    maxHeight: '80%',
    borderRadius: 28,
    padding: 24,
    gap: 16,
  },
  title: {
    fontSize: 22,
    lineHeight: 28,
  },
  scroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  content: {
    gap: 16,
  },
  error: {
    fontSize: 14,
    lineHeight: 20,
  },
  block: {
    gap: 12,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 8,
  },
});

export default ConnectionModal;
