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
import { ActivityIndicator, Button, FAB, Text } from 'react-native-paper';
import AppBar from '@/components/AppBar';
import LibraryHeader from '@/components/LibraryHeader';
import M3Card from '@/components/M3Card';
import PhotoDayHeader from '@/components/PhotoDayHeader';
import PhotoTile from '@/components/PhotoTile';
import PhotoViewer from '@/components/PhotoViewer';
import TimelineScrubber from '@/components/TimelineScrubber';
import { PHOTO_GRID_GAP, SCRUBBER_MIN_SCREENS, SCRUBBER_WIDTH } from '@/constants/photos';
import { useDevicesPanel } from '@/contexts/DevicesContext';
import { useLocale } from '@/contexts/LocaleContext';
import { usePhotoCapture } from '@/hooks/use-photo-capture';
import { usePhotoSyncProgress } from '@/hooks/use-photo-sync';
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
  const { devices, selectedDevice, openDevices } = useDevicesPanel();
  const device = selectedDevice ?? devices[0] ?? null;
  const deviceId = device?.id ?? null;

  const index = usePhotoIndexStore((state) =>
    deviceId === null ? undefined : selectDeviceIndex(state, deviceId),
  );
  const progress = usePhotoSyncProgress();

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

  // Two passes would be circular — the rail's presence changes the cell size,
  // which changes the total height, which decides whether the rail appears. So
  // the decision is made on the UNRESERVED height, which only ever overestimates
  // slightly, and then held: a rail that flickered in and out mid-scroll would
  // be worse than one that appears a few rows early.
  const showScrubber = useMemo(() => {
    const rows = Math.ceil((index?.photos.length ?? 0) / 4);
    return viewportHeight > 0 && rows * 90 > viewportHeight * SCRUBBER_MIN_SCREENS;
  }, [index, viewportHeight]);

  const timeline = useMemo(
    () =>
      buildTimeline({
        photos: index?.photos ?? [],
        firstSeenTs: index?.firstSeenTs ?? {},
        hiddenIds: index?.hiddenIds ?? [],
        listWidth: listWidth - (showScrubber ? SCRUBBER_WIDTH : 0),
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
    [index, listWidth, showScrubber, locale, now, translate],
  );

  const dayLabelOf = useMemo(() => {
    const byKey = new Map<string, string>();
    for (const item of timeline.items) {
      if (item.kind === 'header') {
        byKey.set(item.dayKey, item.label);
      }
    }
    return byKey;
  }, [timeline]);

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

  // Both halves of "a new photo appears at the top immediately": this one for
  // a capture the user asks for here, and `useDeviceBleSession` for one taken
  // by pressing the button on the camera itself. The index insert dates the
  // photo to NOW rather than to the refresh that would otherwise discover it,
  // which is the only way a timeline built on discovery dates gets real days.
  const notePhotoCaptured = usePhotoIndexStore((state) => state.notePhotoCaptured);
  const onCaptured = useCallback(
    (capturedDeviceId: string, photoId: number) => {
      notePhotoCaptured(capturedDeviceId, photoId, Date.now());
      photoSync.requestPriority(photoId);
    },
    [notePhotoCaptured],
  );
  const { capture, capturing, canCapture } = usePhotoCapture(device, onCaptured);

  const togglePause = useCallback(() => {
    photoSync.setUserPaused(!progress.paused);
  }, [progress.paused]);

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
              dayLabel={dayLabelOf.get(item.dayKey) ?? ''}
              timeLabel={timeLabelOf(index?.firstSeenTs[id], locale)}
              onPress={openPhoto}
            />
          ))}
        </View>
      );
    },
    [timeline, deviceId, dayLabelOf, index, locale, openPhoto],
  );

  if (device === null) {
    return (
      <View style={[styles.container, { backgroundColor: t.bg }]}>
        <AppBar title={translate('library.title')} />
        <M3Card elevated style={styles.card} contentStyle={styles.cardContent}>
          <Text style={[styles.body, { color: t.onSurface }]}>
            {translate('settings.noDeviceSelected')}
          </Text>
          <Text style={[styles.hint, { color: t.onSurfaceVar }]}>
            {translate('settings.openDevicesHint')}
          </Text>
          <Button
            mode="outlined"
            onPress={openDevices}
            accessibilityLabel={translate('nav.openDevices')}
          >
            {translate('common.devices')}
          </Button>
        </M3Card>
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: t.bg }]}>
      <LibraryHeader
        title={translate('library.title')}
        progress={progress}
        online={online}
        canFetch={canFetch}
        onLinkPress={photoSync.forceSync}
        onPauseToggle={togglePause}
      />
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
          dayLabel={dayLabelOf.get(dayKeyOf(index?.firstSeenTs[openId])) ?? ''}
          timeLabel={timeLabelOf(index?.firstSeenTs[openId], locale)}
          canFetch={online}
          onClose={closePhoto}
        />
      )}
    </View>
  );
};

/** The timeline's day key for a timestamp: local midnight, as a string. */
function dayKeyOf(ms: number | undefined): string {
  if (ms === undefined) {
    return '';
  }
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return String(date.getTime());
}

function keyOf(item: TimelineItem, i: number): string {
  return item.kind === 'header' ? `d${item.dayKey}` : `r${item.dayKey}-${i}`;
}

/** `HH:mm` for a tile's accessible label, with the locale passed explicitly. */
function timeLabelOf(ms: number | undefined, locale: string): string {
  if (ms === undefined) {
    return '';
  }
  return new Date(ms).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  listArea: { flex: 1, paddingHorizontal: 2 },
  listRow: { flex: 1, flexDirection: 'row' },
  list: { flex: 1 },
  row: { flexDirection: 'row' },
  card: { margin: 16 },
  cardContent: { gap: 8 },
  body: { fontSize: 15, textAlign: 'center' },
  hint: { fontSize: 13, textAlign: 'center' },
  empty: { fontSize: 15, textAlign: 'center', marginTop: 48 },
  fab: { position: 'absolute', right: 18, bottom: 22 },
  capturing: { position: 'absolute', right: 34, bottom: 38 },
});

export default LibraryScreen;
