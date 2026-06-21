import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text, ActivityIndicator, Icon } from 'react-native-paper';
import { ConnectionPhase, Transport } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { mapIcon } from '@/constants/icons';

type ConnectStepsProps = {
  phase: ConnectionPhase;
  transport: Transport;
};

const STEP_DEFS = {
  detecting: {
    icon: 'bluetooth_searching',
    label: 'Detecting equipment',
    sub: 'Searching over Bluetooth',
  },
  wifi: {
    icon: 'wifi',
    label: 'Linking over Wi-Fi',
    sub: 'Bluetooth triggers the Wi-Fi link',
  },
  wifiDirect: {
    icon: 'wifi',
    label: 'Connecting over Wi-Fi',
    sub: 'Direct Wi-Fi link',
  },
  done: {
    icon: 'check_circle',
    label: 'Connected',
    sub: 'Equipment ready',
  },
};

const ConnectSteps: React.FC<ConnectStepsProps> = ({ phase, transport }) => {
  const t = useThemeTokens();
  const order =
    transport === 'bluetooth'
      ? (['detecting', 'wifi', 'done'] as const)
      : (['wifiDirect', 'done'] as const);

  const currentIndex = (() => {
    if (phase === 'done') return order.length;
    if (phase === 'detecting') return 0;
    if (phase === 'wifi') return transport === 'bluetooth' ? 1 : 0;
    return -1;
  })();

  return (
    <View style={styles.container}>
      {order.map((key, index) => {
        const done = index < currentIndex || phase === 'done';
        const active = index === currentIndex && phase !== 'done';
        const def =
          key === 'wifiDirect'
            ? { ...STEP_DEFS.wifiDirect }
            : STEP_DEFS[key as keyof typeof STEP_DEFS];
        const isLast = index === order.length - 1;
        const circleBg = done ? t.primary : active ? t.secCont : t.surface2;

        return (
          <View key={key} style={styles.stepRow}>
            <View style={styles.stepRail}>
              <View style={[styles.circle, { backgroundColor: circleBg }]}>
                {done ? (
                  <Icon source={mapIcon('check')} size={18} color={t.onPrimary} />
                ) : active ? (
                  <ActivityIndicator size={15} color={t.onSecCont} />
                ) : (
                  <Icon source={mapIcon(def.icon)} size={16} color={t.onSurfaceVar} />
                )}
              </View>
              {!isLast && (
                <View
                  style={[styles.connector, { backgroundColor: done ? t.primary : t.outlineVar }]}
                />
              )}
            </View>
            <View style={[styles.stepContent, !isLast && styles.stepContentSpaced]}>
              <Text
                style={[styles.stepLabel, { color: done || active ? t.onSurface : t.onSurfaceVar }]}
              >
                {def.label}
              </Text>
              <Text style={[styles.stepSub, { color: t.onSurfaceVar }]}>{def.sub}</Text>
            </View>
          </View>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flexDirection: 'column',
  },
  stepRow: {
    flexDirection: 'row',
    gap: 14,
    alignItems: 'flex-start',
  },
  stepRail: {
    alignItems: 'center',
    alignSelf: 'stretch',
  },
  circle: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  connector: {
    flex: 1,
    width: 2,
    minHeight: 16,
    marginVertical: 2,
  },
  stepContent: {
    flex: 1,
    paddingTop: 4,
  },
  stepContentSpaced: {
    paddingBottom: 14,
  },
  stepLabel: {
    fontSize: 14,
    fontWeight: '500',
    lineHeight: 17,
  },
  stepSub: {
    fontSize: 12,
    marginTop: 3,
    lineHeight: 16,
  },
});

export default ConnectSteps;
