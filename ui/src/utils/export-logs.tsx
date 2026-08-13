import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

/** Fixed name — one export at a time, overwritten rather than accumulated. */
const EXPORT_FILENAME = 'baby-logs.ndjson';

/**
 * Hand the collected log lines to the OS (native).
 *
 * Writes NDJSON to the cache directory and opens the share sheet. Cache rather
 * than documents on purpose: this is a hand-off, not storage — once the user has
 * sent the file somewhere the copy here is disposable, and the system may
 * reclaim it. See `export-logs.web.tsx` for the browser half, which needs
 * neither of these packages.
 *
 * Throws on any failure so the caller can say so rather than appear to succeed:
 * a share sheet that never opens is indistinguishable from a no-op button.
 */
export async function exportLogs(ndjson: string): Promise<void> {
  const file = new File(Paths.cache, EXPORT_FILENAME);
  if (file.exists) {
    file.delete();
  }
  file.create();
  await file.write(ndjson);

  if (!(await Sharing.isAvailableAsync())) {
    throw new Error('sharing unavailable on this device');
  }
  await Sharing.shareAsync(file.uri, {
    mimeType: 'application/x-ndjson',
    dialogTitle: EXPORT_FILENAME,
  });
}
