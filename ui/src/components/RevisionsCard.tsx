import React, { useState, useEffect } from 'react';
import { Card, Text, ActivityIndicator, Banner } from 'react-native-paper';
import { StyleSheet, View } from 'react-native';

interface Revisions {
  firmware_revision: string;
  hardware_revision: string;
}

const RevisionsCard = () => {
  const [revisions, setRevisions] = useState<Revisions | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  
  useEffect(() => {
    const fetchRevisions = async () => {
      try {
        const response = await fetch('http://baby.local/revisions');
        if (!response.ok) {
          throw new Error('Failed to fetch revisions');
        }
        const data: Revisions = await response.json();
        setRevisions(data);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unknown error');
      } finally {
        setLoading(false);
      }
    };
    
    fetchRevisions();
  }, []);
  
  if (loading) {
    return (
      <View style={styles.container}>
        <ActivityIndicator animating={true} size="large" />
      </View>
    );
  }
  
  if (error) {
    return (
      <View style={styles.container}>
        <Banner visible={true} actions={[]}>
          {error}
        </Banner>
      </View>
    );
  }
  
  return (
    <View style={styles.container}>
      <Card style={styles.card}>
        <Card.Content>
          <Text variant="titleMedium">Device Revisions</Text>
          <Text variant="bodyMedium">Firmware: {revisions?.firmware_revision || 'Unknown'}</Text>
          <Text variant="bodyMedium">Hardware: {revisions?.hardware_revision || 'Unknown'}</Text>
        </Card.Content>
      </Card>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  card: {
    width: '100%',
    maxWidth: 400,
  },
});

export default RevisionsCard;