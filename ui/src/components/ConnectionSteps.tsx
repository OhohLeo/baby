import React from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { Icon, Text } from 'react-native-paper';
import type { ConnectionMode, ConnectionSwitchStep } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { isWifiMode } from '@/utils/device-helpers';

/**
 * The step sequences the connection modal walks. They are exported because the
 * modal picks between them from the path it actually took (hotspot vs station
 * vs the manual fallback), and the tests assert against the same lists rather
 * than re-typing them.
 */
export const WIFI_HOTSPOT_STEPS: ConnectionSwitchStep[] = [
  'requesting',
  'bringUp',
  'joining',
  'verifying',
];
export const WIFI_STA_STEPS: ConnectionSwitchStep[] = ['requesting', 'bringUp', 'verifying'];
export const BLUETOOTH_STEPS: ConnectionSwitchStep[] = ['requesting', 'bringUp', 'verifying'];
/**
 * Sleeping has exactly one leg: ask, and the device is gone. There is no
 * bring-up to wait on and nothing to verify — the link dying IS the success.
 */
export const OFF_STEPS: ConnectionSwitchStep[] = ['requesting'];
export const MANUAL_STEPS: ConnectionSwitchStep[] = [
  'scanning',
  'selecting',
  'requesting',
  'bringUp',
  'verifying',
];

type ConnectionStepsProps = {
  steps: ConnectionSwitchStep[];
  /** The row the flow is on. Ignored when `succeeded`. */
  current: ConnectionSwitchStep;
  target: ConnectionMode;
  /** `current` broke — paint it as the failure and stop the spinner. */
  failed?: boolean;
  /** Terminal success: every row reads as complete. */
  succeeded?: boolean;
};

/**
 * The `requesting` / `bringUp` / `verifying` legs mean different things in each
 * direction ("starting Wi-Fi" vs "restarting Bluetooth"), so their copy is
 * keyed by target; the rest exist in one direction only. Spelled as a literal
 * union so the `connectSteps.<key>` / `<key>Sub` lookups stay type-checked
 * against the dictionary instead of degrading to `string`.
 */
type StepLabelKey =
  | 'requestingOff'
  | 'requestingWifi'
  | 'requestingBluetooth'
  | 'bringUpWifi'
  | 'bringUpBluetooth'
  | 'verifyingWifi'
  | 'verifyingBluetooth'
  | 'joining'
  | 'scanning'
  | 'selecting';

function labelKeyOf(step: ConnectionSwitchStep, target: ConnectionMode): StepLabelKey {
  // Sleeping only ever reaches `requesting`, and reads nothing like a switch —
  // "asking the device to switch (over Wi-Fi)" would be actively wrong.
  if (target === 'off') {
    return 'requestingOff';
  }
  const suffix = isWifiMode(target) ? 'Wifi' : 'Bluetooth';
  switch (step) {
    case 'requesting':
      return `requesting${suffix}`;
    case 'bringUp':
      return `bringUp${suffix}`;
    case 'verifying':
      return `verifying${suffix}`;
    default:
      return step;
  }
}

/**
 * Vertical progress list for a connection-mode switch — one row per step, with a
 * check behind, a spinner on, and a dim circle ahead of the current one. This
 * is the whole reason the switch carries a `step`: without it the user watches
 * a single "Switching…" spinner with no idea which leg is slow or which one
 * broke.
 */
const ConnectionSteps: React.FC<ConnectionStepsProps> = ({
  steps,
  current,
  target,
  failed,
  succeeded,
}) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();

  // A step the orchestration never reports for this path (a stale `joining`
  // after the user fell back to home Wi-Fi, say) must not blank the list —
  // treat it as "at the start" rather than -1.
  const currentIndex = Math.max(steps.indexOf(current), 0);

  return (
    <View style={styles.list}>
      {steps.map((step, index) => {
        const done = succeeded || index < currentIndex;
        const active = !succeeded && index === currentIndex;
        const broke = active && failed === true;
        const labelKey = labelKeyOf(step, target);
        const title = translate(`connectSteps.${labelKey}`);

        return (
          <View key={step} style={styles.row}>
            <View style={styles.glyph}>
              {active && !broke ? (
                <ActivityIndicator size={18} color={t.primary} />
              ) : (
                <Icon
                  source={mapIcon(broke ? 'error' : done ? 'check_circle' : 'circle_outline')}
                  size={18}
                  color={broke ? t.error : done ? t.primary : t.outline}
                />
              )}
            </View>
            <View style={styles.text}>
              {/* The label doubles as the E2E selector — Maestro and Playwright
                  both match on this copy, so it carries the a11y label too. */}
              <Text
                accessibilityLabel={title}
                style={[
                  styles.title,
                  { color: broke ? t.error : done || active ? t.onSurface : t.onSurfaceVar },
                ]}
              >
                {title}
              </Text>
              {active ? (
                <Text style={[styles.sub, { color: t.onSurfaceVar }]}>
                  {translate(`connectSteps.${labelKey}Sub`)}
                </Text>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  list: {
    gap: 14,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  glyph: {
    width: 18,
    height: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  text: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontSize: 14,
    fontWeight: '500',
  },
  sub: {
    fontSize: 13,
    lineHeight: 18,
  },
});

export default ConnectionSteps;
