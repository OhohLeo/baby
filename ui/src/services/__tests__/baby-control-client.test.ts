import { clientFor, closeClient } from '@/services/baby-control-client';

// The client is where "the app does not know which transport it is on" is either
// true or false, so these assertions are about routing and about the one event
// that legitimately arrives twice.

const mockStatusHandlers: ((raw: string) => void)[] = [];
const mockLogHandlers: ((line: string) => void)[] = [];
const mockBleRemove = jest.fn();

jest.mock('@/services/ble', () => ({
  subscribeStatusTokens: (_id: string, cb: (raw: string) => void) => {
    mockStatusHandlers.push(cb);
    return { remove: mockBleRemove, ready: Promise.resolve() };
  },
  subscribeLogStream: (_id: string, cb: (line: string) => void) => {
    mockLogHandlers.push(cb);
    return { remove: mockBleRemove };
  },
}));

const mockSseHandlers: {
  onStatus?: (json: string) => void;
  onLog?: (json: string) => void;
  onError?: () => void;
} = {};
const mockSseRemove = jest.fn();
const mockSseOpened: { logs?: boolean }[] = [];

jest.mock('@/services/sse', () => ({
  openEventStream: (
    _baseUrl: string,
    opts: { logs?: boolean },
    handlers: {
      onStatus: (json: string) => void;
      onLog: (json: string) => void;
      onError: () => void;
    },
  ) => {
    mockSseOpened.push(opts);
    mockSseHandlers.onStatus = handlers.onStatus;
    mockSseHandlers.onLog = handlers.onLog;
    mockSseHandlers.onError = handlers.onError;
    return { remove: mockSseRemove, ready: Promise.resolve() };
  },
}));

const bleDevice = () => ({ id: 'dev-1', onWifi: false });
const wifiDevice = () => ({ id: 'dev-wifi', ip: '10.0.0.5', onWifi: true });

beforeEach(() => {
  mockStatusHandlers.length = 0;
  mockLogHandlers.length = 0;
  mockSseOpened.length = 0;
  mockBleRemove.mockClear();
  mockSseRemove.mockClear();
  closeClient('dev-1');
  closeClient('dev-wifi');
});

describe('clientFor', () => {
  it('uses Bluetooth for a bluetooth device', () => {
    const seen: string[] = [];
    clientFor(bleDevice()).on('status', (raw) => seen.push(raw));
    expect(mockStatusHandlers).toHaveLength(1);
    expect(mockSseOpened).toHaveLength(0);
    mockStatusHandlers[0]!('TRANSPORT:ble');
    expect(seen).toEqual(['TRANSPORT:ble']);
  });

  it('uses the event stream for a Wi-Fi device', () => {
    const seen: string[] = [];
    clientFor(wifiDevice()).on('status', (raw) => seen.push(raw));
    expect(mockSseOpened).toHaveLength(1);
    expect(mockStatusHandlers).toHaveLength(0);
    // The envelope carries the canonical token; the client parses it with the
    // SAME parser it runs on a BLE payload.
    mockSseHandlers.onStatus?.('{"event":"PHOTO","value":"42","token":"PHOTO:42","timestamp":1}');
    expect(seen).toEqual(['PHOTO:42']);
  });

  it('opts into the log feed only when someone listens for logs', () => {
    clientFor(wifiDevice()).on('status', () => {});
    expect(mockSseOpened[0]?.logs).toBe(false);
    clientFor(wifiDevice()).on('log_stream', () => {});
    // Reopened with the opt-in, because it is a connect-time query parameter.
    expect(mockSseOpened[1]?.logs).toBe(true);
  });

  it('tears the transport down when the last listener goes', () => {
    const off = clientFor(bleDevice()).on('status', () => {});
    expect(mockBleRemove).not.toHaveBeenCalled();
    off();
    expect(mockBleRemove).toHaveBeenCalled();
  });

  it('keeps the transport while another listener remains', () => {
    const client = clientFor(bleDevice());
    const offA = client.on('status', () => {});
    client.on('status', () => {});
    offA();
    expect(mockBleRemove).not.toHaveBeenCalled();
  });

  it('deduplicates the TRANSPORT event that the switch window emits twice', () => {
    // During SWITCH:ble the device emits TRANSPORT:ble on the SSE stream AND on
    // the new BLE link, because setActiveTransport runs one line before the HTTP
    // server stops. One switch must produce one UI transition.
    const seen: string[] = [];
    clientFor(bleDevice()).on('status', (raw) => seen.push(raw));
    mockStatusHandlers[0]!('TRANSPORT:ble');
    mockStatusHandlers[0]!('TRANSPORT:ble');
    expect(seen).toEqual(['TRANSPORT:ble']);
  });

  it('does NOT deduplicate repeated NETWORKS, because the repeat is the delivery', () => {
    // The device sends NETWORKS: three times on purpose: right after a scan the
    // radio is Wi-Fi-biased and a single notify is frequently lost. Blanket
    // deduplication would break provisioning.
    const seen: string[] = [];
    clientFor(bleDevice()).on('status', (raw) => seen.push(raw));
    mockStatusHandlers[0]!('NETWORKS:a,b');
    mockStatusHandlers[0]!('NETWORKS:a,b');
    expect(seen).toEqual(['NETWORKS:a,b', 'NETWORKS:a,b']);
  });

  it('closes the failed stream before scheduling a reopen', () => {
    // On web the underlying EventSource reconnects by itself, so forgetting the
    // handle instead of closing it leaves one running while a second is opened —
    // listeners accumulate against a device that accepts two, and the survivors
    // deliver every event twice.
    clientFor(wifiDevice()).on('status', () => {});
    expect(mockSseRemove).not.toHaveBeenCalled();
    mockSseHandlers.onError?.();
    expect(mockSseRemove).toHaveBeenCalledTimes(1);
  });

  it('reopens without the log opt-in when the last log listener goes', () => {
    // Losing the last log listener has to reopen for the same reason gaining the
    // first one does: `?logs=1` is a connect-time parameter. Without it, leaving
    // the log screen left the device streaming for the rest of the session.
    const client = clientFor(wifiDevice());
    client.on('status', () => {});
    const offLogs = client.on('log_stream', () => {});
    expect(mockSseOpened[1]?.logs).toBe(true);
    offLogs();
    expect(mockSseOpened[2]?.logs).toBe(false);
  });

  it('ignores a malformed event payload rather than throwing', () => {
    const seen: string[] = [];
    clientFor(wifiDevice()).on('status', (raw) => seen.push(raw));
    expect(() => mockSseHandlers.onStatus?.('not json')).not.toThrow();
    expect(() => mockSseHandlers.onStatus?.('{"no":"token"}')).not.toThrow();
    expect(seen).toEqual([]);
  });
});
