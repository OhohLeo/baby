/** Fixed name — one export at a time, overwritten rather than accumulated. */
const EXPORT_FILENAME = 'baby-logs.ndjson';

/**
 * Hand the collected log lines to the browser (web).
 *
 * A `Blob` behind an object URL and a synthetic `<a download>` — the browser's
 * own download path, so this half needs neither `expo-file-system` nor
 * `expo-sharing`. Metro picks this file over `export-logs.tsx` on web via the
 * platform-extension convention.
 *
 * The object URL is revoked on the next tick rather than immediately: revoking
 * in the same frame as the click can cancel the download in some browsers
 * before it has read the blob.
 *
 * Throws on failure for the same reason the native half does — a button that
 * silently produces no file is worse than one that reports it could not.
 */
export async function exportLogs(ndjson: string): Promise<void> {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('downloads unavailable in this environment');
  }
  const blob = new Blob([ndjson], { type: 'application/x-ndjson' });
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = EXPORT_FILENAME;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
