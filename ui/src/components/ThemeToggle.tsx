import React from 'react';
import { StyleSheet, Pressable, StyleProp, ViewStyle } from 'react-native';
import { Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useThemePreference } from '@/hooks/use-theme-preference';
import { mapIcon } from '@/constants/icons';

type ThemeToggleProps = {
  style?: StyleProp<ViewStyle>;
};

const ThemeToggle: React.FC<ThemeToggleProps> = ({ style }) => {
  const t = useThemeTokens();
  const { isDark, setPreference } = useThemePreference();

  const toggleTheme = () => {
    setPreference(isDark ? 'light' : 'dark');
  };

  return (
    <Pressable
      onPress={toggleTheme}
      style={[styles.button, style]}
      accessibilityLabel="Toggle theme"
    >
      <Icon
        source={mapIcon(isDark ? 'dark_mode' : 'light_mode')}
        size={22}
        color={t.onSurfaceVar}
      />
    </Pressable>
  );
};

const styles = StyleSheet.create({
  button: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export default ThemeToggle;
