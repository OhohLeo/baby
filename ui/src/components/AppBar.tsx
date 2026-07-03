import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';

type AppBarProps = {
  title: string;
};

const AppBar: React.FC<AppBarProps> = ({ title }) => {
  const t = useThemeTokens();

  return (
    <View style={styles.container}>
      <Text style={[styles.title, { color: t.onSurface }]}>{title}</Text>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    paddingTop: 8,
    paddingBottom: 12,
    paddingHorizontal: 4,
  },
  title: {
    fontSize: 26,
    lineHeight: 29,
  },
});

export default AppBar;
