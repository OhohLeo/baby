/**
 * Camera settings: the shared vocabulary and the `CAM:<csv>` parser.
 *
 * The device exposes the same four settings over both transports — as JSON on
 * `GET`/`PUT /camera`, and as a csv token on `GET_CAM`/`SET_CAM:` → `CAM:<csv>`
 * — with identical spellings by contract. Keeping the vocabulary in one module
 * means the HTTP client and the BLE client cannot drift, exactly as the device
 * keeps it in one codec.
 *
 * Everything here is pure so it can be unit-tested without a device.
 */

export const LIGHT_FREQUENCIES = ['hz50', 'hz60', 'auto'] as const;
export const LOW_LIGHT_MODES = ['on', 'off', 'auto'] as const;
export const ORIENTATIONS = ['normal', 'flip', 'mirror', 'rotate180'] as const;

/** Symmetric range around a neutral 0. Five discrete steps, not a slider. */
export const EXPOSURE_BIASES = [-2, -1, 0, 1, 2] as const;

export type LightFrequency = (typeof LIGHT_FREQUENCIES)[number];
export type LowLightMode = (typeof LOW_LIGHT_MODES)[number];
export type Orientation = (typeof ORIENTATIONS)[number];
export type ExposureBias = (typeof EXPOSURE_BIASES)[number];

/** The four writable settings. */
export type CameraSettings = {
  light_frequency: LightFrequency;
  exposure_bias: ExposureBias;
  low_light: LowLightMode;
  orientation: Orientation;
};

/**
 * What the device reports back: the settings in force plus read-only facts
 * about the fitted camera. `sensor` is always present; `resolution` and
 * `jpeg_quality` are display-only and MAY be absent, so nothing renders from
 * them without a guard.
 */
export type CameraSettingsReport = CameraSettings & {
  sensor: string;
  resolution?: string;
  jpeg_quality?: number;
};

/**
 * The device's own defaults, mirrored here for first paint only.
 *
 * NOT a source of truth: the device's reply always wins, because it may clamp a
 * value whose wire range is wider than the fitted sensor supports.
 */
export const DEFAULT_CAMERA_SETTINGS: CameraSettings = {
  light_frequency: 'hz50',
  exposure_bias: 0,
  low_light: 'auto',
  orientation: 'normal',
};

function isMember<T extends readonly string[]>(allowed: T, value: unknown): value is T[number] {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function toExposureBias(value: unknown): ExposureBias | null {
  // `Number('')`, `Number(null)` and `Number('  ')` are ALL 0, so coercing
  // first would read a missing or blank value as a valid neutral bias — the
  // one wrong answer that looks completely reasonable on screen. Reject
  // anything that is not already a number or a non-blank string before
  // coercing.
  let n: number;
  if (typeof value === 'number') {
    n = value;
  } else if (typeof value === 'string' && value.trim() !== '') {
    n = Number(value);
  } else {
    return null;
  }
  if (!Number.isFinite(n) || !Number.isInteger(n)) return null;
  return (EXPOSURE_BIASES as readonly number[]).includes(n) ? (n as ExposureBias) : null;
}

/**
 * Parse a `CAM:<csv>` payload, or the csv body on its own.
 *
 * Returns `null` unless every writable field is present and valid — a partial
 * report is a malformed token, and rendering half of it would show the user
 * settings the device never claimed. Unknown keys are ignored by design, so the
 * device can add read-only facts without breaking this.
 */
export function parseCameraSettingsToken(payload: string): CameraSettingsReport | null {
  const body = payload.startsWith('CAM:') ? payload.slice('CAM:'.length) : payload;
  if (body.length === 0) return null;

  const fields = new Map<string, string>();
  for (const pair of body.split(',')) {
    // Split on the FIRST '=' only, matching the device. No value in this
    // vocabulary contains '=', but splitting greedily would silently corrupt
    // one that ever did.
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    fields.set(pair.slice(0, eq), pair.slice(eq + 1));
  }

  const lightFrequency = fields.get('light_frequency');
  const lowLight = fields.get('low_light');
  const orientation = fields.get('orientation');
  const bias = toExposureBias(fields.get('exposure_bias'));

  if (
    !isMember(LIGHT_FREQUENCIES, lightFrequency) ||
    !isMember(LOW_LIGHT_MODES, lowLight) ||
    !isMember(ORIENTATIONS, orientation) ||
    bias === null
  ) {
    return null;
  }

  const quality = Number(fields.get('jpeg_quality'));
  return {
    light_frequency: lightFrequency,
    exposure_bias: bias,
    low_light: lowLight,
    orientation,
    sensor: fields.get('sensor') ?? 'unknown',
    resolution: fields.get('resolution'),
    jpeg_quality: Number.isFinite(quality) ? quality : undefined,
  };
}

/**
 * Narrow an arbitrary object (an HTTP JSON body) to a report. Same all-or-
 * nothing rule as the token parser, for the same reason.
 */
export function parseCameraSettingsObject(value: unknown): CameraSettingsReport | null {
  if (typeof value !== 'object' || value === null) return null;
  const o = value as Record<string, unknown>;
  const bias = toExposureBias(o['exposure_bias']);
  if (
    !isMember(LIGHT_FREQUENCIES, o['light_frequency']) ||
    !isMember(LOW_LIGHT_MODES, o['low_light']) ||
    !isMember(ORIENTATIONS, o['orientation']) ||
    bias === null
  ) {
    return null;
  }
  return {
    light_frequency: o['light_frequency'],
    exposure_bias: bias,
    low_light: o['low_light'],
    orientation: o['orientation'],
    sensor: typeof o['sensor'] === 'string' ? o['sensor'] : 'unknown',
    resolution: typeof o['resolution'] === 'string' ? o['resolution'] : undefined,
    jpeg_quality: typeof o['jpeg_quality'] === 'number' ? o['jpeg_quality'] : undefined,
  };
}

/** Drop the read-only fields, leaving just what may be written back. */
export function writableSettings(report: CameraSettingsReport): CameraSettings {
  return {
    light_frequency: report.light_frequency,
    exposure_bias: report.exposure_bias,
    low_light: report.low_light,
    orientation: report.orientation,
  };
}
