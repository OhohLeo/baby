import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text, SegmentedButtons } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';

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
  const { t: translate } = useLocale();

  return (
    <View style={styles.row}>
      <Text style={[styles.label, { color: t.onSurfaceVar }]}>{label}</Text>
      <SegmentedButtons
        value={value}
        onValueChange={onChange}
        buttons={options.map((option) => ({
          value: option.value,
          label: option.label,
          // The label announces SELECTION, because nothing else does. Paper's
          // SegmentedButtons renders plain `role="button"` on web with no
          // `aria-checked` and no `aria-pressed`, so a screen reader reads out
          // four equal options and never says which one is in force — the one
          // fact the control exists to convey. Appending it here is the only
          // lever the component's per-button config gives us, and it is also
          // what makes the state assertable from the E2E suite.
          accessibilityLabel:
            option.value === value
              ? translate('settings.cameraOptionSelected', {
                  control: label,
                  option: option.label,
                })
              : `${label}: ${option.label}`,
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
