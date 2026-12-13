// The one normaliser for device events, shared by both transports.
//
// The BLE Status token vocabulary is the canonical form of a device event
// (contracts/ble/gatt-profile.yaml, "THIS VOCABULARY IS THE CANONICAL FORM").
// The Wi-Fi side carries that same token verbatim inside its SSE JSON envelope
// (`StatusEvent.token` in contracts/http/openapi.yaml), which is what lets this
// module be the single place either transport is decoded.
//
// Before this existed, three consumers each re-split the same raw string:
// `useDeviceSession`, `useCameraSettings` and the manual Wi-Fi form. Adding a
// second transport with its own parser would have made that four, and the two
// would have drifted the first time a token gained an argument.

/**
 * A device event, split but not interpreted.
 *
 * `arg` is everything after the FIRST `:`, verbatim — never re-split, so a
 * `NETWORKS:` CSV, a `CAM:` CSV and a Wi-Fi password containing `:` all survive
 * intact. Absent (not empty) for a bare token.
 */
export type StatusToken = {
  token: string;
  arg?: string;
};

/**
 * Split a raw BLE Status payload — or the `token` field of an SSE `status`
 * event, which is byte-identical — into its head and tail.
 *
 * Splits on the FIRST `:` only. That rule is normative on both transports and
 * is what makes the SSID/password asymmetry work: an SSID may not contain `:`
 * but a password may, so splitting on the last one would silently truncate
 * every password containing a colon.
 */
export function parseStatusToken(raw: string): StatusToken {
  const colon = raw.indexOf(':');
  if (colon < 0) {
    return { token: raw };
  }
  return { token: raw.slice(0, colon), arg: raw.slice(colon + 1) };
}

/**
 * Split the csv body of a `CAM:` / `CLOCK:` token into its `key=value` pairs.
 *
 * Splits on `,`, then each pair on its FIRST `=` only, matching the device: no
 * value in either vocabulary contains `=`, but splitting greedily would
 * silently corrupt one that ever did. A pair with no `=` or an empty key is
 * skipped; a repeated key keeps its last value. Interpreting the values (and
 * ignoring keys it does not know) is the caller's job.
 */
export function parseCsvPairs(body: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const pair of body.split(',')) {
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    fields.set(pair.slice(0, eq), pair.slice(eq + 1));
  }
  return fields;
}
