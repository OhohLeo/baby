import React from 'react';
import { Pressable, StyleProp, ViewStyle } from 'react-native';
import { Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useThemePreference } from '@/hooks/use-theme-preference';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { iconButtonStyles } from '@/constants/icon-button';

type ThemeToggleProps = {
  style?: StyleProp<ViewStyle>;
};

const ThemeToggle: React.FC<ThemeToggleProps> = ({ style }) => {
  const t = useThemeTokens();
  const { isDark, setPreference } = useThemePreference();
  const { t: translate } = useLocale();

  const toggleTheme = () => {
    setPreference(isDark ? 'light' : 'dark');
  };

  return (
    <Pressable
      onPress={toggleTheme}
      style={[iconButtonStyles.button, style]}
      accessibilityLabel={translate('nav.toggleTheme')}
    >
      <Icon
        source={mapIcon(isDark ? 'dark_mode' : 'light_mode')}
        size={22}
        color={t.onSurfaceVar}
      />
    </Pressable>
  );
};

export default ThemeToggle;
