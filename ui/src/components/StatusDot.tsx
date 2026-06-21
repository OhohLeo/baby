import React from 'react';
import { View, StyleSheet } from 'react-native';

type StatusDotProps = {
  connected: boolean;
};

const StatusDot: React.FC<StatusDotProps> = ({ connected }) => {
  return (
    <View style={styles.container}>
      <View style={[styles.dot, connected ? styles.connected : styles.disconnected]} />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    width: 12,
    height: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  connected: {
    backgroundColor: '#1f8a5b',
  },
  disconnected: {
    backgroundColor: '#c3cac5',
  },
});

export default StatusDot;
