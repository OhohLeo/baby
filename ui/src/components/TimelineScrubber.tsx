import React, { useCallback, useMemo, useState } from 'react';
import { Animated, PanResponder, StyleSheet, View } from 'react-native';
import { Text } from 'react-native-paper';
import { SCRUBBER_WIDTH } from '@/constants/photos';
import { useLocale } from '@/contexts/LocaleContext';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import type { MonthTick } from '@/utils/photo-timeline';

/**
 * The right-hand rail: drag it to cross months at a time.
 *
 * A SIBLING of the list, not an overlay. Reserving its width makes a whole
 * class of bug structurally impossible — an absolute rail plus a content
 * padding would put a transparent gesture region over the fourth column, which
 * is the fourth photo of every single row.
 *
 * Month positions come from the timeline's prefix-sum table, never from
 * `onLayout`. In a virtualised list `onLayout` fires only for headers that have
 * actually rendered, so a measured rail would have no offset for exactly the
 * regions the user has never scrolled to — the ones it exists to reach.
 *
 * `PanResponder` from RN core rather than `react-native-gesture-handler`,
 * which is installed but has no import anywhere in `src/`. The app tree has no
 * `GestureHandlerRootView` — `_layout.tsx` renders `<Slot />`, and expo-router
 * injects that root only inside `StackView` — so an RNGH gesture would
 * silently do nothing on Android. Wrapping the whole app to fix that would
 * change touch dispatch for every existing screen and every existing E2E flow,
 * for one 38 px rail. Reanimated would buy nothing either: the drag drives
 * `scrollToOffset`, which is a JS-thread call.
 */

type TimelineScrubberProps = {
  monthTicks: readonly MonthTick[];
  totalHeight: number;
  viewportHeight: number;
  /** Live scroll position. Drives the thumb with no re-render. */
  scrollY: Animated.Value;
  onSeek: (offset: number) => void;
};

const THUMB_HEIGHT = 42;

const TimelineScrubber: React.FC<TimelineScrubberProps> = ({
  monthTicks,
  totalHeight,
  viewportHeight,
  scrollY,
  onSeek,
}) => {
  const t = useThemeTokens();
  const { t: translate } = useLocale();
  const [railHeight, setRailHeight] = useState(0);
  const [bubble, setBubble] = useState<{ label: string; y: number } | null>(null);

  const scrollable = Math.max(1, totalHeight - viewportHeight);
  const travel = Math.max(1, railHeight - THUMB_HEIGHT);

  const seekTo = useCallback(
    (locationY: number): void => {
      const ratio = Math.min(1, Math.max(0, (locationY - THUMB_HEIGHT / 2) / travel));
      const offset = ratio * scrollable;
      onSeek(offset);
      const label = labelAt(monthTicks, offset);
      setBubble(label === null ? null : { label, y: locationY });
    },
    [travel, scrollable, monthTicks, onSeek],
  );

  // Created once per geometry change. `PanResponder.create` is cheap, but the
  // handlers close over `seekTo`, so it must be rebuilt when that does.
  const responder = useMemo(
    () =>
      PanResponder.create({
        // Capture, so a drag starting on the rail is never treated as a scroll
        // of the list behind it. There is nothing to arbitrate against: the
        // rail is a sibling and owns its own width.
        onStartShouldSetPanResponderCapture: () => true,
        onMoveShouldSetPanResponderCapture: () => true,
        onPanResponderGrant: (event) => {
          seekTo(event.nativeEvent.locationY);
        },
        onPanResponderMove: (event) => {
          seekTo(event.nativeEvent.locationY);
        },
        onPanResponderRelease: () => {
          setBubble(null);
        },
        onPanResponderTerminate: () => {
          setBubble(null);
        },
      }),
    [seekTo],
  );

  const thumbY = scrollY.interpolate({
    inputRange: [0, scrollable],
    outputRange: [0, travel],
    extrapolate: 'clamp',
  });

  return (
    <View
      style={[styles.rail, { width: SCRUBBER_WIDTH }]}
      onLayout={(event) => {
        setRailHeight(event.nativeEvent.layout.height);
      }}
      accessibilityLabel={translate('library.scrubber')}
      // Decorative accelerator: scrolling works without it, and a screen reader
      // has better ways to move through a list than a pixel rail.
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      {...responder.panHandlers}
    >
      {monthTicks.map((tick) => (
        <Text
          key={tick.label}
          style={[styles.tick, { color: t.onSurfaceVar, top: (tick.offset / scrollable) * travel }]}
          numberOfLines={1}
        >
          {tick.label}
        </Text>
      ))}

      <Animated.View
        style={[styles.thumb, { backgroundColor: t.secCont, transform: [{ translateY: thumbY }] }]}
        pointerEvents="none"
      />

      {bubble !== null && (
        <View
          style={[styles.bubble, { backgroundColor: t.primary, top: bubble.y - 16 }]}
          pointerEvents="none"
        >
          <Text style={[styles.bubbleText, { color: t.onPrimary }]}>{bubble.label}</Text>
        </View>
      )}
    </View>
  );
};

/** The month a scroll offset lands in — the last tick at or above it. */
function labelAt(ticks: readonly MonthTick[], offset: number): string | null {
  let found: string | null = ticks[0]?.label ?? null;
  for (const tick of ticks) {
    if (tick.offset <= offset) {
      found = tick.label;
    } else {
      break;
    }
  }
  return found;
}

const styles = StyleSheet.create({
  rail: { alignItems: 'center' },
  tick: { position: 'absolute', fontSize: 10, opacity: 0.7 },
  thumb: { position: 'absolute', right: 4, width: 4, height: THUMB_HEIGHT, borderRadius: 2 },
  bubble: {
    position: 'absolute',
    right: SCRUBBER_WIDTH,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
  },
  bubbleText: { fontSize: 13, fontWeight: '600' },
});

export default TimelineScrubber;
