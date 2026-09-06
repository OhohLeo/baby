/**
 * The vocabulary of the photo library.
 *
 * Split into two halves that must not be confused, because keeping them apart
 * is what makes the rest of the module simple:
 *
 *   - what the DEVICE says (`PhotoMeta`, `PhotoIndexPage`) — a pure mirror of
 *     `GET /photos`, replaceable wholesale on every refresh;
 *   - what the PHONE knows (everything in `photo-index-store` beside it) — when
 *     it first saw a photo, which bytes it holds. None of that survives a
 *     round trip to the device, so none of it may live on a record the device
 *     is allowed to overwrite.
 */

/**
 * One photo, exactly as the index describes it. Written once, never mutated.
 *
 * There is no timestamp here and there cannot be: the device has no wall clock.
 * A photo's date is a phone-side observation, recorded separately.
 */
export type PhotoMeta = {
  /** Same unpadded decimal id as the BLE `PHOTO:<id>` token and `/photos/{id}`. */
  id: number;
  /** Size of the FULL photo in bytes. The preview's size is not reported. */
  bytes: number;
};

/** One page of `GET /photos`, newest first. */
export type PhotoIndexPage = {
  /**
   * Highest id currently stored, independent of paging. A value LOWER than one
   * previously seen means the device's counter restarted and every id the phone
   * has cached for it may now denote a different picture.
   */
  latest: number;
  photos: PhotoMeta[];
};
