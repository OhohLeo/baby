import React from 'react';
import { View, StyleSheet, FlatList } from 'react-native';
import { Card, Text, Button, Icon, useTheme } from 'react-native-paper';

type Revision = {
  version: string;
  commitHash: string;
  timestamp: string;
  status: 'current' | 'rollback' | 'default';
};

type RevisionsCardProps = {
  revisions?: Revision[];
  onRollback?: (revision: Revision) => void;
  onSeeAll?: () => void;
};

const RevisionsCard: React.FC<RevisionsCardProps> = ({ revisions = [], onRollback, onSeeAll }) => {
  const theme = useTheme();
  const { colors } = theme;

  const renderRevisionItem = ({ item }: { item: Revision }) => (
    <View style={styles.revisionItem}>
      <View style={styles.revisionInfo}>
        <Text variant="titleMedium" style={{ color: colors.onSurface }}>
          {item.version}
        </Text>
        <Text variant="bodySmall" style={{ color: colors.onSurfaceVariant }}>
          {item.commitHash} • {item.timestamp}
        </Text>
      </View>
      <View style={styles.revisionActions}>
        {item.status === 'current' && (
          <Text variant="labelSmall" style={{ color: colors.primary }}>
            Current
          </Text>
        )}
        {item.status === 'rollback' && (
          <Button
            mode="contained-tonal"
            onPress={() => onRollback?.(item)}
            compact
            style={styles.rollbackButton}
          >
            Rollback
          </Button>
        )}
      </View>
    </View>
  );

  const emptyState = () => (
    <View style={styles.emptyState}>
      <Icon source="history" size={48} color={colors.onSurfaceVariant} />
      <Text variant="bodyMedium" style={{ color: colors.onSurfaceVariant, marginTop: 8 }}>
        No revision history available
      </Text>
    </View>
  );

  return (
    <Card style={styles.card} mode="elevated">
      <View style={styles.header}>
        <Text variant="titleLarge" style={{ color: colors.onSurface }}>
          Firmware Revisions
        </Text>
        {onSeeAll && (
          <Button mode="text" onPress={onSeeAll}>
            See all
          </Button>
        )}
      </View>
      {revisions.length === 0 ? (
        emptyState()
      ) : (
        <FlatList
          data={revisions}
          renderItem={renderRevisionItem}
          keyExtractor={(item) => item.commitHash}
          ItemSeparatorComponent={() => (
            <View style={[styles.divider, { backgroundColor: colors.outlineVariant }]} />
          )}
          scrollEnabled={false}
        />
      )}
    </Card>
  );
};

const styles = StyleSheet.create({
  card: {
    borderRadius: 20,
    padding: 16,
    margin: 8,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  revisionItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
  },
  revisionInfo: {
    flex: 1,
  },
  revisionActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  rollbackButton: {
    height: 32,
    paddingHorizontal: 12,
  },
  divider: {
    height: 1,
    marginHorizontal: -16,
  },
  emptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 24,
    gap: 8,
  },
});

export default RevisionsCard;
export type { Revision, RevisionsCardProps };
