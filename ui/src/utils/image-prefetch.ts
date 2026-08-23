import { Image } from 'react-native';

/**
 * Seed the platform image cache for a URI that is already on screen.
 *
 * On web this is the ONLY way to get a first-frame paint on a later re-mount.
 * react-native-web's `Image` initialises its state to `IDLE` unless
 * `ImageLoader.has(uri)` is true, and with `IDLE` it renders no
 * `background-image` at all on the first render — the URL only lands on the
 * second, after a post-paint `useEffect`. `ImageUriCache` is populated by
 * `ImageLoader.prefetch` and by nothing else (the component never adds to it),
 * and `prefetch`'s add-then-remove leaves the entry present at `refCount: 0`
 * until the 256-entry ceiling evicts it. One call after the first successful
 * load therefore makes every later mount of that photo paint immediately.
 *
 * On native it warms Fresco, which is worth having but does not make decoding
 * synchronous.
 *
 * Extracted into its own module so tests can mock it: the jest `react-native`
 * mock renders `Image` as a host string, which has no `prefetch`.
 *
 * Never rejects — a failed prefetch is a missed optimisation, not an error.
 */
export function seedImageCache(uri: string): void {
  void Image.prefetch(uri).catch(() => undefined);
}
