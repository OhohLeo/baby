import React, { useState } from 'react';
import { View, TextInput as RNTextInput, Pressable, StyleSheet } from 'react-native';
import { Text, Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { useLocale } from '@/contexts/LocaleContext';
import { mapIcon } from '@/constants/icons';

type ManualEntryProps = {
  onAdd: (target: string) => void;
  isAdding?: boolean;
};

const ManualEntry: React.FC<ManualEntryProps> = ({ onAdd, isAdding = false }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const [target, setTarget] = useState('');

  const normalizeUrl = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      return trimmed;
    }
    return `http://${trimmed}`;
  };

  const isDisabled = !target.trim() || isAdding;

  return (
    <View style={[styles.container, { backgroundColor: t.surface1 }]}>
      <View style={styles.header}>
        <Icon source={mapIcon('edit')} size={18} color={t.onSurfaceVar} />
        <Text style={[styles.headerLabel, { color: t.onSurfaceVar }]}>
          {translate('devicesSheet.addManually')}
        </Text>
      </View>

      <View style={styles.inputRow}>
        <RNTextInput
          accessibilityLabel={translate('devicesSheet.addressLabel')}
          placeholder={translate('devicesSheet.addressPlaceholder')}
          placeholderTextColor={t.onSurfaceVar}
          value={target}
          onChangeText={setTarget}
          style={[
            styles.input,
            {
              color: t.onSurface,
              backgroundColor: t.surface,
              borderColor: t.outline,
            },
          ]}
        />
        <Pressable
          accessibilityLabel={translate('devicesSheet.addDeviceLabel')}
          onPress={() => onAdd(normalizeUrl(target))}
          disabled={isDisabled}
          style={[
            styles.addButton,
            {
              backgroundColor: isDisabled ? t.surface2 : t.primary,
              opacity: isDisabled ? 0.5 : 1,
            },
          ]}
        >
          <Icon
            source={mapIcon('add')}
            size={20}
            color={isDisabled ? t.onSurfaceVar : t.onPrimary}
          />
          <Text
            style={[styles.addButtonText, { color: isDisabled ? t.onSurfaceVar : t.onPrimary }]}
          >
            {translate('common.add')}
          </Text>
        </Pressable>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    marginHorizontal: 8,
    marginBottom: 8,
    padding: 16,
    borderRadius: 16,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 16,
  },
  headerLabel: {
    fontSize: 12,
    fontWeight: '500',
    letterSpacing: 0.4,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  input: {
    flex: 1,
    height: 48,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    fontSize: 14,
  },
  addButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 12,
    marginTop: 8,
  },
  addButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
});

export default ManualEntry;
