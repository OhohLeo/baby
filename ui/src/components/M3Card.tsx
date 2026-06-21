import React from 'react';
import { View, StyleSheet, ViewStyle, StyleProp } from 'react-native';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { createShadow } from '@/utils/shadow';

type M3CardProps = {
  children: React.ReactNode;
  elevated?: boolean;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
};

const M3Card: React.FC<M3CardProps> = ({ children, elevated, style, contentStyle }) => {
  const t = useThemeTokens();

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: elevated ? t.surface : t.surface1 },
        elevated &&
          createShadow('0px 2px 8px rgba(0, 0, 0, 0.1)', {
            opacity: 0.1,
            radius: 8,
            elevation: 2,
          }),
        style,
      ]}
    >
      <View style={contentStyle}>{children}</View>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    borderRadius: 20,
    overflow: 'hidden',
  },
});

export default M3Card;
