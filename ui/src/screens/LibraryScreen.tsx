import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  Animated,
  FlatList,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ViewToken,
} from 'react-native';
import { ActivityIndicator, FAB, Text } from 'react-native-paper';
import AppBar from '@/components/AppBar';
import LibraryHeader from '@/components/LibraryHeader';
import NoDeviceCard from '@/components/NoDeviceCard';
import PhotoDayHeader from '@/components/PhotoDayHeader';
import PhotoTile from '@/components/PhotoTile';
import PhotoViewer from '@/components/PhotoViewer';
import TimelineScrubber from '@/components/TimelineScrubber';
import { PHOTO_GRID_GAP, SCRUBBER_MIN_SCREENS, SCRUBBER_WIDTH } from '@/constants/photos';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { useLocale } from '@/contexts/LocaleContext';
import { usePhotoCapture } from '@/hooks/use-photo-capture';
import { useThemeTokens } from '@/hooks/use-theme-tokens';
import * as photoSync from '@/services/photo-sync';
import { mapIcon } from '@/constants/icons';
import { selectDeviceIndex, usePhotoIndexStore } from '@/stores/photo-index-store';
import { connectionModeOf, isWifiMode } from '@/utils/device-helpers';
import { buildTimeline, type TimelineItem } from '@/utils/photo-timeline';

/**
 * The whole archive, newest first, grouped by day.
 *
 * Reads; it does not fetch. The engine that fills the archive is mounted in
 * `AppShell`, above the router, so it keeps running when the user leaves this
 * screen — which is the point of filling in the background.
 *
 * The list is a `FlatList` over pre-chunked rows with an exact `getItemLayout`
 * from `photo-timeline.ts`; see that module for why it is not a `SectionList`.
 */

