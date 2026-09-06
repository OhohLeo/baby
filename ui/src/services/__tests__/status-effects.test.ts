import { handleStatusToken, type StatusEffectContext } from '@/utils/status-effects';

// One handler feeds both transports, so these assertions are what stops the
// Bluetooth session and the Wi-Fi session drifting on what an event MEANS.

function makeCtx(overrides: Partial<StatusEffectContext> = {}): {
  ctx: StatusEffectContext;
  setLatestPhotoId: jest.Mock;
  pushNotification: jest.Mock;
  updateDevice: jest.Mock;
} {
  const setLatestPhotoId = jest.fn();
  const pushNotification = jest.fn();
  const updateDevice = jest.fn();
  return {
    setLatestPhotoId,
    pushNotification,
    updateDevice,
    ctx: {
      deviceId: 'dev-1',
      deviceShort: 'Baby',
      bluetoothSwitchInFlight: false,
      setLatestPhotoId,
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
