import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Snackbar, Text, Icon } from 'react-native-paper';
import { useToastStore } from '@/stores/toast-store';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { mapIcon } from '@/constants/icons';

/**
 * Brief transient toast host (Objection 1 resolution — feature.md §2 / ui_spec
 * §4). Single mounted instance at the app root, backed by the non-persisted
 * `useToastStore`. Renders one Paper `<Snackbar>` whose visible state is driven
 * by the store; `show({ message, icon })` flips it on, `dismiss()` and Paper's
 * `DURATION_SHORT` flip it off. Paneled `NotificationCenter` items persist
 * separately for the audit trail.
 *
 * `accessibilityLiveRegion="polite"` announces the toast to screen readers
 * without interrupting the current speech; the icon + text are laid out
 * side-by-side in a flex row so the message stays readable while the 💤 / `sleep`
 * glyph leads, mirroring the panel's icon+title row.
 */
export function ToastHost(): React.JSX.Element {
  const t = useThemeTokens();
  const visible = useToastStore((s) => s.visible);
  const message = useToastStore((s) => s.message);
  const icon = useToastStore((s) => s.icon);
  const dismiss = useToastStore((s) => s.dismiss);

  return (
    <Snackbar
      visible={visible}
      onDismiss={dismiss}
      duration={Snackbar.DURATION_SHORT}
      accessibilityLiveRegion="polite"
      style={styles.snackbar}
    >
      <View style={styles.row} accessibilityLabel={message}>
        {icon !== '' ? <Icon source={mapIcon(icon)} size={20} color={t.onSurface} /> : null}
        <Text style={styles.text} variant="bodyMedium">
          {message}
        </Text>
      </View>
    </Snackbar>
  );
}

const styles = StyleSheet.create({
  snackbar: {
    marginBottom: 16,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  text: {
    flex: 1,
    marginLeft: 8,
  },
});

export default ToastHost;
