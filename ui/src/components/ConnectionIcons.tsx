import React, { useEffect, useState } from 'react';
import { View, StyleSheet, Animated } from 'react-native';
import { Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { ConnectionState } from '@/types/device';

type ConnectionIconsProps = {
  btState: ConnectionState;
  /** When `'connected'`, a Wi-Fi glyph is shown beside the Bluetooth icon. */
  wifiState?: ConnectionState;
  size?: number;
  gap?: number;
};

const BLINK_HALF_MS = 500;

/**
 * Connection iconography:
 *  - Bluetooth: connecting (blink) / connected / error / sleeping / disconnected;
 *  - Wi-Fi: shown only when `wifiState === 'connected'` (signals the device is
 *    on a network after provisioning).
 */
const ConnectionIcons: React.FC<ConnectionIconsProps> = ({
  btState,
  wifiState,
  size = 20,
  gap = 4,
}) => {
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

  const showWifi = wifiState === 'connected';
  const wifiLabel = `${translate('common.wifi')} ${translate('common.connected')}`;

  if (btState === 'disconnected' && !showWifi) {
    return <View style={{ width: size, height: size }} />;
  }

  if (btState === 'sleeping') {
    const sleepLabel = translate('common.sleeping');
    return (
      <View style={[styles.row, { gap }]}>
        <View accessibilityLabel={sleepLabel} style={styles.iconWrap}>
          <Icon source={mapIcon('sleep')} size={size} color={t.onSurfaceVar} />
        </View>
        {showWifi ? (
          <View accessibilityLabel={wifiLabel} style={styles.iconWrap}>
            <Icon source={mapIcon('wifi')} size={size} color={t.primary} />
          </View>
        ) : null}
      </View>
    );
  }

  if (btState === 'disconnected' && showWifi) {
    return (
      <View style={[styles.row, { gap }]}>
        <View style={{ width: size, height: size }} />
        <View accessibilityLabel={wifiLabel} style={styles.iconWrap}>
          <Icon source={mapIcon('wifi')} size={size} color={t.primary} />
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
    <View style={[styles.row, { gap }]}>
      <Animated.View accessibilityLabel={btLabel} style={[styles.iconWrap, { opacity }]}>
        <Icon source={mapIcon('bluetooth')} size={size} color={color} />
      </Animated.View>
      {showWifi ? (
        <View accessibilityLabel={wifiLabel} style={styles.iconWrap}>
          <Icon source={mapIcon('wifi')} size={size} color={t.primary} />
        </View>
      ) : null}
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
