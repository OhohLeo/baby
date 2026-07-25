import React from 'react';
import { View, StyleSheet, Pressable } from 'react-native';
import { Text, Icon } from 'react-native-paper';
import { Device } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { mapIcon } from '@/constants/icons';
import ConnectionIcons from './ConnectionIcons';

type DeviceRowProps = {
  device: Device;
  selected?: boolean;
  onPress?: () => void;
  trailing?: React.ReactNode;
};

const DeviceRow: React.FC<DeviceRowProps> = ({ device, selected, onPress, trailing }) => {
  const t = useThemeTokens();

  return (
    <Pressable
      onPress={onPress}
      style={[styles.row, { backgroundColor: selected ? t.surface1 : 'transparent' }]}
    >
      <ConnectionIcons
        paired={device.paired}
        btState={device.btState}
        wifiState={device.wifiState}
        size={18}
        gap={6}
      />
      <Text style={[styles.name, { color: t.onSurface }]} numberOfLines={1}>
        {device.short}
      </Text>
      {trailing ??
        (selected ? (
          <Icon source={mapIcon('check_circle')} size={22} color={t.primary} />
        ) : (
          <View style={[styles.radio, { borderColor: t.outline }]} />
        ))}
    </Pressable>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 14,
  },
  name: {
    flex: 1,
    fontSize: 15,
    fontWeight: '500',
    lineHeight: 18,
  },
  radio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
  },
});

export default DeviceRow;
