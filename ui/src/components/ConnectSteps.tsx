import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text, ActivityIndicator, Icon } from 'react-native-paper';
import { ConnectionPhase } from '@/types/device';

type ConnectStepsProps = {
  phase: ConnectionPhase;
  isBluetooth: boolean;
};

const ConnectSteps: React.FC<ConnectStepsProps> = ({ phase, isBluetooth }) => {
  const steps = isBluetooth
    ? ['Detecting equipment', 'Linking over Wi-Fi', 'Connected']
    : ['Connecting over Wi-Fi', 'Connected'];

  const getStepStatus = (index: number) => {
    const phaseIndex = {
      idle: -1,
      detecting: 0,
      wifi: isBluetooth ? 1 : 0,
      done: steps.length,
      error: -1,
    }[phase];

    if (index < phaseIndex) return 'completed';
    if (index === phaseIndex) return 'active';
    return 'pending';
  };

  return (
    <View style={styles.container}>
      {steps.map((step, index) => {
        const status = getStepStatus(index);
        return (
          <View key={index} style={styles.stepContainer}>
            <View style={styles.stepIndicator}>
              {status === 'completed' && <Icon source="check" size={20} color="#1f8a5b" />}
              {status === 'active' && <ActivityIndicator size={20} />}
              {status === 'pending' && <View style={[styles.dot, styles.pendingDot]} />}
            </View>
            {index < steps.length - 1 && <View style={styles.connector} />}
            <Text
              variant="bodyMedium"
              style={[
                styles.stepText,
                status === 'pending' && styles.pendingText,
                status === 'completed' && styles.completedText,
              ]}
            >
              {step}
            </Text>
          </View>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    padding: 16,
  },
  stepContainer: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 16,
  },
  stepIndicator: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  connector: {
    position: 'absolute',
    left: 11,
    top: 24,
    width: 2,
    height: 28,
    backgroundColor: '#c3cac5',
  },
  dot: {
    width: 12,
    height: 12,
    borderRadius: 6,
  },
  pendingDot: {
    backgroundColor: '#c3cac5',
  },
  stepText: {
    flex: 1,
    paddingTop: 2,
  },
  pendingText: {
    color: '#5b635e',
  },
  completedText: {
    color: '#1f8a5b',
  },
});

export default ConnectSteps;