const LibraryScreen = () => {
  const t = useThemeTokens();
  const { t: translate, locale } = useLocale();
  const { devices, selectedDevice } = useDevicesPanel();
  const device = selectedDevice ?? devices[0] ?? null;
  const deviceId = device?.id ?? null;

  const index = usePhotoIndexStore((state) =>
    deviceId === null ? undefined : selectDeviceIndex(state, deviceId),
  );

  // Pixels are HTTP-only and HTTP exists only while Wi-Fi is the active
  // transport, so Bluetooth is not "offline" — it is a different, complete
  // state with its own line of copy.
  const canFetch = device !== null && isWifiMode(connectionModeOf(device));
  const online =
    canFetch &&
    device.ip != null &&
    (device.wifiState === 'connected' || device.wifiState === 'error');

  // Starts at a sensible width so the first frame is never zero-height, then is
  // corrected by the container's own layout. `onLayout` rather than
  // `useWindowDimensions` because what matters is the width left AFTER the nav
  // rail and, later, the scrubber — which only the container knows.
  const [listWidth, setListWidth] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);

  // Resolved once, at mount. `Date.now()` in the memo body is an impure call
  // during render (the React Compiler rules are enforced here), and "Today"
  // only has to be right for the session the user is in — a timeline that
  // silently relabelled its top section at midnight would be stranger than one
  // that waits for the next visit.
  const [now] = useState(() => Date.now());
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    setListWidth(event.nativeEvent.layout.width);
    setViewportHeight(event.nativeEvent.layout.height);
  }, []);

  // The scrubber's thumb follows this with no re-render: `setValue` on a
  // JS-driven Animated.Value mutates in place. A `useState` here would
  // re-render the whole list on every scroll frame.
  const [scrollY] = useState(() => new Animated.Value(0));
  const listRef = useRef<FlatList<TimelineItem> | null>(null);

  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      scrollY.setValue(event.nativeEvent.contentOffset.y);
    },
    [scrollY],
  );

  const onSeek = useCallback((offset: number) => {
    listRef.current?.scrollToOffset({ offset, animated: false });
  }, []);

  const timeline = useMemo(
    () =>
      buildTimeline({
        photos: index?.photos ?? [],
        firstSeenTs: index?.firstSeenTs ?? {},
        hiddenIds: index?.hiddenIds ?? [],
        listWidth: listWidth - SCRUBBER_WIDTH,
        locale,
        now,
        labels: {
          today: translate('library.today'),
          yesterday: translate('library.yesterday'),
        },
      }),
    // Deliberately NOT depending on the sync progress or on what each photo
    // holds: those change hundreds of times per sweep and change nothing about
    // the layout. Rebuilding here would relayout the whole list on every
    // downloaded preview.
    [index, listWidth, locale, now, translate],
  );

  // Decided from the layout actually rendered, not from an estimate. The rail's
  // width is reserved whether or not it appears, so the timeline is built once
  // and its real `totalHeight` answers the question — no magic row height, and
  // no feedback loop between "is the rail there" and "how tall is the list".
  const showScrubber =
    viewportHeight > 0 && timeline.totalHeight > viewportHeight * SCRUBBER_MIN_SCREENS;

  const getItemLayout = useCallback(
    (_: unknown, i: number) => ({
      length: (timeline.offsets[i + 1] ?? 0) - (timeline.offsets[i] ?? 0),
      offset: timeline.offsets[i] ?? 0,
      index: i,
    }),
    [timeline],
  );

  // Created once. RN throws "Changing onViewableItemsChanged on the fly is not
  // supported", and the `useState(() => …)` idiom is what `PhotosScreen`
  // already uses for a value that must be stable but cannot be a ref read
  // during render.
  const [viewabilityPairs] = useState(() => [
    {
      viewabilityConfig: { itemVisiblePercentThreshold: 10, minimumViewTime: 80 },
      onViewableItemsChanged: ({ viewableItems }: { viewableItems: ViewToken[] }) => {
        const ids: number[] = [];
        for (const token of viewableItems) {
          const item = token.item as TimelineItem | undefined;
          if (item?.kind === 'row') {
            ids.push(...item.ids);
          }
        }
        // A plain module call, not a setState: scrolling must cost zero
        // renders, and the engine is not React state.
        photoSync.setVisible(ids);
      },
    },
  ]);

  // The capture the user asks for HERE. A photo taken by pressing the button on
  // the camera arrives as a `PHOTO:<id>` announcement instead and is handled by
  // `utils/status-effects`, which both transports share — so this path covers
  // only the case where the app already knows the id from the HTTP response.
  //
  // The device's capture time (`takenAt`) dates the photo when it has one.
  // Either way the index insert records NOW as the first sighting rather than
  // the refresh that would otherwise discover it — the fallback date for a
  // photo the device could not date.
  const notePhotoCaptured = usePhotoIndexStore((state) => state.notePhotoCaptured);
  const onCaptured = useCallback(
    (capturedDeviceId: string, photoId: number, takenAt?: number) => {
      notePhotoCaptured(capturedDeviceId, photoId, Date.now(), takenAt);
      photoSync.requestPriority(photoId);
    },
    [notePhotoCaptured],
  );
  const { capture, capturing, canCapture } = usePhotoCapture(device, onCaptured);

  const [openId, setOpenId] = useState<number | null>(null);
  const openPhoto = useCallback((photoId: number) => {
    setOpenId(photoId);
  }, []);
  const closePhoto = useCallback(() => {
    setOpenId(null);
  }, []);

  const renderItem = useCallback(
    ({ item }: { item: TimelineItem }) => {
      if (item.kind === 'header') {
        return <PhotoDayHeader label={item.label} count={item.count} />;
      }
      return (
        <View style={[styles.row, { height: timeline.rowHeight, gap: PHOTO_GRID_GAP }]}>
          {item.ids.map((id) => (
            <PhotoTile
              key={id}
              deviceId={deviceId ?? ''}
              photoId={id}
              size={timeline.cellSize}
              dayLabel={timeline.labelsById.get(id)?.day ?? ''}
              timeLabel={timeline.labelsById.get(id)?.time ?? ''}
              onPress={openPhoto}
            />
          ))}
        </View>
      );
    },
    [timeline, deviceId, openPhoto],
  );

  if (device === null) {
    return (
      <View style={[styles.container, { backgroundColor: t.bg }]}>
        <AppBar title={translate('library.title')} />
        <NoDeviceCard />
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: t.bg }]}>
      <LibraryHeader title={translate('library.title')} online={online} canFetch={canFetch} />
      <View style={styles.listArea} onLayout={onLayout}>
        {timeline.items.length === 0 ? (
          <Text style={[styles.empty, { color: t.onSurfaceVar }]}>
            {translate('library.empty')}
          </Text>
        ) : (
          <View style={styles.listRow}>
            <FlatList
              ref={listRef}
              style={styles.list}
              data={timeline.items}
              keyExtractor={keyOf}
              renderItem={renderItem}
              getItemLayout={getItemLayout}
              stickyHeaderIndices={timeline.headerIndices}
              viewabilityConfigCallbackPairs={viewabilityPairs}
              onScroll={onScroll}
              scrollEventThrottle={16}
              initialNumToRender={12}
              maxToRenderPerBatch={4}
              windowSize={5}
            />
            {showScrubber && (
              <TimelineScrubber
                monthTicks={timeline.monthTicks}
                totalHeight={timeline.totalHeight}
                viewportHeight={viewportHeight}
                scrollY={scrollY}
                onSeek={onSeek}
              />
            )}
          </View>
        )}
      </View>

      {/* Above the scrubber, out of the way of the last row. Disabled rather
          than hidden when the link cannot carry a capture: the control is part
          of the screen's shape, and hiding it would move the layout each time
          the transport changed. */}
      <FAB
        icon={mapIcon('photo_camera')}
        style={styles.fab}
        onPress={() => {
          void capture();
        }}
        disabled={!canCapture || capturing}
        accessibilityLabel={translate('photos.capture')}
      />
      {capturing && (
        <View style={styles.capturing} pointerEvents="none">
          <ActivityIndicator />
        </View>
      )}

      {openId !== null && deviceId !== null && (
        <PhotoViewer
          deviceId={deviceId}
          photoId={openId}
          dayLabel={timeline.labelsById.get(openId)?.day ?? ''}
          timeLabel={timeline.labelsById.get(openId)?.time ?? ''}
          canFetch={online}
          onClose={closePhoto}
        />
      )}
    </View>
  );
};

function keyOf(item: TimelineItem, i: number): string {
  return item.kind === 'header' ? `d${item.dayKey}` : `r${item.dayKey}-${i}`;
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  listArea: { flex: 1, paddingHorizontal: 2 },
  listRow: { flex: 1, flexDirection: 'row' },
  list: { flex: 1 },
  row: { flexDirection: 'row' },
  empty: { fontSize: 15, textAlign: 'center', marginTop: 48 },
  fab: { position: 'absolute', right: 18, bottom: 22 },
  capturing: { position: 'absolute', right: 34, bottom: 38 },
});

export default LibraryScreen;
