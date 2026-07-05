import React, { useEffect, useMemo } from 'react';
import { Animated, Platform, View, StyleSheet } from 'react-native';
import { useThemeTokens } from '@/hooks/use-theme-tokens';

type StatusDotProps = {
  connected: boolean;
  pulse?: boolean;
  size?: number;
};

const useNativeDriver = Platform.OS !== 'web';

const StatusDot: React.FC<StatusDotProps> = ({ connected, pulse, size = 10 }) => {
  const t = useThemeTokens();
  const scale = useMemo(() => new Animated.Value(1), []);

  useEffect(() => {
    if (!connected || !pulse) {
      scale.setValue(1);
      return;
    }

    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(scale, { toValue: 1.4, duration: 700, useNativeDriver }),
        Animated.timing(scale, { toValue: 1, duration: 700, useNativeDriver }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [connected, pulse, scale]);

  const dotSize = size;
  const color = connected ? t.primary : t.outline;

  return (
    <View style={[styles.container, { width: dotSize + 4, height: dotSize + 4 }]}>
      {connected && pulse && (
        <Animated.View
          style={[
            styles.pulse,
            {
              width: dotSize + 4,
              height: dotSize + 4,
              borderRadius: (dotSize + 4) / 2,
              backgroundColor: t.primary,
              transform: [{ scale }],
              opacity: 0.3,
            },
          ]}
        />
      )}
      <View
        style={{
          width: dotSize,
          height: dotSize,
          borderRadius: dotSize / 2,
          backgroundColor: color,
        }}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  pulse: {
    position: 'absolute',
  },
});

export default StatusDot;
