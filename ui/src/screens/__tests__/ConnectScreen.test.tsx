import * as React from 'react';
import { render } from '@testing-library/react-native';
import { Platform } from 'react-native';
import ConnectScreen from '@/screens/ConnectScreen';
import { useBleConnection } from '@/hooks/use-ble-connection';
import type { ConnectState } from '@/hooks/use-ble-connection';

// `require()` inside a jest.mock() factory is the documented way to pull a
// module without breaking jest's "no out-of-scope variables" rule (the babel
// allowlist for mock factories permits `require`). Local alias only.

// ConnectScreen must not import ble-plx at module load (web/iOS early-return).
// Track whether ble-plx was ever required during a render.
let blePlxRequired = false;
jest.mock('react-native-ble-plx', () => {
  blePlxRequired = true;
  return {
    BleManager: jest.fn(),
    State: { Unsupported: 'Unsupported', PoweredOn: 'PoweredOn' },
    Subscription: { remove: jest.fn() },
  };
});

jest.mock('@/hooks/use-ble-connection', () => ({
  useBleConnection: jest.fn(),
}));

jest.mock('react-native-paper', () => {
  // Minimal Paper component stubs that pass through props (text, accessibilityLabel,
  // disabled, children) so the screen tests can assert visible strings + labels
  // without pulling in paper's heavy native dependencies (Animated, etc).
  // All `React.forwardRef`s are given a displayName so the `react/display-name`
  // lint rule is satisfied.
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factory must self-contain its modules
  const React = require('react');
  const passthrough = (type: string) => {
    const C = React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      React.useImperativeHandle(ref, () => ({}));
      const { children, ...rest } = props;
      return React.createElement(type, rest, children);
    });
    C.displayName = type;
    return C;
  };
  const Text = React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
    React.useImperativeHandle(ref, () => ({}));
    const { children, ...rest } = props;
    return React.createElement('Text', rest, children);
  });
  Text.displayName = 'Text';
  const Button = React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
    React.useImperativeHandle(ref, () => ({}));
    const { children, ...rest } = props;
    // Surface the disabled prop on the rendered element so tests can assert it.
    return React.createElement('Button', rest, children);
  });
  Button.displayName = 'Button';
  const Card = React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
    React.useImperativeHandle(ref, () => ({}));
    const { children, ...rest } = props;
    return React.createElement('Card', rest, children);
  });
  Card.displayName = 'Card';
  (Card as unknown as { Title: unknown }).Title = passthrough('Card.Title');
  (Card as unknown as { Content: unknown }).Content = passthrough('Card.Content');
  const Banner = React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
    React.useImperativeHandle(ref, () => ({}));
    const { children, ...rest } = props;
    return React.createElement('Banner', rest, children);
  });
  Banner.displayName = 'Banner';
  const ActivityIndicator = React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
    React.useImperativeHandle(ref, () => ({}));
    return React.createElement('ActivityIndicator', props);
  });
  ActivityIndicator.displayName = 'ActivityIndicator';
  return { Text, Button, Card, Banner, ActivityIndicator };
});

jest.mock('@/hooks/use-theme-tokens', () => ({
  useThemeTokens: () => ({
    bg: '#fff',
    surface: '#fff',
    onSurface: '#000',
    onSurfaceVar: '#666',
    primary: '#006',
    onPrimary: '#fff',
    secCont: '#eef',
    onSecCont: '#003',
    railBg: '#faf',
  }),
}));

const hookMock = useBleConnection as unknown as jest.Mock;

function setHookState(
  state: ConnectState,
  extra: Partial<ReturnType<typeof useBleConnection>> = {},
) {
  hookMock.mockReturnValue({
    state,
    devices: [],
    scanning: false,
    startScan: jest.fn(),
    connectDevice: jest.fn(),
    sendPing: jest.fn(),
    disconnectDevice: jest.fn(),
    ...extra,
  });
}

function renderScreen() {
  blePlxRequired = false;
  return render(<ConnectScreen />);
}

