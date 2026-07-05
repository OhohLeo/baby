import React from 'react';
import { View, StyleSheet, FlatList } from 'react-native';
import { Text, Button, Icon, useTheme } from 'react-native-paper';
import { useLocale } from '@/contexts/LocaleContext';
import M3Card from '@/components/M3Card';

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
  const { t } = useLocale();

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
            {t('common.current')}
          </Text>
        )}
        {item.status === 'rollback' && (
          <Button
            mode="contained-tonal"
            onPress={() => onRollback?.(item)}
            compact
            style={styles.rollbackButton}
          >
            {t('common.rollback')}
          </Button>
        )}
      </View>
    </View>
  );

  const emptyState = () => (
    <View style={styles.emptyState}>
      <Icon source="history" size={48} color={colors.onSurfaceVariant} />
      <Text variant="bodyMedium" style={{ color: colors.onSurfaceVariant, marginTop: 8 }}>
        {t('revisions.noHistory')}
      </Text>
    </View>
  );

  return (
    <M3Card elevated style={styles.card}>
      <View style={styles.header}>
        <Text variant="titleLarge" style={{ color: colors.onSurface }}>
          {t('revisions.title')}
        </Text>
        {onSeeAll && (
          <Button mode="text" onPress={onSeeAll}>
            {t('common.seeAll')}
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
    </M3Card>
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
