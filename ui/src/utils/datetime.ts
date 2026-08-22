/**
 * The app's one wall-clock format: short month name, day, and `HH:mm`
 * ("14 Aug, 07:28"). Shared by the notification rows and the log page's group
 * headers so two feeds sitting one rail entry apart cannot print times in two
 * different shapes.
 *
 * `locale` is passed explicitly rather than left `undefined`: the default
 * follows the DEVICE language, so an app running in English on a French phone
 * printed "14 août" next to English copy.
 *
 * Minute precision is deliberate and load-bearing — the log page groups by the
 * STRING this returns, so every line from the same minute yields the same key.
 */
export function formatDateTime(timestamp: number, locale: string): string {
  return new Date(timestamp).toLocaleString(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
