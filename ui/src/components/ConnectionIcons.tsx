import React, { useEffect, useState } from 'react';
import { View, StyleSheet, Animated, ActivityIndicator } from 'react-native';
import { Icon } from 'react-native-paper';
import { useReduceMotion } from '@/hooks/use-reduce-motion';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { connectionModeOf, isWifiMode } from '@/utils/device-helpers';
import type { Device, ConnectionMode } from '@/types/device';

type ConnectionIconsProps = {
  device: Device;
  size?: number;
  gap?: number;
};

const BLINK_HALF_MS = 500;

/**
 * Exactly ONE transport glyph per device (exclusive-energy-modes):
 *  - Bluetooth mode → Bluetooth glyph, colored by `btState` (connecting keeps the
 *    existing blink; `sleeping` keeps the sleep glyph; error → red).
 *  - Wi-Fi mode → Wi-Fi glyph, colored by `wifiState` (dim before the HTTP
 *    surface is proven reachable, red on reachability error), with the
 *    existing green retry spinner while HTTP timeout retries are in flight.
 *  - While `connectionSwitch.state === 'switching'` the TARGET mode's glyph blinks
 *    (1 Hz opacity via the built-in `Animated` — seizure-safe, and
 *    `react-native-reanimated` is deliberately removed). With reduced motion
 *    on, the glyph stays solid and a small spinner conveys progress instead.
 */
const ConnectionIcons: React.FC<ConnectionIconsProps> = ({ device, size = 20, gap = 4 }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const [opacity] = useState(() => new Animated.Value(1));
  const reduceMotion = useReduceMotion();

  const { btState, wifiState, httpRetrying, connectionSwitch } = device;
  const connectionMode = connectionModeOf(device);
  const switching = connectionSwitch?.state === 'switching';
  // The glyph shown is the TARGET mode's while a switch runs, else the mode's.
  const glyphMode: ConnectionMode =
    switching && connectionSwitch ? connectionSwitch.target : connectionMode;
  const blinkRequested = switching || (glyphMode === 'bluetooth' && btState === 'connecting');
  const blinking = blinkRequested && !reduceMotion;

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
        isWifiMode(glyphMode) ? 'settings.modeSwitchingWifi' : 'settings.modeSwitchingBluetooth',
      )
    : null;

  // Reduced-motion substitute for the blink, and the HTTP-retry indicator —
  // one element, and at most one on screen: two of these would emit the same
  // `common.retrying` a11y label twice, which Playwright/Maestro cannot
  // disambiguate.
  const spinner = (
    <View accessibilityLabel={translate('common.retrying')} style={styles.iconWrap}>
      <ActivityIndicator size={Math.max(12, size - 4)} color={t.primary} />
    </View>
  );

  let glyph: string;
  let glyphColor: string;
  let glyphLabel: string;
  let showSpinner = switching && reduceMotion;

  if (isWifiMode(glyphMode)) {
    const wifiStateLabel =
      wifiState === 'error' ? translate('common.error') : translate('common.connected');
    glyph = 'wifi';
    glyphColor =
      wifiState === 'error' ? t.error : wifiState === 'connected' ? t.primary : t.onSurfaceVar;
    glyphLabel = switchingLabel ?? `${translate('common.wifi')} ${wifiStateLabel}`;
    showSpinner = showSpinner || httpRetrying === true;
  } else {
    // Bluetooth mode — Bluetooth side. Sleep glyph is terminal for the session.
    if (btState === 'sleeping' && !switching) {
      return (
        <View style={[styles.row, { gap }]}>
          <View accessibilityLabel={translate('common.sleeping')} style={styles.iconWrap}>
            <Icon source={mapIcon('sleep')} size={size} color={t.onSurfaceVar} />
          </View>
        </View>
      );
    }
    if (btState === 'disconnected' && !switching) {
      return <View style={{ width: size, height: size }} />;
    }
    const btStateLabel =
      btState === 'connecting'
        ? translate('common.connecting')
        : btState === 'error'
          ? translate('common.error')
          : translate('common.connected');
    glyph = 'bluetooth';
    glyphColor = btState === 'error' ? t.error : t.bluetooth;
    glyphLabel = switchingLabel ?? `${translate('common.bluetooth')} ${btStateLabel}`;
  }

  return (
    <View style={[styles.row, { gap }]}>
      <Animated.View accessibilityLabel={glyphLabel} style={[styles.iconWrap, { opacity }]}>
        <Icon source={mapIcon(glyph)} size={size} color={glyphColor} />
      </Animated.View>
      {showSpinner ? spinner : null}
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
