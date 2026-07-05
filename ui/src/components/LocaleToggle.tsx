import React from 'react';
import { Pressable, StyleProp, ViewStyle } from 'react-native';
import { Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import { iconButtonStyles } from '@/constants/icon-button';

const AVAILABLE_LOCALES = ['en', 'fr'] as const;

type LocaleToggleProps = {
  style?: StyleProp<ViewStyle>;
};

const LocaleToggle: React.FC<LocaleToggleProps> = ({ style }) => {
  const t = useThemeTokens();
  const { locale, setLocale, t: translate } = useLocale();

  const cycleLocale = () => {
    const currentIndex = AVAILABLE_LOCALES.indexOf(locale as (typeof AVAILABLE_LOCALES)[number]);
    const nextIndex = (currentIndex + 1) % AVAILABLE_LOCALES.length;
    setLocale(AVAILABLE_LOCALES[nextIndex]);
  };

  return (
    <Pressable
      onPress={cycleLocale}
      style={[iconButtonStyles.button, style]}
      accessibilityLabel={translate('nav.switchLanguage')}
    >
      <Icon source={mapIcon('translate')} size={22} color={t.onSurfaceVar} />
    </Pressable>
  );
};

export default LocaleToggle;