describe('ConnectScreen — Android states', () => {
  beforeEach(() => {
    (Platform as unknown as { OS: string }).OS = 'android';
    hookMock.mockReset();
  });

  it('renders the idle "Start scan" button', () => {
    setHookState({ kind: 'idle' });
    const { getByLabelText } = renderScreen();
    expect(getByLabelText('Start scan')).toBeTruthy();
    expect(getByLabelText('Connect screen')).toBeTruthy();
  });

  it('renders the Scanning… state', () => {
    setHookState({ kind: 'scanning' });
    const { getByLabelText } = renderScreen();
    expect(getByLabelText('Scanning')).toBeTruthy();
  });

  it('renders the Connecting… state', () => {
    setHookState({ kind: 'connecting' });
    const { getByLabelText } = renderScreen();
    expect(getByLabelText('Connecting')).toBeTruthy();
  });

  it('renders the device row "baby" while scanning', () => {
    setHookState(
      { kind: 'scanning' },
      {
        devices: [{ id: 'device-1', name: 'baby' } as never],
      },
    );
    const { getByLabelText } = renderScreen();
    expect(getByLabelText('baby')).toBeTruthy();
  });

  it('renders the Device not found banner with Retry', () => {
    setHookState({ kind: 'deviceNotFound' });
    const { getByLabelText } = renderScreen();
    expect(getByLabelText('Device not found')).toBeTruthy();
    expect(getByLabelText('Retry')).toBeTruthy();
  });

  it('renders the Permission required banner with Grant permissions', () => {
    setHookState({ kind: 'error', reason: 'permission_denied' });
    const { getByLabelText } = renderScreen();
    expect(getByLabelText('Permission required')).toBeTruthy();
    expect(getByLabelText('Grant permissions')).toBeTruthy();
  });

  it('renders the Disconnected banner on a generic error', () => {
    setHookState({ kind: 'error', reason: 'connect_failed' });
    const { getByLabelText } = renderScreen();
    expect(getByLabelText('Disconnected')).toBeTruthy();
  });

  it('renders the connected state with LINK_READY, Firmware Revision row, Send PING, Disconnect', () => {
    setHookState({
      kind: 'connected',
      firmwareRevision: 'baby-fw-1.0.0',
      linkReady: true,
      lastPing: null,
      lastPong: null,
      roundTripOk: false,
    });
    const { getByLabelText, getByText } = renderScreen();
    expect(getByLabelText('Connected')).toBeTruthy();
    expect(getByText('LINK_READY')).toBeTruthy();
    expect(getByText('Firmware Revision: baby-fw-1.0.0')).toBeTruthy();
    expect(getByLabelText('Send PING')).toBeTruthy();
    expect(getByLabelText('Disconnect')).toBeTruthy();
  });

  it('renders PING, PONG and Round-trip OK after the round-trip', () => {
    setHookState({
      kind: 'connected',
      firmwareRevision: 'baby-fw-1.0.0',
      linkReady: true,
      lastPing: 'PING',
      lastPong: 'PONG',
      roundTripOk: true,
    });
    const { getByText, getByLabelText } = renderScreen();
    expect(getByText('PING')).toBeTruthy();
    expect(getByText('PONG')).toBeTruthy();
    expect(getByLabelText('Round-trip OK')).toBeTruthy();
  });

  it('disables Send PING when linkReady is false', () => {
    setHookState({
      kind: 'connected',
      firmwareRevision: 'baby-fw-1.0.0',
      linkReady: false,
      lastPing: null,
      lastPong: null,
      roundTripOk: false,
    });
    const { getByLabelText } = renderScreen();
    const sendPing = getByLabelText('Send PING');
    // react-native-paper Button surfaces disabled state via the native `disabled` prop.
    expect(sendPing.props.disabled).toBe(true);
  });
});

describe('ConnectScreen — web/iOS early-return', () => {
  beforeEach(() => {
    hookMock.mockReset();
  });

  it('renders the Android-only card on web and never imports ble-plx', () => {
    (Platform as unknown as { OS: string }).OS = 'web';
    setHookState({ kind: 'idle' });
    const { getByText } = renderScreen();
    expect(getByText('This feature is Android-only.')).toBeTruthy();
    expect(blePlxRequired).toBe(false);
  });

  it('renders the Android-only card on iOS', () => {
    (Platform as unknown as { OS: string }).OS = 'ios';
    setHookState({ kind: 'idle' });
    const { getByText } = renderScreen();
    expect(getByText('This feature is Android-only.')).toBeTruthy();
    expect(blePlxRequired).toBe(false);
  });
});
