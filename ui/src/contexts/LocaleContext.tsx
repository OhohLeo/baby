import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getLocales } from 'expo-localization';
import { I18n } from 'i18n-js';
import { translations } from '@/i18n/translations';
import type { Key } from '@/i18n/translations';

type LocaleContextType = {
  locale: string;
  setLocale: (locale: string) => void;
  t: (key: Key, options?: Record<string, string | number>) => string;
};

const AVAILABLE_LOCALES = ['en', 'fr'] as const;

const LOCALE_KEY = '@locale';

/** The device's language, if we ship it; English otherwise. */
function readDeviceLocale(): string {
  const deviceLocale = getLocales()[0]?.languageCode ?? 'en';
  return AVAILABLE_LOCALES.includes(deviceLocale as (typeof AVAILABLE_LOCALES)[number])
    ? deviceLocale
    : 'en';
}

const LocaleContext = createContext<LocaleContextType | null>(null);

/**
 * Two-level, exactly like `ThemePreferenceContext`: an explicit choice is
 * remembered and wins; with no choice on record the app follows the device.
 *
 * The explicit half is new. The language used to be derived from the device on
 * every launch and never stored, and the foreground listener below actively
 * overwrote whatever the user had picked the next time the app came back — so
 * an in-app choice lasted until you switched apps. That was survivable while
 * this was a rail button that cycled languages; it is not, now that it is a
 * *setting*, which is a promise that the choice sticks.
 */
export function LocaleProvider({ children }: { children: React.ReactNode }) {
  // `null` means "follow the device" — the counterpart of ThemePreference's
  // 'system'. Loaded asynchronously, so the device language is what shows for
  // the first frame either way.
  const [chosenLocale, setChosenLocale] = useState<string | null>(null);
  const [deviceLocale, setDeviceLocale] = useState(readDeviceLocale);

  useEffect(() => {
    const loadLocale = async () => {
      try {
        const stored = await AsyncStorage.getItem(LOCALE_KEY);
        if (
          stored !== null &&
          AVAILABLE_LOCALES.includes(stored as (typeof AVAILABLE_LOCALES)[number])
        ) {
          setChosenLocale(stored);
        }
      } catch (error) {
        console.error('Failed to load locale preference:', error);
      }
    };
    loadLocale();
  }, []);

  const locale = chosenLocale ?? deviceLocale;

  const i18n = useMemo(
    () =>
      new I18n(translations, {
        locale,
        defaultLocale: 'en',
        enableFallback: true,
        missingBehavior: 'guess',
      }),
    [locale],
  );

  // The user can change the device language while we are backgrounded. Re-read
  // it on the way back in — but only RECORD it; whether it is used depends on
  // `chosenLocale` above. This listener used to assign the locale outright,
  // which is what discarded the in-app choice on every app switch.
  useEffect(() => {
    const handleAppStateChange = (nextAppState: AppStateStatus) => {
      if (nextAppState === 'active') {
        setDeviceLocale(readDeviceLocale());
      }
    };

    const subscription = AppState.addEventListener('change', handleAppStateChange);
    return () => subscription.remove();
  }, []);

  const setLocale = useCallback((newLocale: string) => {
    if (!AVAILABLE_LOCALES.includes(newLocale as (typeof AVAILABLE_LOCALES)[number])) {
      return;
    }
    setChosenLocale(newLocale);
    AsyncStorage.setItem(LOCALE_KEY, newLocale).catch((error: unknown) => {
      // Non-fatal: the language still changes for this session.
      console.error('Failed to save locale preference:', error);
    });
  }, []);

  const t = useCallback(
    (key: Key, options?: Record<string, string | number>) => {
      return i18n.t(key, options);
    },
    [i18n],
  );

  const value = useMemo(() => ({ locale, setLocale, t }), [locale, setLocale, t]);

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale(): LocaleContextType {
  const ctx = useContext(LocaleContext);
  if (!ctx) {
    throw new Error('useLocale must be used within LocaleProvider');
  }
  return ctx;
}
