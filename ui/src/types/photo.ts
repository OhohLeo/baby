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
 */
export type PhotoMeta = {
  /** Same unpadded decimal id as the BLE `PHOTO:<id>` token and `/photos/{id}`. */
  id: number;
  /** Size of the FULL photo in bytes. The preview's size is not reported. */
  bytes: number;
  /**
   * Capture instant, UTC, in whole SECONDS since the epoch (the wire name and
   * unit kept), read from the device clock at capture. ABSENT when the device
   * did not know the time, or the photo predates the field: the photo is then
   * dated by `firstSeenTs`, the phone-side fallback. Entries persisted before
   * this field existed simply lack it.
   */
  taken_at?: number;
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

/**
 * Everything the phone holds about one device's archive.
 *
 * `photos` is a pure mirror of the device and may be replaced wholesale on any
 * refresh. The three fields beside it are the phone's own and must survive that
 * replacement — which is exactly why they are not fields on `PhotoMeta`.
 */
export type DeviceIndex = {
  /** Id-descending. What the device says it holds. */
  photos: PhotoMeta[];
  /** Highest id the device reported, used to detect a counter restart. */
  latest: number;
  /** When the index was last refreshed, for the Bluetooth "last updated" line. */
  fetchedAt: number;
  /**
   * id → epoch ms, written the moment the phone first learns a photo exists and
   * NEVER rewritten.
   *
   * This is the FALLBACK date, used only for a photo without `taken_at`: one
   * taken while the device clock was unset, or before the device could date
   * photos at all. It is the closest thing the phone can know. A photo the app
   * witnessed being captured carries its real instant; one discovered by a
   * refresh carries the refresh.
   * Never rewriting is what keeps the timeline stratifying instead of collapsing
   * onto the day of the most recent sync.
   *
   * JSON turns these keys into strings on the way through MMKV. Property access
   * coerces back, so lookups keep working — but never iterate this expecting
   * numeric keys.
   */
  firstSeenTs: Record<number, number>;
  /**
   * Hidden on this phone. A SET rather than a flag on the record, because the
   * device offers no way to delete and will therefore relist every one of these
   * on the next refresh — a flag would be wiped by the mirror replacement, an
   * id set survives it by construction.
   */
  hiddenIds: number[];
};
