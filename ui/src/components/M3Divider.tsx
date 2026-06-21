import React from 'react';
import { View, StyleSheet } from 'react-native';
import { useThemeTokens } from '@/hooks/use-theme-tokens';

type M3DividerProps = {
  inset?: number;
  style?: import('react-native').StyleProp<import('react-native').ViewStyle>;
};

const M3Divider: React.FC<M3DividerProps> = ({ inset = 0, style }) => {
  const t = useThemeTokens();

  return (
    <View
      style={[
        styles.divider,
        { backgroundColor: t.outlineVar, marginLeft: inset, marginRight: inset > 0 ? 18 : 0 },
        style,
      ]}
    />
  );
};

const styles = StyleSheet.create({
  divider: {
    height: 1,
  },
});

export default M3Divider;
