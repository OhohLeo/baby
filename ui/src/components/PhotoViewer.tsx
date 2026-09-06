import React, { useEffect } from 'react';
import { Image, Modal, Pressable, StyleSheet, View } from 'react-native';
import { Icon, Text } from 'react-native-paper';
import { mapIcon } from '@/constants/icons';
import { useLocale } from '@/contexts/LocaleContext';
import { usePhotoBytes } from '@/hooks/use-photo-bytes';
import * as photoSync from '@/services/photo-sync';

/**
 * One photo, full screen.
 *
 * DARK CHROME REGARDLESS OF THEME, which is the one place this module ignores
 * the token set on purpose: a photograph is judged against what surrounds it,
 * and a light frame in a light theme shifts the perceived exposure of every
 * picture in the archive.
 *
 * The body shows the best level the phone holds and says so in one line at the
 * bottom — words, never a byte count. A photo whose pixels are absent is not an
 * error state: it explains why, and on Wi-Fi it jumps the queue so the
 * explanation is short-lived.
 */

type PhotoViewerProps = {
  deviceId: string;
  photoId: number;
  dayLabel: string;
  timeLabel: string;
  /** False in Bluetooth mode: no request can be made, so none is promised. */
  canFetch: boolean;
  onClose: () => void;
};

const PhotoViewer: React.FC<PhotoViewerProps> = ({
  deviceId,
  photoId,
  dayLabel,
  timeLabel,
  canFetch,
  onClose,
}) => {
  const { t: translate } = useLocale();
  const bytes = usePhotoBytes(deviceId, photoId);

  // The photo the user is looking at RIGHT NOW jumps the queue. The engine
  // finishes whatever is in flight first — never cancels it — so this costs the
  // wait for one object rather than the bytes already transferred.
  useEffect(() => {
    if (canFetch && bytes.level !== 'full') {
      photoSync.requestPriority(photoId);
    }
  }, [canFetch, bytes.level, photoId]);

  const footer =
    bytes.level === 'full'
      ? translate('library.viewerOnPhone')
      : bytes.level === 'thumb'
        ? translate('library.viewerQueued')
        : translate('library.viewerNotDownloaded');

  return (
    <Modal visible transparent={false} animationType="fade" onRequestClose={onClose}>
      <View style={styles.root}>
        <View style={styles.header}>
          <View>
            <Text style={styles.day}>{dayLabel}</Text>
            <Text style={styles.meta}>{`${timeLabel} · #${photoId}`}</Text>
          </View>
          <Pressable
            onPress={onClose}
            accessibilityLabel={translate('library.viewerClose')}
            hitSlop={12}
          >
            <Icon source={mapIcon('close')} size={24} color="#ffffff" />
          </Pressable>
        </View>

        <View style={styles.body}>
          {bytes.level === 'index' ? (
            <View style={styles.explain}>
              <Icon source={mapIcon('image')} size={44} color="#8a8a8a" />
              <Text style={styles.explainText}>{translate('library.onlyLocationKnown')}</Text>
            </View>
          ) : (
            // Exactly ONE element carries the accessible label, so
            // `getByLabelText` stays unambiguous for Playwright and Maestro
            // alike — the rule `PhotosScreen` already follows for its two-layer
            // stack.
            <Image
              source={{ uri: bytes.uri }}
              style={styles.photo}
              resizeMode="contain"
              accessibilityLabel={`#${photoId}`}
            />
          )}
        </View>

        <Text style={styles.footer}>{footer}</Text>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 24,
    paddingBottom: 12,
  },
  day: { color: '#ffffff', fontSize: 16, fontWeight: '600' },
  meta: { color: '#a0a0a0', fontSize: 13 },
  body: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  photo: { width: '100%', height: '100%' },
  explain: { alignItems: 'center', gap: 14, paddingHorizontal: 36 },
  explainText: { color: '#c0c0c0', fontSize: 14, textAlign: 'center', lineHeight: 20 },
  footer: { color: '#8a8a8a', fontSize: 12, textAlign: 'center', paddingVertical: 18 },
});

export default PhotoViewer;
