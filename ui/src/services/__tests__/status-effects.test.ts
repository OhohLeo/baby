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
