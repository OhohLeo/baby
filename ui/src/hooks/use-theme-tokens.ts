import { TOKENS } from '@/constants/theme';
import { useThemePreference } from '@/hooks/use-theme-preference';

export type ThemeTokens = (typeof TOKENS)['light'];

export function useThemeTokens(): ThemeTokens {
  const { isDark } = useThemePreference();
  return isDark ? TOKENS.dark : TOKENS.light;
}
