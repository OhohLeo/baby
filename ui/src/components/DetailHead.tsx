import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text, Icon, ActivityIndicator } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { mapIcon } from '@/constants/icons';
import StatusDot from './StatusDot';

type DetailHeadProps = {
  icon: string;
  title: string;
  on: boolean;
  busy?: boolean;
  statusText: string;
};

const DetailHead: React.FC<DetailHeadProps> = ({ icon, title, on, busy, statusText }) => {
  const t = useThemeTokens();

  return (
    <View style={styles.head}>
      <View style={[styles.iconTile, { backgroundColor: on ? t.primaryCont : t.surface2 }]}>
        <Icon source={mapIcon(icon)} size={22} color={on ? t.onPrimaryCont : t.onSurfaceVar} />
      </View>
      <Text style={[styles.title, { color: t.onSurface }]}>{title}</Text>
      <View style={[styles.pill, { backgroundColor: on ? t.secCont : t.surface2 }]}>
        {busy ? (
          <ActivityIndicator size={12} color={t.onSecCont} />
        ) : (
          <StatusDot connected={on} pulse={on} size={7} />
        )}
        <Text style={[styles.pillText, { color: on ? t.onSecCont : t.onSurfaceVar }]}>
          {statusText}
        </Text>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 16,
    paddingHorizontal: 18,
  },
  iconTile: {
    width: 42,
    height: 42,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    flex: 1,
    fontSize: 16,
    fontWeight: '500',
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    height: 28,
    paddingHorizontal: 11,
    borderRadius: 8,
  },
  pillText: {
    fontSize: 12,
    fontWeight: '500',
  },
});

export default DetailHead;
