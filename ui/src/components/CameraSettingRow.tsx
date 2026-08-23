import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text, SegmentedButtons } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';

export type CameraSettingOption = {
  value: string;
  label: string;
};

type CameraSettingRowProps = {
  label: string;
  value: string;
  options: CameraSettingOption[];
  disabled?: boolean;
  onChange: (value: string) => void;
};

/**
 * One labelled camera control: a caption over a segmented picker.
 *
 * ONE generic row rendered four times, rather than four near-identical
 * sections. That is not only tidiness — `jscpd` runs in the pre-commit gate at
 * `minTokens: 50, threshold: 1`, and four copies of a segmented picker
 * differing only in their options list is exactly the duplication it fails on.
 *
 * `SegmentedButtons` for every control, including the numeric exposure bias.
 * `react-native-paper` ships no Slider and `@react-native-community/slider` is
 * not a dependency (and `ui/AGENTS.md` forbids adding one on a hunch), but a
 * slider would be the wrong control regardless: the bias is five discrete
 * steps, and segments state the whole range and which step is active.
 *
 * Every segment carries an `accessibilityLabel` and no `testID` — the app has
 * none anywhere, and both E2E suites select on accessibility labels.
 */
const CameraSettingRow: React.FC<CameraSettingRowProps> = ({
  label,
  value,
  options,
  disabled = false,
  onChange,
}) => {
  const t = useThemeTokens();

  return (
    <View style={styles.row}>
      <Text style={[styles.label, { color: t.onSurfaceVar }]}>{label}</Text>
      <SegmentedButtons
        value={value}
        onValueChange={onChange}
        buttons={options.map((option) => ({
          value: option.value,
          label: option.label,
          accessibilityLabel: `${label}: ${option.label}`,
          disabled,
        }))}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  row: {
    gap: 8,
  },
  label: {
    fontSize: 13,
  },
});

export default CameraSettingRow;
