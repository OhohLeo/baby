import React, { useEffect, useState } from 'react';
import { View, StyleSheet, Animated, ActivityIndicator, AccessibilityInfo } from 'react-native';
import { Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { energyModeOf } from '@/utils/device-helpers';
import type { Device, EnergyMode } from '@/types/device';

type ConnectionIconsProps = {
  device: Device;
  size?: number;
  gap?: number;
};

const BLINK_HALF_MS = 500;

/**
 * Exactly ONE transport glyph per device (exclusive-energy-modes):
 *  - Low energy → Bluetooth glyph, colored by `btState` (connecting keeps the
 *    existing blink; `sleeping` keeps the sleep glyph; error → red).
 *  - High energy → Wi-Fi glyph, colored by `wifiState` (dim before the HTTP
 *    surface is proven reachable, red on reachability error), with the
 *    existing green retry spinner while HTTP timeout retries are in flight.
 *  - While `energySwitch.state === 'switching'` the TARGET mode's glyph blinks
 *    (1 Hz opacity via the built-in `Animated` — seizure-safe, and
 *    `react-native-reanimated` is deliberately removed). With reduced motion
 *    on, the glyph stays solid and a small spinner conveys progress instead.
 */
const ConnectionIcons: React.FC<ConnectionIconsProps> = ({ device, size = 20, gap = 4 }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const [opacity] = useState(() => new Animated.Value(1));
  const [reduceMotion, setReduceMotion] = useState(false);

  const { btState, wifiState, httpRetrying, energySwitch } = device;
  const energyMode = energyModeOf(device);
  const switching = energySwitch?.state === 'switching';
  // The glyph shown is the TARGET mode's while a switch runs, else the mode's.
  const glyphMode: EnergyMode = switching && energySwitch ? energySwitch.target : energyMode;
  const blinkRequested = switching || (glyphMode === 'low' && btState === 'connecting');
  const blinking = blinkRequested && !reduceMotion;

  useEffect(() => {
    let mounted = true;
    // Optional-call guarded: react-native-web stubs vary by version, and a
    // missing implementation must degrade to "motion allowed", not crash.
    void AccessibilityInfo.isReduceMotionEnabled?.()?.then((enabled) => {
      if (mounted) {
        setReduceMotion(enabled);
      }
    });
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);

  useEffect(() => {
    if (!blinking) {
      opacity.stopAnimation();
      opacity.setValue(1);
      return;
    }
    const blink = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 0.2,
          duration: BLINK_HALF_MS,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: BLINK_HALF_MS,
          useNativeDriver: true,
        }),
      ]),
    );
    blink.start();
    return () => {
      blink.stop();
      opacity.stopAnimation();
      opacity.setValue(1);
    };
  }, [blinking, opacity]);

  const switchingLabel = switching
    ? translate(
        glyphMode === 'high' ? 'settings.energySwitchingHigh' : 'settings.energySwitchingLow',
      )
    : null;

  // Reduced-motion substitute for the blink: solid glyph + small spinner.
  const switchingSpinner =
    switching && reduceMotion ? (
      <View accessibilityLabel={translate('common.retrying')} style={styles.iconWrap}>
        <ActivityIndicator size={Math.max(12, size - 4)} color={t.primary} />
      </View>
    ) : null;

  if (glyphMode === 'high') {
    const wifiColor =
      wifiState === 'error' ? t.error : wifiState === 'connected' ? t.primary : t.onSurfaceVar;
    const wifiStateLabel =
      wifiState === 'error' ? translate('common.error') : translate('common.connected');
    const wifiLabel = switchingLabel ?? `${translate('common.wifi')} ${wifiStateLabel}`;
    return (
      <View style={[styles.row, { gap }]}>
        <Animated.View accessibilityLabel={wifiLabel} style={[styles.iconWrap, { opacity }]}>
          <Icon source={mapIcon('wifi')} size={size} color={wifiColor} />
        </Animated.View>
        {switchingSpinner}
        {httpRetrying ? (
          <View accessibilityLabel={translate('common.retrying')} style={styles.iconWrap}>
            <ActivityIndicator size={Math.max(12, size - 4)} color={t.primary} />
          </View>
        ) : null}
      </View>
    );
  }

  // Low energy — Bluetooth side. Sleep glyph is terminal for the session.
  if (btState === 'sleeping' && !switching) {
    const sleepLabel = translate('common.sleeping');
    return (
      <View style={[styles.row, { gap }]}>
        <View accessibilityLabel={sleepLabel} style={styles.iconWrap}>
          <Icon source={mapIcon('sleep')} size={size} color={t.onSurfaceVar} />
        </View>
      </View>
    );
  }

  if (btState === 'disconnected' && !switching) {
    return <View style={{ width: size, height: size }} />;
  }

  const btColor = btState === 'error' ? t.error : t.bluetooth;
  const btStateLabel =
    btState === 'connecting'
      ? translate('common.connecting')
      : btState === 'error'
        ? translate('common.error')
        : translate('common.connected');
  const btLabel = switchingLabel ?? `${translate('common.bluetooth')} ${btStateLabel}`;

  return (
    <View style={[styles.row, { gap }]}>
      <Animated.View accessibilityLabel={btLabel} style={[styles.iconWrap, { opacity }]}>
        <Icon source={mapIcon('bluetooth')} size={size} color={btColor} />
      </Animated.View>
      {switchingSpinner}
    </View>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  iconWrap: {
    // Wrapper exposes the a11y label and hosts the blink opacity animation.
  },
});

export default ConnectionIcons;
