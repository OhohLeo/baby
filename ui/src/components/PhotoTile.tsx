import React, { useEffect, useState } from 'react';
import { Animated, Easing, Image, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Icon } from 'react-native-paper';
import { mapIcon } from '@/constants/icons';
import { PHOTO_REVEAL_DURATION_MS } from '@/constants/photos';
import { useLocale } from '@/contexts/LocaleContext';
import { usePhotoBytes } from '@/hooks/use-photo-bytes';
import { useReduceMotion } from '@/hooks/use-reduce-motion';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import type { PhotoBytesState } from '@/services/photo-bytes';

/**
 * One square tile, in one of three states, driven entirely by what the phone
 * holds — never by what has been requested.
 *
 *   index — a diagonal-hatch placeholder with a faint image glyph. The photo's
 *           PLACE is known; its pixels are not. Never a spinner: nothing is
 *           loading, and a spinner would promise something that may not arrive
 *           for half an hour.
 *   thumb — the preview, with a small dot meaning the full photo is still
 *           queued.
 *   full  — the preview, no badge. Terminal.
 *
 * A TILE NEVER REGRESSES. Once pixels are on screen they are never replaced by
 * a placeholder, an error or a spinner — the same rule `PhotosScreen` enforces
 * for its preview card. `photo-bytes` reports the truth about the disk,
 * downgrades included, because the sync engine needs that truth; keeping the
 * last painted URI is this component's job, and the ratchet below is where it
 * happens.
 */

type Painted = { uri: string; level: 'thumb' | 'full' } | null;

/**
 * What to keep showing, given what is already painted and what the disk now
 * says. Monotonic by construction: `index` never wins, and `thumb` never
 * replaces a `full`.
 */
function paintedFrom(current: Painted, next: PhotoBytesState): Painted {
  if (next.level === 'index') {
    return current;
  }
  if (current?.level === 'full' && next.level === 'thumb') {
    return current;
  }
  if (current !== null && current.uri === next.uri && current.level === next.level) {
    return current;
  }
  return { uri: next.uri, level: next.level };
}

type PhotoTileProps = {
  deviceId: string;
  photoId: number;
  size: number;
  /** Pre-formatted, because the day and time are already known to the row. */
  dayLabel: string;
  timeLabel: string;
  onPress: (photoId: number) => void;
};

const PhotoTile: React.FC<PhotoTileProps> = ({
  deviceId,
  photoId,
  size,
  dayLabel,
  timeLabel,
  onPress,
}) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const reduceMotion = useReduceMotion();
  const bytes = usePhotoBytes(deviceId, photoId);

  // THE RATCHET. `bytes` reports the truth about the disk, downgrades included,
  // because the sync engine needs that truth to re-fetch what the OS reclaimed.
  // The user, meanwhile, must never watch a photo they are looking at turn back
  // into a placeholder.
  //
  // Written as React's adjust-state-during-render pattern rather than a ref
  // mutated in the render body: a ref would be read during render, which
  // `react-hooks/refs` forbids and the React Compiler (on in `app.json`) would
  // be free to break. Lazy initial state is what lets an already-cached photo
  // paint on its FIRST frame — an effect would cost a frame of hatching first,
  // which is exactly the flash this component exists to avoid.
  const [painted, setPainted] = useState<Painted>(() => paintedFrom(null, bytes));
  const [seenBytes, setSeenBytes] = useState(bytes);
  if (seenBytes !== bytes) {
    setSeenBytes(bytes);
    setPainted(paintedFrom(painted, bytes));
  }

  // Lazily-initialised state rather than a ref because the value is READ DURING
  // RENDER as a style prop, which `react-hooks/refs` rightly forbids for refs.
  // The setter is never called: the driver mutates the value in place, so this
  // never re-renders — which matters, because a re-render mid-fade must not
  // disturb the list.
  const [reveal] = useState(() => new Animated.Value(0));
  const shownUri = painted?.uri ?? null;

  useEffect(() => {
    if (shownUri === null) {
      return;
    }
    if (reduceMotion) {
      reveal.setValue(1);
      return;
    }
    const anim = Animated.timing(reveal, {
      toValue: 1,
      duration: PHOTO_REVEAL_DURATION_MS,
      easing: Easing.out(Easing.quad),
      useNativeDriver: Platform.OS !== 'web',
    });
    anim.start();
    return () => {
      anim.stop();
    };
  }, [shownUri, reduceMotion, reveal]);

  const stateLabel = translate(
    painted === null
      ? 'library.stateIndexOnly'
      : painted.level === 'full'
        ? 'library.stateFull'
        : 'library.stateThumb',
  );

  return (
    <Pressable
      onPress={() => {
        onPress(photoId);
      }}
      style={[styles.tile, { width: size, height: size, backgroundColor: t.surface2 }]}
      accessibilityLabel={translate('library.tileLabel', {
        id: photoId,
        day: dayLabel,
        time: timeLabel,
        state: stateLabel,
      })}
    >
      {shownUri === null ? (
        <Hatching color={t.outlineVar} size={size} glyph={t.onSurfaceVar} />
      ) : (
        <Animated.View style={[styles.fill, { opacity: reveal }]}>
          <Image source={{ uri: shownUri }} style={styles.fill} resizeMode="cover" />
        </Animated.View>
      )}
      {/* "Full photo still queued". A dot, not a spinner: the preview is
          already a complete, useful picture, and nothing here is blocking. */}
      {painted?.level === 'thumb' && (
        <View style={[styles.dot, { backgroundColor: t.onPrimary, borderColor: t.scrim }]} />
      )}
    </Pressable>
  );
};

/**
 * Diagonal hatching, built from rotated views rather than an SVG or an asset.
 *
 * The point of the placeholder is that it does not look like a photo that
 * failed — it looks like a slot a photo belongs in. Hatching reads as
 * "reserved" at a glance and at thumbnail size, where a spinner reads as
 * "broken" after the first few seconds.
 */
const Hatching: React.FC<{ color: string; size: number; glyph: string }> = ({
  color,
  size,
  glyph,
}) => (
  <View style={styles.fill} pointerEvents="none">
    {[0.15, 0.4, 0.65, 0.9].map((fraction) => (
      <View
        key={fraction}
        style={[
          styles.hatch,
          {
            backgroundColor: color,
            top: size * fraction,
            width: size * 1.6,
            left: -size * 0.3,
          },
        ]}
      />
    ))}
    <View style={styles.glyph}>
      <Icon source={mapIcon('image')} size={Math.max(14, size * 0.28)} color={glyph} />
    </View>
  </View>
);

const styles = StyleSheet.create({
  tile: { overflow: 'hidden' },
  fill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  hatch: { position: 'absolute', height: 1, opacity: 0.5, transform: [{ rotate: '45deg' }] },
  glyph: { flex: 1, alignItems: 'center', justifyContent: 'center', opacity: 0.35 },
  dot: {
    position: 'absolute',
    right: 5,
    bottom: 5,
    width: 6,
    height: 6,
    borderRadius: 3,
    borderWidth: 0.5,
  },
});

export default React.memo(PhotoTile);
