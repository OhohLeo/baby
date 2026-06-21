import React from 'react';
import { View, StyleSheet, Pressable } from 'react-native';
import { Text, Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useThemePreference, ThemePreference } from '@/hooks/use-theme-preference';
import { mapIcon } from '@/constants/icons';

type ThemeToggleProps = {
  onToggle?: () => void;
};

const preferenceLabel: Record<ThemePreference, string> = {
  light: 'Light',
  dark: 'Dark',
  system: 'System',
};

const ThemeToggle: React.FC<ThemeToggleProps> = ({ onToggle }) => {
  const t = useThemeTokens();
  const { preference, isDark, setPreference } = useThemePreference();

  const cyclePreference = () => {
    if (onToggle) {
      onToggle();
      return;
    }
    const order: ThemePreference[] = ['light', 'dark', 'system'];
    const next = order[(order.indexOf(preference) + 1) % order.length];
    setPreference(next);
  };

  return (
    <View style={styles.row}>
      <Icon source={mapIcon('contrast')} size={20} color={t.onSurfaceVar} />
      <View style={styles.textBlock}>
        <Text style={[styles.title, { color: t.onSurface }]}>Theme</Text>
        <Text style={[styles.subtitle, { color: t.onSurfaceVar }]}>
          {preferenceLabel[preference]}
        </Text>
      </View>
      <Pressable
        onPress={cyclePreference}
        style={[
          styles.switch,
          {
            backgroundColor: isDark ? t.primary : 'transparent',
            borderColor: isDark ? t.primary : t.outline,
          },
        ]}
        accessibilityLabel="Toggle theme"
      >
        <View
          style={[
            styles.knob,
            {
              top: 3,
              left: isDark ? 24 : 4,
              width: isDark ? 22 : 16,
              height: isDark ? 22 : 16,
              backgroundColor: isDark ? t.onPrimary : t.outline,
            },
          ]}
        >
          {isDark && <Icon source={mapIcon('dark_mode')} size={13} color={t.primary} />}
        </View>
      </Pressable>
    </View>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 14,
    paddingHorizontal: 18,
  },
  textBlock: {
    flex: 1,
  },
  title: {
    fontSize: 15,
    lineHeight: 18,
  },
  subtitle: {
    fontSize: 13,
    marginTop: 3,
  },
  switch: {
    width: 52,
    height: 32,
    borderRadius: 16,
    borderWidth: 2,
    justifyContent: 'center',
  },
  knob: {
    position: 'absolute',
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export default ThemeToggle;
