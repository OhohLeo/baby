import type { ArchivedPhoto } from '@/utils/photo-archive';

/**
 * Web half of the full-photo archive: there isn't one, and there cannot be.
 *
 * `expo-file-system` on web is a warn-only stub — `new File(...)` and
 * `new Directory(...)` `console.warn` from their constructors, `Paths.document`
 * warns from its getter — so importing the native half here would produce
 * warnings on every page load and buy nothing. Metro's suffix resolution keeps
 * those imports out of the web bundle entirely, the way `photo-cache.web.ts`
 * and `export-logs.web.tsx` already do.
 *
 * Returning `null` from every read puts the caller on its network-render path,
 * which is a first-class, fully tested route rather than a fallback: on web the
 * browser's own HTTP cache does this job, fed by the `Cache-Control` the
 * contract puts on the photo endpoints.
 */

export type { ArchivedPhoto };

/** No filesystem, so no archive. The sync engine skips its full-photo phase. */
export function canArchive(): boolean {
  return false;
}

export function getArchivedPhoto(): ArchivedPhoto {
  return null;
}

export function listArchivedPhotos(): { id: number; bytes: number; uri: string }[] {
  return [];
}

export async function archivePhoto(): Promise<ArchivedPhoto> {
  return null;
}

export function purgeDeviceArchive(): void {
  // No app-managed archive on web, so nothing to purge.
}
