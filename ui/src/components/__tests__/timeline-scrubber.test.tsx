import React from 'react';
import { Animated } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import TimelineScrubber from '@/components/TimelineScrubber';
import type { MonthTick } from '@/utils/photo-timeline';

jest.mock('@/contexts/LocaleContext', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/__tests__/test-support').localeContextMock(),
);
jest.mock(
  '@/hooks/use-theme-tokens',
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  () => require('@/__tests__/test-support').themeTokensMock(),
);
jest.mock('react-native-paper', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const rn = require('react-native');
  return { Text: rn.Text };
});

const TICKS: MonthTick[] = [
  { label: 'Sep 26', offset: 0 },
  { label: 'Aug 26', offset: 4_000 },
  { label: 'Jul 26', offset: 9_000 },
];

/** Everything inside the rail is hidden from the a11y tree along with it. */
const SHOWN = { includeHiddenElements: true } as const;

const RAIL_HEIGHT = 400;
const TOTAL = 10_000;
const VIEWPORT = 800;

function renderRail(onSeek = jest.fn()) {
  render(
    <TimelineScrubber
      monthTicks={TICKS}
      totalHeight={TOTAL}
      viewportHeight={VIEWPORT}
      scrollY={new Animated.Value(0)}
      onSeek={onSeek}
    />,
  );
  // `includeHiddenElements` because the rail hides itself from the
  // accessibility tree ON PURPOSE — it is a pixel accelerator, and a screen
  // reader has better ways through a list. That is asserted below.
  const find = () => screen.getByLabelText('library.scrubber', { includeHiddenElements: true });
  // Rails measure themselves; nothing lays out under `testEnvironment: 'node'`.
  find().props.onLayout({ nativeEvent: { layout: { height: RAIL_HEIGHT, width: 38 } } });
  return { rail: find(), onSeek };
}

/** Drive the drag the touch system would have produced. */
function drag(rail: { props: Record<string, unknown> }, locationY: number) {
  const config = rail.props.panConfig as {
    onPanResponderGrant: (e: unknown) => void;
    onPanResponderMove: (e: unknown) => void;
    onPanResponderRelease: () => void;
  };
  config.onPanResponderGrant({ nativeEvent: { locationY } });
  config.onPanResponderMove({ nativeEvent: { locationY } });
  return config;
}

describe('seeking', () => {
  it('maps the top of the rail to the top of the archive', () => {
    const { rail, onSeek } = renderRail();
    drag(rail, 0);
    expect(onSeek).toHaveBeenLastCalledWith(0);
  });

  it('maps the bottom of the rail to the end of the scrollable range', () => {
    const { rail, onSeek } = renderRail();
    drag(rail, RAIL_HEIGHT);
    expect(onSeek).toHaveBeenLastCalledWith(TOTAL - VIEWPORT);
  });

  it('clamps rather than seeking past either end', () => {
    const { rail, onSeek } = renderRail();
    drag(rail, -500);
    expect(onSeek).toHaveBeenLastCalledWith(0);
    drag(rail, RAIL_HEIGHT * 4);
    expect(onSeek).toHaveBeenLastCalledWith(TOTAL - VIEWPORT);
  });

  it('seeks on the first touch, not only once the finger moves', () => {
    const { rail, onSeek } = renderRail();
    const config = rail.props.panConfig as { onPanResponderGrant: (e: unknown) => void };
    config.onPanResponderGrant({ nativeEvent: { locationY: 100 } });
    expect(onSeek).toHaveBeenCalled();
  });
});

describe('the bubble', () => {
  it('names the month under the finger', () => {
    const { rail } = renderRail();
    drag(rail, RAIL_HEIGHT);
    expect(screen.getByText('Jul 26', SHOWN)).toBeTruthy();
  });

  it('shows the newest month at the top of the rail', () => {
    const { rail } = renderRail();
    drag(rail, 0);
    expect(screen.getByText('Sep 26', SHOWN)).toBeTruthy();
  });

  it('disappears when the finger lifts', () => {
    const { rail } = renderRail();
    const config = drag(rail, RAIL_HEIGHT);
    config.onPanResponderRelease();
    // The tick labels remain — it is the floating bubble that goes.
    expect(screen.getAllByText('Jul 26', SHOWN)).toHaveLength(1);
  });
});

describe('month ticks', () => {
  it('labels every month it was given', () => {
    renderRail();
    for (const tick of TICKS) {
      expect(screen.getAllByText(tick.label, SHOWN).length).toBeGreaterThan(0);
    }
  });
});

describe('accessibility', () => {
  it('is hidden from screen readers — it is an accelerator, not a control', () => {
    const { rail } = renderRail();
    expect(rail.props.accessibilityElementsHidden).toBe(true);
  });
});
