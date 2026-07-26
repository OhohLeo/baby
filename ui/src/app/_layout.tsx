import { Slot } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { PaperProvider, MD3LightTheme, MD3DarkTheme } from 'react-native-paper';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AppShell from '@/components/AppShell';
import { ToastHost } from '@/components/ToastHost';
import { TOKENS } from '@/constants/theme';
import { ThemePreferenceProvider, useThemePreference } from '@/hooks/use-theme-preference';
import { LocaleProvider } from '@/contexts/LocaleContext';

const paperSettings = {
  icon: (props: React.ComponentProps<typeof MaterialCommunityIcons>) => (
    <MaterialCommunityIcons {...props} />
  ),
};

const lightTheme = {
  ...MD3LightTheme,
  colors: {
    ...MD3LightTheme.colors,
    background: TOKENS.light.bg,
    primary: TOKENS.light.primary,
    onPrimary: TOKENS.light.onPrimary,
    primaryContainer: TOKENS.light.primaryCont,
    onPrimaryContainer: TOKENS.light.onPrimaryCont,
    secondaryContainer: TOKENS.light.secCont,
    onSecondaryContainer: TOKENS.light.onSecCont,
    surface: TOKENS.light.surface,
    onSurface: TOKENS.light.onSurface,
    onSurfaceVariant: TOKENS.light.onSurfaceVar,
    outline: TOKENS.light.outline,
    outlineVariant: TOKENS.light.outlineVar,
    error: TOKENS.light.error,
    errorContainer: TOKENS.light.errorCont,
    onErrorContainer: TOKENS.light.onErrorCont,
    backdrop: TOKENS.light.scrim,
    elevation: {
      level0: 'transparent',
      level1: TOKENS.light.surface1,
      level2: TOKENS.light.surface2,
      level3: TOKENS.light.surfaceHi,
      level4: TOKENS.light.surface,
      level5: TOKENS.light.surface,
    },
  },
};

const darkTheme = {
  ...MD3DarkTheme,
  colors: {
    ...MD3DarkTheme.colors,
    background: TOKENS.dark.bg,
    primary: TOKENS.dark.primary,
    onPrimary: TOKENS.dark.onPrimary,
    primaryContainer: TOKENS.dark.primaryCont,
    onPrimaryContainer: TOKENS.dark.onPrimaryCont,
    secondaryContainer: TOKENS.dark.secCont,
    onSecondaryContainer: TOKENS.dark.onSecCont,
    surface: TOKENS.dark.surface,
    onSurface: TOKENS.dark.onSurface,
    onSurfaceVariant: TOKENS.dark.onSurfaceVar,
    outline: TOKENS.dark.outline,
    outlineVariant: TOKENS.dark.outlineVar,
    error: TOKENS.dark.error,
    errorContainer: TOKENS.dark.errorCont,
    onErrorContainer: TOKENS.dark.onErrorCont,
    backdrop: TOKENS.dark.scrim,
    elevation: {
      level0: 'transparent',
      level1: TOKENS.dark.surface1,
      level2: TOKENS.dark.surface2,
      level3: TOKENS.dark.surfaceHi,
      level4: TOKENS.dark.surface,
      level5: TOKENS.dark.surface,
    },
  },
};

function ThemedApp() {
  const { isDark } = useThemePreference();
  return (
    <PaperProvider theme={isDark ? darkTheme : lightTheme}>
      <AppShell>
        <Slot />
      </AppShell>
      {/* Snackbar needs the Paper context — mount inside PaperProvider. */}
      <ToastHost />
    </PaperProvider>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <LocaleProvider>
        <ThemePreferenceProvider>
          <ThemedApp />
        </ThemePreferenceProvider>
      </LocaleProvider>
    </SafeAreaProvider>
  );
}
