import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useNotificationsStore } from '@/stores/notifications-store';

type AppBarProps = {
  title: string;
};

const AppBar: React.FC<AppBarProps> = ({ title }) => {
  const t = useThemeTokens();
  const hasNotifications = useNotificationsStore((state) => state.items.length > 0);

  return (
    <View style={[styles.container, hasNotifications && styles.withBell]}>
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
  withBell: {
    paddingRight: 52,
  },
  title: {
    fontSize: 26,
    lineHeight: 29,
  },
});

export default AppBar;
