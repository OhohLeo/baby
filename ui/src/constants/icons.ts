/** Maps prototype Material Symbol names to MaterialCommunityIcons names. */
export const ICON_MAP: Record<string, string> = {
  graphic_eq: 'waveform',
  shutter_speed: 'camera-iris',
  toggle_on: 'toggle-switch',
  memory: 'memory',
  settings: 'cog',
  settings_remote: 'remote',
  unfold_more: 'unfold-more-horizontal',
  dark_mode: 'weather-night',
  light_mode: 'white-balance-sunny',
  bluetooth: 'bluetooth',
  wifi: 'wifi',
  bluetooth_searching: 'bluetooth-connect',
  check: 'check',
  check_circle: 'check-circle',
  // Connection-progress list: a step not reached yet.
  circle_outline: 'circle-outline',
  close: 'close',
  link: 'link-variant',
  edit: 'pencil',
  add: 'plus',
  refresh: 'refresh',
  link_off: 'link-off',
  power: 'power',
  info: 'information-outline',
  contrast: 'contrast-circle',
  apps: 'view-grid',
  hub: 'graph-outline',
  error: 'alert-circle',
  wifi_tethering: 'wifi-strength-4',
  translate: 'translate',
  arrow_back: 'arrow-left',
  // Direction of travel inside the composite connection-mode icons
  // (ConnectionFlowIcon): thin so it reads as a connector between the two end
  // glyphs rather than as a third symbol competing with them.
  arrow_forward: 'arrow-right-thin',
  notifications: 'bell',
  notifications_none: 'bell-outline',
  // Nav-rail log feed — filled while its panel is open, outline while closed,
  // mirroring the bell directly above it.
  logs: 'script-text',
  logs_none: 'script-text-outline',
  // feature: BLE heartbeat & deep-sleep — the "Zzz"/moon glyph (MaterialCommunityIcons
  // `sleep`) for the device-tile sleeping state. No new asset; same MaterialCommunityIcons
  // family already wired through `paperSettings.icon` in `app/_layout.tsx`.
  eye: 'eye-outline',
  eye_off: 'eye-off-outline',
  // Connection-details rows (network / address / signal).
  router: 'router-wireless',
  lan: 'ip-network-outline',
  label: 'tag-outline',
  signal: 'signal',
  sleep: 'sleep',
  photo_camera: 'camera',
  // Library rail entry, and the faint glyph inside an index-only tile — the
  // same symbol in both places, so a placeholder reads as "a photo belongs
  // here" rather than as a broken image.
  photo_library: 'image-multiple',
  image: 'image-outline',
  pause: 'pause',
  play_arrow: 'play',
  // The header's link affordance: filled while the archive can be reached,
  // struck through while it cannot.
  cloud_done: 'cloud-check-outline',
  cloud_off: 'cloud-off-outline',
  aspect_ratio: 'image-size-select-large',
  // The phone end of the hotspot connection-mode icon: the camera joins the
  // network THIS phone hosts, so the destination glyph is a handset, not a
  // Wi-Fi arc (which now belongs solely to the household-network mode).
  smartphone: 'cellphone',
};

export function mapIcon(name: string): string {
  return ICON_MAP[name] ?? name;
}
