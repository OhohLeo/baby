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

/**
 * Level of detail for `GET /photos/{id}`, as pinned in
 * `contracts/http/openapi.yaml` (`size` query parameter, `enum: [full, preview]`,
 * `default: full`).
 *
 * Internally the two display layers are named `thumb` / `full` (a "preview" in
 * this app is the whole card, a name every i18n key, Maestro string and
 * Playwright selector already uses). `thumb` is this app's word; `preview` is
 * the contract's. The mapping lives here and nowhere else — do not leak
 * `thumb` onto the wire.
 */
export type PhotoTier = 'thumb' | 'full';

/** Wire value of `X-Photo-Size` / the `size` query parameter for a tier. */
const WIRE_SIZE: Record<PhotoTier, string> = { thumb: 'preview', full: 'full' };

/**
 * Build a `GET /photos/{id}` URL — unpadded id.
 *
 * `full` emits NO query parameter at all, so the URL is byte-identical to what
 * every client produced before this feature existed. That is deliberate and
 * load-bearing: browser HTTP cache entries, Fresco's URI-keyed disk cache, the
 * Prism mock and the existing Playwright route all keep matching, and the
 * contract's "absent means full" default makes it correct.
 */
export function photoUrl(baseUrl: string, id: number, tier: PhotoTier = 'full'): string {
  const base = `${baseUrl}/photos/${id}`;
  return tier === 'full' ? base : `${base}?size=${WIRE_SIZE[tier]}`;
}
