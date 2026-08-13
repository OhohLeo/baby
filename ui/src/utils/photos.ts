import { BLE_PAYLOAD_TOKENS } from '@/constants/ble';

/** OpenAPI path-parameter pattern for `GET /photos/{id}` — verbatim. */
export const PHOTO_ID_PATTERN = /^[0-9]{1,6}$/;

/**
 * Client-side ceiling on the JPEG load. RN `Image` has no timeout of its own
 * and does not go through `fetchWithTimeout` / `withHttpRetries`. 20 s matches
 * the last rung of `HTTP_TIMEOUTS_MS`.
 */
export const PHOTO_PREVIEW_TIMEOUT_MS = 20_000;

export type PhotoEvent = { kind: 'photo'; id: number } | { kind: 'failed' };

/**
 * Decode a Status payload into a photo event. Splits `PHOTO:<id>` on the
 * first `:` only; accepts a padded tail as equivalent (`000042` → 42).
 * Unrecognised / malformed tokens return `null` (ignore rule).
 */
export function parsePhotoToken(payload: string): PhotoEvent | null {
  if (payload === BLE_PAYLOAD_TOKENS.PHOTO_FAILED) {
    return { kind: 'failed' };
  }
  if (!payload.startsWith(`${BLE_PAYLOAD_TOKENS.PHOTO}:`)) {
    return null;
  }
  const i = payload.indexOf(':');
  const tail = payload.slice(i + 1);
  if (!PHOTO_ID_PATTERN.test(tail)) {
    return null;
  }
  return { kind: 'photo', id: Number.parseInt(tail, 10) };
}

/** Build `GET /photos/{id}` URL — unpadded id, no query parameters. */
export function photoUrl(baseUrl: string, id: number): string {
  return `${baseUrl}/photos/${id}`;
}
