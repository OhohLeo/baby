import { useBatteryStore } from '@/stores/battery-store';
import { handleStatusToken, type StatusEffectContext } from '@/utils/status-effects';

// One handler feeds both transports, so these assertions are what stops the
// Bluetooth session and the Wi-Fi session drifting on what an event MEANS.

function makeCtx(overrides: Partial<StatusEffectContext> = {}): {
  ctx: StatusEffectContext;
  setLatestPhotoId: jest.Mock;
  notePhotoCaptured: jest.Mock;
  requestPhotoPriority: jest.Mock;
  pushNotification: jest.Mock;
  updateDevice: jest.Mock;
} {
  const setLatestPhotoId = jest.fn();
  const notePhotoCaptured = jest.fn();
  const requestPhotoPriority = jest.fn();
  const pushNotification = jest.fn();
  const updateDevice = jest.fn();
  return {
    setLatestPhotoId,
    notePhotoCaptured,
    requestPhotoPriority,
    pushNotification,
    updateDevice,
    ctx: {
      deviceId: 'dev-1',
      deviceShort: 'Baby',
      bluetoothSwitchInFlight: false,
      setLatestPhotoId,
      notePhotoCaptured,
      requestPhotoPriority,
      pushNotification,
      translate: ((key: string) => key) as StatusEffectContext['translate'],
      updateDevice,
      ...overrides,
    } as StatusEffectContext,
  };
}

describe('handleStatusToken', () => {
  it('records a photo and announces it', () => {
    const { ctx, setLatestPhotoId, pushNotification } = makeCtx();
    handleStatusToken('PHOTO:42', ctx);
    expect(setLatestPhotoId).toHaveBeenCalledWith('dev-1', 42);
    expect(pushNotification).toHaveBeenCalledTimes(1);
  });

  it('puts the photo in the library index, whichever transport delivered it', () => {
    // The handler is shared, so a capture announced over Wi-Fi SSE reaches the
    // timeline exactly as a Bluetooth one does — and dated to now, which is the
    // only real date the app can have for a device with no clock.
    const { ctx, notePhotoCaptured } = makeCtx();
    handleStatusToken('PHOTO:42', ctx);
    expect(notePhotoCaptured).toHaveBeenCalledWith('dev-1', 42, expect.any(Number));
  });

  it('fetches the announced photo instead of leaving it for the sweep', () => {
    // Recording the id is not enough. The sweep would reach it eventually — and
    // if the queue has already run dry, never, because nothing else restarts
    // the engine. The photo the user just took is the one they are waiting for.
    const { ctx, requestPhotoPriority } = makeCtx();
    handleStatusToken('PHOTO:42', ctx);
    expect(requestPhotoPriority).toHaveBeenCalledWith(42);
  });

  it('asks for nothing when the capture failed', () => {
    const { ctx, requestPhotoPriority } = makeCtx();
    handleStatusToken('PHOTO_FAILED', ctx);
    expect(requestPhotoPriority).not.toHaveBeenCalled();
  });

  it('does not put a failed capture in the index', () => {
    const { ctx, notePhotoCaptured } = makeCtx();
    handleStatusToken('PHOTO_FAILED', ctx);
    expect(notePhotoCaptured).not.toHaveBeenCalled();
  });

  it('does not announce a failed capture', () => {
    // Deliberate: a device failing repeatedly would bury the panel, and the
    // screen already shows the state.
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { ctx, pushNotification, setLatestPhotoId } = makeCtx();
    handleStatusToken('PHOTO_FAILED', ctx);
    expect(pushNotification).not.toHaveBeenCalled();
    expect(setLatestPhotoId).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('maps a transport change onto the device', () => {
    const { ctx, updateDevice } = makeCtx();
    handleStatusToken('TRANSPORT:wifi_sta', ctx);
    expect(updateDevice).toHaveBeenCalledWith(
      'dev-1',
      expect.objectContaining({
        currentTransport: 'wifi_sta',
      }),
    );
  });

  it('ignores a token it does not recognise', () => {
    // The rule both transports share: a firmware that adds a token must not
    // break a client that has not learned it yet.
    const { ctx, updateDevice, pushNotification } = makeCtx();
    handleStatusToken('SOMETHING_NEW:1', ctx);
    expect(updateDevice).not.toHaveBeenCalled();
    expect(pushNotification).not.toHaveBeenCalled();
  });
});

describe('handleStatusToken — CLOCK:', () => {
  // contracts/ble/gatt-profile.yaml CLOCK:<csv>; the Wi-Fi SSE stream carries
  // the same token verbatim, so this one branch serves both transports.
  afterEach(() => jest.restoreAllMocks());

  it('stores a set clock on the device', () => {
    const { ctx, updateDevice } = makeCtx();
    handleStatusToken('CLOCK:set=1,utc=1765625400,utc_offset=60', ctx);
    expect(updateDevice).toHaveBeenCalledTimes(1);
    expect(updateDevice).toHaveBeenCalledWith('dev-1', {
      clock: { set: true, utc: 1765625400, utc_offset: 60 },
    });
  });

  it('stores an unset clock on the device', () => {
    const { ctx, updateDevice } = makeCtx();
    handleStatusToken('CLOCK:set=0', ctx);
    expect(updateDevice).toHaveBeenCalledWith('dev-1', { clock: { set: false } });
  });

  it('is device state, not an event: no notification, no photo or store side effect', () => {
    const { ctx, pushNotification, setLatestPhotoId, notePhotoCaptured, requestPhotoPriority } =
      makeCtx();
    handleStatusToken('CLOCK:utc_offset=-300,set=1,utc=1765625400,future=1', ctx);
    expect(pushNotification).not.toHaveBeenCalled();
    expect(setLatestPhotoId).not.toHaveBeenCalled();
    expect(notePhotoCaptured).not.toHaveBeenCalled();
    expect(requestPhotoPriority).not.toHaveBeenCalled();
  });

  it.each([
    'CLOCK:set=1',
    'CLOCK:set=1,utc_offset=60',
    'CLOCK:set=1,utc=1704067199,utc_offset=60',
    'CLOCK:set=1,utc=1765625400,utc_offset=61',
    'CLOCK:',
    'CLOCK:garbage',
    'CLOCK:set=yes',
  ])('drops malformed %s without touching the device', (raw) => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { ctx, updateDevice, pushNotification } = makeCtx();
    handleStatusToken(raw, ctx);
    expect(updateDevice).not.toHaveBeenCalled();
    expect(pushNotification).not.toHaveBeenCalled();
  });

  it('does not mistake a longer token sharing the prefix for CLOCK:', () => {
    const { ctx, updateDevice } = makeCtx();
    handleStatusToken('CLOCKS:set=0', ctx);
    expect(updateDevice).not.toHaveBeenCalledWith(
      'dev-1',
      expect.objectContaining({ clock: expect.anything() }),
    );
  });
});

it('accepts valid battery events without link patches or notifications', () => {
  const { ctx, updateDevice, pushNotification } = makeCtx({
    acceptBatterySnapshot: useBatteryStore.getState().acceptSnapshot,
  });
  useBatteryStore.getState().beginSession('dev-1');
  handleStatusToken('BATTERY:3920,72,C', ctx);
  handleStatusToken('BATTERY:9999,72,C', ctx);
  expect(useBatteryStore.getState().byDeviceId['dev-1'].snapshot?.voltage_mv).toBe(3920);
  expect(updateDevice).not.toHaveBeenCalled();
  expect(pushNotification).not.toHaveBeenCalled();
});
