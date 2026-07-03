import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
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

const LocaleContext = createContext<LocaleContextType | null>(null);

export function LocaleProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState(() => {
    const deviceLocale = getLocales()[0]?.languageCode ?? 'en';
    return AVAILABLE_LOCALES.includes(deviceLocale as (typeof AVAILABLE_LOCALES)[number])
      ? deviceLocale
      : 'en';
  });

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

  useEffect(() => {
    const handleAppStateChange = (nextAppState: AppStateStatus) => {
      if (nextAppState === 'active') {
        const deviceLocale = getLocales()[0]?.languageCode ?? 'en';
        if (
          AVAILABLE_LOCALES.includes(deviceLocale as (typeof AVAILABLE_LOCALES)[number]) &&
          deviceLocale !== locale
        ) {
          setLocaleState(deviceLocale);
        }
      }
    };

    const subscription = AppState.addEventListener('change', handleAppStateChange);
    return () => subscription.remove();
  }, [locale]);

  const setLocale = useCallback((newLocale: string) => {
    if (AVAILABLE_LOCALES.includes(newLocale as (typeof AVAILABLE_LOCALES)[number])) {
      setLocaleState(newLocale);
    }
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
