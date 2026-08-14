import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Icon } from 'react-native-paper';
import { mapIcon } from '@/constants/icons';

type ConnectionFlowIconProps = {
  /** Icon name (an `ICON_MAP` key) for the end the connection starts from. */
  from: string;
  /** Icon name (an `ICON_MAP` key) for the end the connection points at. */
  to: string;
  /** Height budget handed down by the caller — Paper passes its icon size. */
  size: number;
  color: string;
};

/**
 * Two glyphs joined by an arrow, drawn as ONE icon: `wifi → camera` says the
 * phone joins the camera's own hotspot, `camera → wifi` says the camera joins
 * the household network.
 *
 * It exists because the two Wi-Fi connection modes are not distinguishable by a
 * single glyph — both are "Wi-Fi", and which end initiates is the whole
 * difference between them. A stock `access-point` / `access-point-network` pair
 * implies the direction; this states it.
 *
 * Parameterised rather than written twice: the two modes are the same drawing
 * with the ends swapped, and `yarn dup` (jscpd) is a hard gate.
 *
 * Sizing: the end glyphs take most of the budget and the connector is roughly
 * half, so the composite reads at a glance at the ~18px Paper hands segmented
 * buttons. Every glyph goes through `mapIcon`.
 */
const ConnectionFlowIcon: React.FC<ConnectionFlowIconProps> = ({ from, to, size, color }) => {
  const endSize = Math.round(size * 0.72);
  const arrowSize = Math.round(size * 0.5);

  return (
    <View style={styles.row}>
      <Icon source={mapIcon(from)} size={endSize} color={color} />
      <Icon source={mapIcon('arrow_forward')} size={arrowSize} color={color} />
      <Icon source={mapIcon(to)} size={endSize} color={color} />
    </View>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
});

export default ConnectionFlowIcon;
