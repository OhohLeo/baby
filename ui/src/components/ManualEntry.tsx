import React, { useState } from 'react';
import { View, StyleSheet } from 'react-native';
import { Text, TextInput, Button, Icon, ActivityIndicator } from 'react-native-paper';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { mapIcon } from '@/constants/icons';
import { fetchHealth } from '@/services/http';

type ManualEntryProps = {
  onAdd: (target: string) => void;
};

type TestState = 'idle' | 'testing' | 'ok' | 'fail';

const ManualEntry: React.FC<ManualEntryProps> = ({ onAdd }) => {
  const t = useThemeTokens();
  const [target, setTarget] = useState('');
  const [testState, setTestState] = useState<TestState>('idle');

  const normalizeUrl = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      return trimmed;
    }
    return `http://${trimmed}`;
  };

  const testConnection = async () => {
    const url = normalizeUrl(target);
    if (!url) {
      setTestState('fail');
      return;
    }

    setTestState('testing');
    const ok = await fetchHealth(url);
    setTestState(ok ? 'ok' : 'fail');
  };

  return (
    <View style={[styles.container, { backgroundColor: t.surface1 }]}>
      <View style={styles.header}>
        <Icon source={mapIcon('edit')} size={18} color={t.onSurfaceVar} />
        <Text style={[styles.headerLabel, { color: t.onSurfaceVar }]}>ADD MANUALLY</Text>
      </View>

      <TextInput
        mode="outlined"
        label="HTTP target address"
        placeholder="192.168.1.x or host.local"
        value={target}
        onChangeText={(value) => {
          setTarget(value);
          setTestState('idle');
        }}
        left={<TextInput.Icon icon={mapIcon('link')} />}
        style={styles.input}
        outlineStyle={styles.inputOutline}
      />
      <Text style={[styles.helper, { color: t.onSurfaceVar }]}>
        Query the ESP32 directly over Wi-Fi / HTTP
      </Text>

      {testState !== 'idle' && (
        <View
          style={[
            styles.testBadge,
            {
              backgroundColor:
                testState === 'ok' ? t.secCont : testState === 'fail' ? t.errorCont : t.surface2,
            },
          ]}
        >
          {testState === 'testing' ? (
            <ActivityIndicator size={14} color={t.onSurfaceVar} />
          ) : (
            <Icon
              source={mapIcon(testState === 'ok' ? 'check_circle' : 'error')}
              size={16}
              color={testState === 'ok' ? t.primary : t.error}
            />
          )}
          <Text
            style={[styles.testText, { color: testState === 'fail' ? t.onErrorCont : t.onSurface }]}
          >
            {testState === 'testing'
              ? 'Pinging device…'
              : testState === 'ok'
                ? 'Device reachable'
                : 'No response'}
          </Text>
        </View>
      )}

      <View style={styles.actions}>
        <Button
          mode="contained-tonal"
          icon={mapIcon('wifi_tethering')}
          onPress={testConnection}
          loading={testState === 'testing'}
          buttonColor={t.secCont}
          textColor={t.onSecCont}
        >
          Test connection
        </Button>
        <View style={styles.spacer} />
        <Button
          mode="contained"
          icon={mapIcon('add')}
          onPress={() => onAdd(normalizeUrl(target))}
          disabled={!target.trim()}
          buttonColor={t.primary}
          textColor={t.onPrimary}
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
  input: {
    backgroundColor: 'transparent',
  },
  inputOutline: {
    borderRadius: 12,
  },
  helper: {
    fontSize: 12,
    marginTop: 8,
  },
  testBadge: {
    marginTop: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'flex-start',
    height: 30,
    paddingHorizontal: 12,
    borderRadius: 8,
  },
  testText: {
    fontSize: 13,
    fontWeight: '500',
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 16,
  },
  spacer: {
    flex: 1,
  },
});

export default ManualEntry;
