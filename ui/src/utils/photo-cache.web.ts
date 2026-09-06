import type { CachedThumb, PhotoSizeLevel } from '@/utils/photo-cache';

/**
 * Web half of the thumb cache: there isn't one, and there cannot be.
 *
 * `expo-file-system` on web is a warn-only stub — `new File(...)` and
 * `new Directory(...)` `console.warn` from their constructors, `Paths.cache`
 * warns from its getter, and `downloadFileAsync` resolves to `undefined`
 * without touching the network. Importing it here would produce a warning on
 * every page load and buy nothing, which is exactly why this is a platform
 * variant: Metro's suffix resolution keeps those imports out of the web bundle
 * entirely, the way `export-logs.web.tsx` does.
 *
 * What web relies on instead:
 *   - the browser HTTP cache, which the contract feeds with
 *     `Cache-Control: private, max-age=300` on the preview level, so a re-open
 *     inside five minutes costs no round trip;
 *   - `Image.prefetch` seeding react-native-web's `ImageUriCache`, which makes
 *     a re-mounted photo paint on the FIRST render instead of the second.
 *
 * Returning `null` from both functions puts the screen on its network-render
 * path, which is a first-class, fully tested route rather than a fallback.
 */

export type { CachedThumb, PhotoSizeLevel };

export function getCachedThumb(): CachedThumb {
  return null;
}

export async function cacheThumb(): Promise<CachedThumb> {
  return null;
}

export function listCachedThumbs(): { id: number; bytes: number; uri: string }[] {
  return [];
}

export function purgeDeviceThumbs(): void {
  // No app-managed cache on web, so nothing to purge. Staleness after a device
  // identifier reset is bounded by the preview level's five-minute `max-age`.
}
