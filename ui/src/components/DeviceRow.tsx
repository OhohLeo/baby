import React from 'react';
import { View, StyleSheet, Pressable } from 'react-native';
import { Text, Icon } from 'react-native-paper';
import { Device } from '@/types/device';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';
import TransportTag from './TransportTag';
import StatusDot from './StatusDot';

type DeviceRowProps = {
  device: Device;
  selected?: boolean;
  onPress?: () => void;
  trailing?: React.ReactNode;
};

const DeviceRow: React.FC<DeviceRowProps> = ({ device, selected, onPress, trailing }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();

  return (
    <Pressable
      onPress={onPress}
      style={[styles.row, { backgroundColor: selected ? t.surface1 : 'transparent' }]}
    >
      <View
        style={[
          styles.iconTile,
          { backgroundColor: device.connected ? t.primaryCont : t.surface2 },
        ]}
      >
        <Icon
          source={mapIcon(device.icon)}
          size={22}
          color={device.connected ? t.onPrimaryCont : t.onSurfaceVar}
        />
      </View>
      <View style={styles.info}>
        <Text style={[styles.name, { color: t.onSurface }]} numberOfLines={1}>
          {device.short}
        </Text>
        <View style={styles.metaRow}>
          <StatusDot connected={device.connected} size={7} />
          <Text style={[styles.status, { color: t.onSurfaceVar }]}>
            {device.connected ? translate('common.connected') : translate('common.disconnected')}
          </Text>
          <TransportTag transport={device.transport} />
        </View>
      </View>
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
    gap: 14,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 14,
  },
  iconTile: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  info: {
    flex: 1,
    minWidth: 0,
  },
  name: {
    fontSize: 15,
    fontWeight: '500',
    lineHeight: 18,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 5,
  },
  status: {
    fontSize: 12,
  },
  radio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
  },
});

export default DeviceRow;
