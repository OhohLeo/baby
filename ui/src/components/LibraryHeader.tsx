import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Icon, Text } from 'react-native-paper';
import { mapIcon } from '@/constants/icons';
import { SYNC_READOUT_LINGER_MS } from '@/constants/photos';
import { useLocale } from '@/contexts/LocaleContext';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import { usePhotoSyncProgress } from '@/hooks/use-photo-sync';
import * as photoSync from '@/services/photo-sync';

/**
 * Two lines at most, and the second one is transient.
 *
 * The header must not compete with the photographs, so: no eyebrow, no
 * subtitle, no chips, no toolbar, and no byte counts anywhere. What is left is
 * the title, a small link affordance, and a readout that says what the app is
 * doing while it is doing something — then goes away.
 *
 * Going away is the part that matters. A permanent "342 photos stored" line is
 * a permanent claim on the top of the screen for information the user needed
 * once; five seconds after the archive is complete the readout disappears, and
 * any new work brings it back.
 */

type LibraryHeaderProps = {
  title: string;
  /** False in Bluetooth mode, or when the device cannot be reached. */
  online: boolean;
  /** Wi-Fi is the only mode that fetches pixels; Bluetooth reads differently. */
  canFetch: boolean;
};

const LibraryHeader: React.FC<LibraryHeaderProps> = ({ title, online, canFetch }) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  // Subscribed HERE rather than by the screen. The engine republishes on every
  // queue step — twice per photo — and a subscription in the list's owner made
  // each of those a re-render of the whole screen for a line of text only this
  // component shows.
  const progress = usePhotoSyncProgress();

  const complete = progress.total > 0 && progress.withThumb >= progress.total && !progress.syncing;
  // The five-second fuse. Only the timer sets state; the reset is an
  // adjust-during-render, because `react-hooks/set-state-in-effect` forbids a
  // synchronous setState in an effect body — and rightly: the reset must happen
  // before the frame that would otherwise show a stale "all stored".
  const [expired, setExpired] = useState(false);
  const [wasComplete, setWasComplete] = useState(complete);
  if (wasComplete !== complete) {
    setWasComplete(complete);
    setExpired(false);
  }

  useEffect(() => {
    if (!complete) {
      return;
    }
    const timer = setTimeout(() => {
      setExpired(true);
    }, SYNC_READOUT_LINGER_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [complete]);

  const line = readoutLine();
  const showReadout = progress.total > 0 && !expired;
  const ratio =
    progress.total === 0
      ? 0
      : (progress.phase === 'fulls' ? progress.withFull : progress.withThumb) / progress.total;

  function readoutLine(): string {
    if (!canFetch) {
      // A first-class state, not a warning: the index is there, the pixels are
      // not, and that is the contract rather than a fault. Never error-coloured.
      return translate('library.bluetoothIndexOnly', {
        done: progress.withThumb,
        total: progress.total,
      });
    }
    if (progress.withThumb < progress.total) {
      return translate('library.loadingPreviews', {
        done: progress.withThumb,
        total: progress.total,
      });
    }
    if (progress.withFull < progress.total) {
      return translate('library.storingFull', {
        done: progress.withFull,
        total: progress.total,
      });
    }
    return translate('library.allStored', { total: progress.total });
  }

  return (
    <View style={styles.container}>
      <View style={styles.titleRow}>
        <Text style={[styles.title, { color: t.onSurface }]}>{title}</Text>
        {/* Small, low-contrast, underlined — an affordance, not a button. It
            forces a sync when online and attempts a reconnection when not. */}
        <Pressable
          onPress={photoSync.forceSync}
          accessibilityLabel={translate(online ? 'library.online' : 'library.offline')}
          style={styles.link}
        >
          <Icon
            source={mapIcon(online ? 'cloud_done' : 'cloud_off')}
            size={15}
            color={t.onSurfaceVar}
          />
          <Text style={[styles.linkText, { color: t.onSurfaceVar }]}>
            {translate(online ? 'library.online' : 'library.offline')}
          </Text>
        </Pressable>
      </View>

      {showReadout && (
        <>
          <View style={styles.readout}>
            <Icon source={mapIcon('photo_library')} size={16} color={t.onSurfaceVar} />
            <Text style={[styles.readoutText, { color: t.onSurfaceVar }]} numberOfLines={1}>
              {line}
            </Text>
            {canFetch && !complete && (
              <Pressable
                onPress={() => {
                  photoSync.setUserPaused(!progress.paused);
                }}
                accessibilityLabel={translate(progress.paused ? 'library.resume' : 'library.pause')}
                hitSlop={10}
              >
                <Icon
                  source={mapIcon(progress.paused ? 'play_arrow' : 'pause')}
                  size={18}
                  color={t.onSurfaceVar}
                />
              </Pressable>
            )}
          </View>
          <View style={[styles.track, { backgroundColor: t.surface2 }]}>
            <View
              style={[
                styles.fill,
                { backgroundColor: t.primary, width: `${Math.min(100, ratio * 100)}%` },
              ]}
            />
          </View>
        </>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { paddingTop: 8, paddingBottom: 8, paddingHorizontal: 4, gap: 6 },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 26, lineHeight: 29 },
  link: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  linkText: { fontSize: 12, textDecorationLine: 'underline' },
  readout: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  readoutText: { flex: 1, fontSize: 13 },
  track: { height: 3, borderRadius: 2, overflow: 'hidden' },
  fill: { height: 3 },
});

export default LibraryHeader;
