import { useState, useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useColorScheme } from 'react-native';

const THEME_KEY = '@theme_preference';

export type ThemePreference = 'light' | 'dark' | 'system';

export function useThemePreference() {
  const systemColorScheme = useColorScheme();
  const [preference, setPreference] = useState<ThemePreference>('system');

  useEffect(() => {
    const loadPreference = async () => {
      try {
        const stored = await AsyncStorage.getItem(THEME_KEY);
        if (stored === 'light' || stored === 'dark' || stored === 'system') {
          setPreference(stored);
        }
      } catch (error) {
        console.error('Failed to load theme preference:', error);
      }
    };
    loadPreference();
  }, []);

  const savePreference = async (newPreference: ThemePreference) => {
    try {
      await AsyncStorage.setItem(THEME_KEY, newPreference);
      setPreference(newPreference);
    } catch (error) {
      console.error('Failed to save theme preference:', error);
    }
  };

  const isDark = preference === 'system' ? systemColorScheme === 'dark' : preference === 'dark';

  return { preference, setPreference: savePreference, isDark };
}
