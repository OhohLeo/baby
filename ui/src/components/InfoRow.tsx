import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text, Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { mapIcon } from '@/constants/icons';

type InfoRowProps = {
  label: string;
  value: string;
  icon?: string;
  mono?: boolean;
  muted?: boolean;
};

const InfoRow: React.FC<InfoRowProps> = ({ label, value, icon, mono, muted }) => {
  const t = useThemeTokens();

  return (
    <View style={styles.row}>
      {icon && <Icon source={mapIcon(icon)} size={20} color={t.onSurfaceVar} />}
      <Text style={[styles.label, { color: t.onSurfaceVar }]}>{label}</Text>
      <Text
        style={[
          styles.value,
          mono && styles.mono,
          { color: muted ? t.onSurfaceVar : t.onSurface, opacity: muted ? 0.6 : 1 },
        ]}
      >
        {value}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 14,
    paddingHorizontal: 18,
  },
  label: {
    flex: 1,
    fontSize: 14,
  },
  value: {
    fontSize: 14,
    fontWeight: '500',
  },
  mono: {
    fontFamily: 'monospace',
    letterSpacing: 0.2,
  },
});

export default InfoRow;
