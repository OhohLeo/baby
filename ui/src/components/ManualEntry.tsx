import React, { useState } from 'react';
import { View, StyleSheet } from 'react-native';
import { Text, TextInput, Button, Icon } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { mapIcon } from '@/constants/icons';

type ManualEntryProps = {
  onAdd: (target: string) => void;
  isAdding?: boolean;
};

const ManualEntry: React.FC<ManualEntryProps> = ({ onAdd, isAdding = false }) => {
  const t = useThemeTokens();
  const [target, setTarget] = useState('');

  const normalizeUrl = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      return trimmed;
    }
    return `http://${trimmed}`;
  };

  return (
    <View style={[styles.container, { backgroundColor: t.surface1 }]}>
      <View style={styles.header}>
        <Icon source={mapIcon('edit')} size={18} color={t.onSurfaceVar} />
        <Text style={[styles.headerLabel, { color: t.onSurfaceVar }]}>ADD MANUALLY</Text>
      </View>

      <View style={styles.inputRow}>
        <TextInput
          mode="outlined"
          label="HTTP target address"
          placeholder="192.168.1.x or host.local"
          value={target}
          onChangeText={setTarget}
          left={<TextInput.Icon icon={mapIcon('link')} />}
          style={styles.input}
          outlineStyle={styles.inputOutline}
        />
        <Button
          mode="contained"
          icon={mapIcon('add')}
          onPress={() => onAdd(normalizeUrl(target))}
          disabled={!target.trim() || isAdding}
          loading={isAdding}
          buttonColor={t.primary}
          textColor={t.onPrimary}
          style={styles.addButton}
        >
          Add
        </Button>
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
    backgroundColor: 'transparent',
  },
  inputOutline: {
    borderRadius: 12,
  },
  addButton: {
    marginTop: 8,
  },
});

export default ManualEntry;
