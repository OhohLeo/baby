import React, { useEffect, useState } from 'react';
import { View, StyleSheet, Animated } from 'react-native';
import { Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { ConnectionState } from '@/types/device';

type ConnectionIconsProps = {
  btState: ConnectionState;
  /** @deprecated Wi-Fi icon is hidden for now; kept so callers compile unchanged. */
  wifiState?: ConnectionState;
  /** @deprecated Icon colour is driven by `btState` only. */
  paired?: boolean;
  size?: number;
  gap?: number;
};

const BLINK_HALF_MS = 500;

/**
 * Bluetooth connection iconography:
 *  - connecting — theme bluetooth blue, 1 s opacity blink;
 *  - connected  — solid bluetooth blue;
 *  - error      — theme error red;
 *  - sleeping   — `sleep` (moon) glyph, muted surface colour, "Sleeping (deep
 *    sleep)" a11y label (feature: BLE heartbeat & deep-sleep status);
 *  - disconnected — empty slot of the same size (no layout shift).
 * Wi-Fi icon is intentionally not rendered for now.
 */
const ConnectionIcons: React.FC<ConnectionIconsProps> = ({ btState, size = 20 }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const [opacity] = useState(() => new Animated.Value(1));

  useEffect(() => {
    if (btState !== 'connecting') {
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
  }, [btState, opacity]);

  if (btState === 'disconnected') {
    return <View style={{ width: size, height: size }} />;
  }

  if (btState === 'sleeping') {
    // §4 (Device-tile icon) — replace the Bluetooth glyph with the `sleep`
    // (moon) glyph when the device entered Deep Sleep. Same size×size slot as
    // the connected icon so no layout shift; same `styles.row` + `styles.iconWrap`
    // accelerators the connected branch uses, so the a11y label has the same
    // surface area as the connecting/connected/error images.
    const sleepLabel = translate('common.sleeping');
    return (
      <View style={styles.row}>
        <View accessibilityLabel={sleepLabel} style={styles.iconWrap}>
          <Icon source={mapIcon('sleep')} size={size} color={t.onSurfaceVar} />
        </View>
      </View>
    );
  }

  const color = btState === 'error' ? t.error : t.bluetooth;

  const stateLabel =
    btState === 'connecting'
      ? translate('common.connecting')
      : btState === 'error'
        ? translate('common.error')
        : translate('common.connected');
  const btLabel = `${translate('common.bluetooth')} ${stateLabel}`;

  return (
    <View style={styles.row}>
      <Animated.View accessibilityLabel={btLabel} style={[styles.iconWrap, { opacity }]}>
        <Icon source={mapIcon('bluetooth')} size={size} color={color} />
      </Animated.View>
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
