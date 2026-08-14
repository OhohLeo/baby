import React from 'react';
import { StyleSheet } from 'react-native';
import { SegmentedButtons } from 'react-native-paper';
import { useLocale } from '@/contexts/LocaleContext';

const AVAILABLE_LOCALES = ['en', 'fr'] as const;

type AvailableLocale = (typeof AVAILABLE_LOCALES)[number];

/**
 * Settings "Language" control.
 *
 * This used to be a nav-rail icon that CYCLED the locale on every tap. Two
 * problems with that: a rail is a list of destinations and a language is not
 * one, and a cycling button never shows which languages exist — you found the
 * second one by pressing until the interface changed. A segmented picker states
 * the whole set and which one is active.
 *
 * `SegmentedButtons`, so it reads as the same kind of control as the connection
 * mode picker directly above it. Labels are autonyms and stay untranslated.
 */
const LanguageSection: React.FC = () => {
  const { locale, setLocale, t: translate } = useLocale();

  // An unrecognised persisted locale must not leave every segment unselected:
  // the app itself falls back to English, so the control says English too.
  const current: AvailableLocale = AVAILABLE_LOCALES.includes(locale as AvailableLocale)
    ? (locale as AvailableLocale)
    : 'en';

  return (
    <SegmentedButtons
      style={styles.picker}
      value={current}
      onValueChange={(value) => setLocale(value as AvailableLocale)}
      buttons={[
        {
          value: 'en',
          label: translate('settings.languageEnglish'),
          accessibilityLabel: translate('settings.languageEnglish'),
        },
        {
          value: 'fr',
          label: translate('settings.languageFrench'),
          accessibilityLabel: translate('settings.languageFrench'),
        },
      ]}
    />
  );
};

const styles = StyleSheet.create({
  picker: {
    marginBottom: 16,
  },
});

export default LanguageSection;
