import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Text } from 'react-native-paper';
import { PHOTO_DAY_HEADER_HEIGHT } from '@/constants/photos';
import { useThemeTokens } from '@/hooks/use-theme-tokens';

/**
 * A sticky day header: the day, then how many photos are in it.
 *
 * No size. Bytes appear in exactly one place in this module — the selection
 * dock, which does not exist yet — because the point of the timeline is the
 * photographs, and a column of megabytes beside every day turns browsing into
 * accounting.
 *
 * Its height is `PHOTO_DAY_HEADER_HEIGHT` and must stay so: the whole layout is
 * a prefix-sum table over one constant header height and one derived row
 * height, and a header that measured its own content would break both
 * `getItemLayout` and every scrubber offset.
 */

type PhotoDayHeaderProps = { label: string; count: number };

const PhotoDayHeader: React.FC<PhotoDayHeaderProps> = ({ label, count }) => {
  const t = useThemeTokens();
  return (
    <View style={[styles.header, { backgroundColor: t.bg }]}>
      <Text style={[styles.label, { color: t.onSurface }]}>{label}</Text>
      <Text style={[styles.count, { color: t.onSurfaceVar }]}>{count}</Text>
    </View>
  );
};

const styles = StyleSheet.create({
  header: {
    height: PHOTO_DAY_HEADER_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 2,
  },
  label: { fontSize: 19, fontWeight: '600' },
  count: { fontSize: 14 },
});

export default React.memo(PhotoDayHeader);
