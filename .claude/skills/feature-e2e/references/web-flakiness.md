# Web E2E flakiness — react-native-web traps

Hard-won debugging knowledge for Playwright specs driving the Expo web app. Each of these
cost a real investigation; the fix is always to address the cause, never to add a wait.

## 1. Selectors — `getByLabel` only
This Expo/react-native-web setup does **not** emit `data-testid`, so `getByTestId(...)` silently
matches nothing. `getByText(...)` is fragile — it matches labels on screens *behind* modals
(e.g. "Wi-Fi" on the Settings screen matches behind the Devices sheet). Every selector **must**
use `page.getByLabel(...)`, backed by an `accessibilityLabel` on the component. If a component
lacks one, that is a production gap — report it, do not work around it with `getByText` or
`getByRole`.

## 2. Platform-conditional animations
`react-native-web` has no native animation driver; `useNativeDriver` falls back to JS, which
non-deterministically leaves Modal content hidden even when `visible={true}`. A Modal using
`animationType="slide"` must use `animationType="none"` on web
(`Platform.OS === 'web' ? 'none' : 'slide'`). When a test sees a sheet that mounts then vanishes,
this is the root cause — report it, do not paper over it with waits.

## 3. Strong test gates
Never assert on text that also exists on the screen behind a modal. Assert on **sheet-only**
content — `getByLabel('Close devices')`, not `getByText('Devices')`, which also matches the
always-present "Open Devices from the sidebar…" sentence.

## 4. Pre-hydration retry
Under parallel workers the Expo dev bundle can paint a button before `onPress` is wired, dropping
the first click. Wrap open-interactions in a `toPass` retry until the sheet actually appears.
Never use a fixed `waitForTimeout` for hydration.

```typescript
async function openDevicesSheet(page: Page) {
  await expect(async () => {
    await page.getByLabel('Open devices').click();
    await expect(page.getByLabel('Close devices')).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15000 });
}
```
This retries the open until the sheet-only "Close devices" label appears, defeating both the
pre-hydration lost click and the weak-gate false positive.

## Symptom → cause → fix
| Symptom | Root cause | Fix |
|---|---|---|
| Selector matches nothing | `getByTestId` / `data-testid` not emitted by RN-web | `getByLabel` + add `accessibilityLabel` |
| Selector matches the wrong element | `getByText` matched a label behind the modal | Assert on sheet-only content |
| Sheet mounts then vanishes | `animationType="slide"` JS fallback on web | Platform-conditional `none` on web |
| First click dropped | Pre-hydration tap — painted, `onPress` not wired | Wrap in a `toPass` retry |
| Assertion passes on a closed sheet | Weak gate — matched always-present text | Sheet-only label assertion |
