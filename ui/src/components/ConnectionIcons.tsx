import React, { useEffect, useState } from 'react';
import { View, StyleSheet, Animated, ActivityIndicator } from 'react-native';
import { Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { ConnectionState } from '@/types/device';

type ConnectionIconsProps = {
  btState: ConnectionState;
  /** `'connected'` (green) or `'error'` (red) shows a Wi-Fi glyph beside BT. */
  wifiState?: ConnectionState;
  /** Green spinner to the right of Wi-Fi while HTTP timeout retries are in flight. */
  httpRetrying?: boolean;
  size?: number;
  gap?: number;
};

const BLINK_HALF_MS = 500;

function WifiGlyphs({
  showWifi,
  wifiColor,
  wifiLabel,
  httpRetrying,
  retryLabel,
  size,
  gap,
  primary,
}: {
  showWifi: boolean;
  wifiColor: string;
  wifiLabel: string;
  httpRetrying: boolean;
  retryLabel: string;
  size: number;
  gap: number;
  primary: string;
}) {
  if (!showWifi && !httpRetrying) {
    return null;
  }
  return (
    <View style={[styles.row, { gap }]}>
      {showWifi ? (
        <View accessibilityLabel={wifiLabel} style={styles.iconWrap}>
          <Icon source={mapIcon('wifi')} size={size} color={wifiColor} />
        </View>
      ) : null}
      {httpRetrying ? (
        <View accessibilityLabel={retryLabel} style={styles.iconWrap}>
          <ActivityIndicator size={Math.max(12, size - 4)} color={primary} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * Connection iconography:
 *  - Bluetooth: connecting (blink) / connected / error / sleeping / disconnected;
 *  - Wi-Fi: shown when the device has associated (`WIFI_READY` → green
 *    `connected`) or host HTTP is failing while still associated (red `error`);
 *  - HTTP retry: green spinner to the right of Wi-Fi during timeout retries.
 */
const ConnectionIcons: React.FC<ConnectionIconsProps> = ({
  btState,
  wifiState,
  httpRetrying = false,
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

  const showWifi = wifiState === 'connected' || wifiState === 'error';
  const wifiColor = wifiState === 'error' ? t.error : t.primary;
  const wifiStateLabel =
    wifiState === 'error' ? translate('common.error') : translate('common.connected');
  const wifiLabel = `${translate('common.wifi')} ${wifiStateLabel}`;
  const retryLabel = translate('common.retrying');

  const wifiBlock = (
    <WifiGlyphs
      showWifi={showWifi}
      wifiColor={wifiColor}
      wifiLabel={wifiLabel}
      httpRetrying={httpRetrying}
      retryLabel={retryLabel}
      size={size}
      gap={gap}
      primary={t.primary}
    />
  );

  if (btState === 'disconnected' && !showWifi && !httpRetrying) {
    return <View style={{ width: size, height: size }} />;
  }

  if (btState === 'sleeping') {
    const sleepLabel = translate('common.sleeping');
    return (
      <View style={[styles.row, { gap }]}>
        <View accessibilityLabel={sleepLabel} style={styles.iconWrap}>
          <Icon source={mapIcon('sleep')} size={size} color={t.onSurfaceVar} />
        </View>
        {wifiBlock}
      </View>
    );
  }

  if (btState === 'disconnected' && (showWifi || httpRetrying)) {
    return (
      <View style={[styles.row, { gap }]}>
        <View style={{ width: size, height: size }} />
        {wifiBlock}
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
      {wifiBlock}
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
