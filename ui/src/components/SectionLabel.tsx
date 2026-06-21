import React from 'react';
import { StyleSheet } from 'react-native';
import { Text } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';

type SectionLabelProps = {
  children: string;
};

const SectionLabel: React.FC<SectionLabelProps> = ({ children }) => {
  const t = useThemeTokens();

  return <Text style={[styles.label, { color: t.primary }]}>{children}</Text>;
};

const styles = StyleSheet.create({
  label: {
    fontSize: 13,
    fontWeight: '500',
    letterSpacing: 0.3,
    paddingTop: 2,
    paddingBottom: 10,
    paddingHorizontal: 4,
  },
});

export default SectionLabel;
