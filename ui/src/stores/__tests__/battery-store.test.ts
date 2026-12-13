import { useBatteryStore, isBatteryCurrent } from '@/stores/battery-store';

const reading = { supported: true, voltage_mv: 3920, level_pct: 72, charge_state: 'charging' };
beforeEach(() => useBatteryStore.setState({ byDeviceId: {} }));

it('separates devices and rejects malformed replacements', () => {
  const store = useBatteryStore.getState();
  store.beginSession('a');
  store.acceptSnapshot('a', reading, 1000);
  expect(store.acceptSnapshot('a', { ...reading, level_pct: 200 }, 2000)).toBe(false);
  expect(useBatteryStore.getState().byDeviceId.a.snapshot).toEqual(reading);
  expect(useBatteryStore.getState().byDeviceId.b).toBeUndefined();
});

it('keeps old readings after disconnect and rejects departed-session completion', () => {
  const store = useBatteryStore.getState();
  const first = store.beginSession('a');
  store.acceptSnapshot('a', reading, 1000);
  store.endSession('a', first);
  expect(isBatteryCurrent(useBatteryStore.getState().byDeviceId.a, 1001)).toBe(false);
  expect(store.acceptSnapshot('a', reading, 1100)).toBe(false);
  const second = store.beginSession('a');
  store.endSession('a', first);
  expect(useBatteryStore.getState().byDeviceId.a.session).toBe(second);
  expect(useBatteryStore.getState().byDeviceId.a.active).toBe(true);
  expect(isBatteryCurrent(useBatteryStore.getState().byDeviceId.a, 1100)).toBe(false);
  store.acceptSnapshot('a', reading, 1200);
  expect(isBatteryCurrent(useBatteryStore.getState().byDeviceId.a, 1200)).toBe(true);
  expect(isBatteryCurrent(useBatteryStore.getState().byDeviceId.a, 21201)).toBe(false);
});

it('does not make a newer event stale when an older refresh fails', () => {
  const store = useBatteryStore.getState();
  const session = store.beginSession('a');
  const revision = useBatteryStore.getState().byDeviceId.a.revision;
  store.acceptSnapshot('a', reading, 1000);
  store.finishRefresh('a', session, revision, false);
  expect(isBatteryCurrent(useBatteryStore.getState().byDeviceId.a, 1000)).toBe(true);
});

it('replaces probable charging with a current numeric unknown reading', () => {
  const store = useBatteryStore.getState();
  store.beginSession('a');
  store.acceptSnapshot('a', reading, 1000);
  expect(store.acceptSnapshot('a', { ...reading, charge_state: 'unknown' }, 2000)).toBe(true);
  const current = useBatteryStore.getState().byDeviceId.a;
  expect(current.snapshot).toEqual({
    supported: true,
    voltage_mv: 3920,
    level_pct: 72,
    charge_state: 'unknown',
  });
  expect(isBatteryCurrent(current, 2001)).toBe(true);
  expect(
    store.acceptSnapshot('a', { ...reading, charge_state: 'unknown', level_pct: null }, 3000),
  ).toBe(false);
  expect(useBatteryStore.getState().byDeviceId.a).toBe(current);
});
