import React from 'react';
import { View, StyleSheet } from 'react-native';
import RevisionsCard from './RevisionsCard';

const DeviceInfoScreen = () => {
  return (
    <View style={styles.container}>
      <RevisionsCard />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
});

export default DeviceInfoScreen;
