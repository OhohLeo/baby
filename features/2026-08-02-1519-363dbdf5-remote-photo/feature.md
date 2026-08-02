---
id: 2026-08-02-1519-363dbdf5-remote-photo
title: Remote photo capture over BLE with HTTP preview
status: validated
created: 2026-08-02
---

# Feature: Remote photo capture over BLE with HTTP preview

## 1. Summary

The device already captures JPEG photos to local storage on a short button press,
but the app has no way to request a capture, learn that a photo was taken, or
display it. This feature closes that gap end-to-end with a minimal Photos surface:

- From a new **Photos** menu (above Settings), the user taps a capture button.
  The app sends a BLE capture command; the device takes a photo and notifies
  the connected central with a photo identifier.
- When Wi-Fi / HTTP reachability to the device is available, the app fetches
  that JPEG by identifier and shows it above the capture button (latest photo
  only — no gallery).
- A short button press on the device still captures as today; if a BLE central
  is connected, the device also emits the same photo-taken notification so the
  app can update the Notification Center and, when the user is already on the
  Photos screen with Wi-Fi available, refresh the preview automatically.

Style stays deliberately sparse: one screen, one button, one preview, existing
design-system components — no creative extras beyond the contract.

## 2. Shared Contract (firmware ↔ app)

Two independent transports carry this feature: BLE triggers the capture and
announces the resulting identifier; HTTP delivers the JPEG bytes. **BLE never
carries image bytes.** The app may hold either transport alone: BLE-only means
"capture works, no preview"; HTTP-only means "preview of a known identifier
works, no capture".

### Hardware
- Camera module capable of producing JPEG stills (already used by the button-press capture path).
- Local device storage holding the photo files (already used by the button-press capture path).
- Shutter button, short press — the existing local capture trigger, unchanged.

No new hardware is introduced. Pin assignments, buffer sizing, and camera
configuration belong in `esp32_spec.md`.

### Transport

**BLE GATT** — existing *Baby Control* service, `/contracts/ble/gatt-profile.yaml`:

| Role | Characteristic | UUID | Properties | Format |
| --- | --- | --- | --- | --- |
| Service | Baby Control | `a1b2c3d4-1234-5678-9abc-def012345678` | — | — |
| app→device capture request | Command | `a1b2c3d4-1234-5678-9abc-def012345679` | `write` | UTF-8 string |
| device→app capture result | Status | `a1b2c3d4-1234-5678-9abc-def01234567a` | `notify` | UTF-8 string |

- Direction: bidirectional (one new opcode app→device, two new tokens device→app).
- Cadence / trigger: on-demand (app writes `CAPTURE`) and on-change (device-side
  short button press). No periodic traffic is added.
- No new characteristic, service, or descriptor is introduced.
- Security is unchanged: the Baby Control service still requires no bonding,
  encryption, or authentication (see the SECURITY note in
  `/contracts/ble/gatt-profile.yaml`). Consequently any central in radio range
  can trigger a capture and learn photo identifiers — see §5.

**HTTP** — device web server, `/contracts/http/openapi.yaml`:

- Direction: app→device request, device→app response.
- Cadence / trigger: on-demand, only when the app has HTTP reachability to the
  device (same reachability model as the existing `/health` check).
- One new path is added: `GET /photos/{id}`.

### Data Schema

#### Photo identifier (NORMATIVE)

A photo is identified by a **non-negative decimal integer** `<id>` in the range
`0`–`999999`. It maps 1:1 to an on-device file name:

```
id 42  ⇄  /photos/photo_000042.jpg
id 0   ⇄  /photos/photo_000000.jpg
```

- The stored file name keeps a **zero-padded 6-digit** stem (`photo_%06d.jpg`)
  under the existing photos directory.
- The identifier **as exchanged over BLE and HTTP is plain decimal without
  padding** (`42`, not `000042`). This is the canonical wire form.
- Both sides parse an identifier as a decimal integer, so a padded value
  (`000042`) MUST be accepted as equivalent on the HTTP path; it MUST NOT be
  produced.
- Neither the storage path nor the file name is exchanged on the wire. The app
  never constructs a device file path — it only ever holds an identifier.
- **Uniqueness (NORMATIVE):** the identifier is a **per-photo** counter. The
  device assigns a **new** identifier to every durably stored photo. An
  identifier is **never reused** and a stored photo file for a given identifier
  is **never overwritten** by a later capture.
- **Durability (NORMATIVE):** the counter survives power loss, brown-out, and
  hard reset (not only deep sleep). How it is persisted is owned by
  `esp32_spec.md`.
- **Ceiling (NORMATIVE):** when the next identifier would exceed `999999`, the
  counter **saturates** and does **not** wrap. Further capture attempts are
  refused and reported as `PHOTO_FAILED` (with a distinct device log line).

#### BLE Command opcode (app→device)

| Opcode | Argument | Meaning |
| --- | --- | --- |
| `CAPTURE` | none | Capture one photo now and report the result on Status. |

- Written to the Command characteristic as the bare UTF-8 string `CAPTURE` — no
  separator, no argument. A `CAPTURE` carrying a trailing argument is malformed
  and MUST be ignored (logged, no notify), consistent with the existing
  argument-less opcodes (`PING`, `SLEEP`, `STATUS`, `SCAN_WIFI`, …).
- `CAPTURE` is a valid command and therefore resets the device inactivity timer,
  exactly like every other opcode.

#### BLE Status tokens (device→app)

| Token | Argument | Meaning |
| --- | --- | --- |
| `PHOTO:<id>` | decimal photo identifier | A photo was captured and durably stored; it is fetchable at `GET /photos/<id>`. |
| `PHOTO_FAILED` | none | The capture attempt failed; **no** photo was stored and no identifier exists. |

- `PHOTO:<id>` is parsed by splitting on the **first** `:` only; the tail is the
  identifier.
- `PHOTO_FAILED` carries no argument and no reason code in this feature.
- Both tokens are free-form UTF-8 tokens on the existing Status characteristic
  and follow its existing rules, including "the app MUST ignore tokens it does
  not recognise".
- These tokens are **new**; no existing token is renamed or repurposed.

#### HTTP endpoint

`GET /photos/{id}` — fetch one stored photo by identifier.

- `{id}` is the decimal identifier defined above, constrained to `^[0-9]{1,6}$`.
- The request has no body and no query parameters.

| Status | Content type | Body |
| --- | --- | --- |
| `200` | `image/jpeg` | The JPEG bytes of `photo_<id>.jpg`. |
| `400` | `application/json` (`Error`) | `{id}` is not a well-formed identifier (non-numeric, empty, or more than 6 digits). |
| `404` | `application/json` (`Error`) | `{id}` is well-formed but no such photo exists (never captured, or removed). |
| `503` | `application/json` (`Error`) | The storage subsystem is unavailable, so existence cannot be determined. |

- Error bodies reuse the existing `Error` schema in
  `/contracts/http/openapi.yaml` (`{ "error": "<message>" }`).
- `200` responses MUST advertise the payload length so the app can show
  determinate progress and reject truncated bodies.
- `507 Insufficient Storage` is deliberately **not** used here: this endpoint
  only reads. A storage-full condition happens during capture and surfaces as
  `PHOTO_FAILED` on BLE, not as an HTTP status.
- No capture-over-HTTP endpoint is added: capture is BLE-only in this feature.

### Behavior

#### Capture (both triggers)
- One capture attempt produces **exactly one** Status notification — either
  `PHOTO:<id>` or `PHOTO_FAILED`, never both and never more than one.
- `PHOTO:<id>` is emitted **only after** the photo is durably stored, so the
  identifier is immediately fetchable over HTTP by any client that has
  reachability. An identifier is never announced for a photo that failed to
  store.
- Capture attempts are serialised. A `CAPTURE` arriving while a capture is
  already in flight is ignored (logged); the in-flight attempt's single
  notification is the reply for the whole burst.
- Every failure mode of a capture attempt (camera unavailable or capture error,
  storage unavailable, storage full, write error) collapses to the same
  `PHOTO_FAILED` token. Distinguishing the cause is out of scope — see §5.
- A failed capture MUST NOT crash, reboot, or wedge the device: it logs, emits
  `PHOTO_FAILED` when a subscribed central is present, and returns the device to
  its normal idle behavior.

#### Short button press (existing local trigger)
- The short-press capture behavior is unchanged: it captures and stores a photo
  as it does today, regardless of BLE state.
- **Additionally**, when a BLE central is connected *and* subscribed to the
  Status characteristic at the moment the attempt completes, the device emits the
  same `PHOTO:<id>` / `PHOTO_FAILED` token as for a `CAPTURE` request. The app
  cannot distinguish an app-triggered from a button-triggered capture, and does
  not need to.
- When no central is subscribed, no notification is emitted and none is queued,
  buffered, or replayed on the next connection. Notifications are fire-and-forget.

#### App: fetching and preview
- Fetching a photo does **not** require an *active* BLE Command/Status exchange
  at fetch time — the JPEG travels only over HTTP. It **does** require the
  device to be awake with its Wi-Fi/HTTP stack up (i.e. within the current
  awake session). Today's firmware tears the LAN stack down when the BLE
  central disconnects and deep-sleeps on BLE inactivity; this feature does
  **not** change that power policy. The app treats an unreachable device the
  same as the existing no-Wi-Fi degraded preview state.
- The app remembers the most recently announced identifier across app restarts,
  so re-opening the Photos screen with HTTP reachability shows the last known
  photo without needing a fresh notification.
- With no identifier known yet, the Photos screen shows the capture control and
  an empty-state message instead of a preview — it does not guess an identifier
  and does not enumerate the device's storage.
- Without HTTP reachability the capture control stays usable and the preview area
  explains that a preview needs Wi-Fi. Capture and preview degrade independently.

#### App: reacting to Status tokens
- On `PHOTO:<id>`: record the identifier as the latest known photo, and add a
  "new photo" entry to the in-app Notification Center — for both app-triggered
  and button-triggered captures.
- On `PHOTO:<id>` while the user is already on the Photos screen with HTTP
  reachability: refresh the preview to that identifier automatically, without
  user action.
- On `PHOTO_FAILED`: surface a capture-failure message on the Photos screen when
  the app initiated the capture. No Notification Center entry and no change to
  the latest-known identifier.
- The app MUST NOT wait indefinitely for a reply: if neither token arrives within
  a client-side timeout after writing `CAPTURE`, the attempt is treated as failed
  and the control becomes usable again. The timeout value belongs in `ui_spec.md`.
- Unrecognised Status tokens continue to be ignored, so older app builds are
  unaffected by the two new tokens and older firmware (which never emits them)
  keeps working with a new app build — the app simply times out on `CAPTURE`.

#### Navigation & UX shape
- A **Photos** entry is added to the app navigation, positioned **directly above
  Settings**.
- The Photos screen contains, top to bottom: the latest-photo preview (or its
  empty / unavailable state) and a single capture control. Nothing else.
- Existing design-system components only; no gallery, no thumbnails strip, no
  per-photo actions.

#### Out of scope
- Multi-photo gallery, listing, or browsing device storage.
- Transferring image bytes over BLE.
- OS-level / push notifications (the in-app Notification Center only).
- Deleting photos from the app.

## 3. Verdict
- **ESP32**: Feasible — see `esp32_spec.md` (`status: agreed`, `objection_count: 0`).
- **UI**: Feasible — see `ui_spec.md` (`status: agreed`, `objection_count: 0`).
- **Shared contract**: Validated by `@main` after negotiation round 1 (identifier durability + softened HTTP reachability).

## 4. Acceptance Criteria
- [ ] Writing `CAPTURE` to the Command characteristic triggers a device photo capture.
- [ ] A successful capture yields exactly one `PHOTO:<id>` Status notification, emitted only after the photo is durably stored.
- [ ] A failed capture yields exactly one `PHOTO_FAILED` Status notification, and the device stays responsive.
- [ ] `GET /photos/<id>` returns the JPEG for that identifier as `image/jpeg`, `404` when it does not exist, `400` for a malformed identifier, and `503` when storage is unavailable.
- [ ] The identifier announced over BLE resolves to the same photo over HTTP (`PHOTO:42` ⇄ `GET /photos/42` ⇄ stored `photo_000042.jpg`).
- [ ] A short button press still captures a photo, and a connected, subscribed BLE client receives the same `PHOTO:<id>` / `PHOTO_FAILED` token.
- [ ] With no subscribed central, a button-press capture still stores the photo and emits nothing.
- [ ] From the Photos menu, tapping capture and receiving `PHOTO:<id>` displays that JPEG above the capture control when HTTP is reachable.
- [ ] The Notification Center records a "new photo" entry on every `PHOTO:<id>`, whichever trigger caused it.
- [ ] Being on the Photos screen with HTTP reachability when `PHOTO:<id>` arrives refreshes the preview automatically.
- [ ] Without HTTP reachability the capture control still works and the preview area explains that Wi-Fi is required.
- [ ] `CAPTURE` with no reply within the client-side timeout leaves the app usable and reports failure.
- [ ] Navigation shows Photos directly above Settings.
- [ ] UX stays minimal: one preview, one capture control, no gallery.

## 5. Open Questions
- *(none blocking)* Domain agents accepted: empty state over `GET /photos/latest`;
  opaque `PHOTO_FAILED`; no Notification Center entry on `PHOTO_FAILED`;
  large JPEG serve/preview feasible within existing budgets.

## 6. Negotiation resolutions (round 1)

Resolved against `esp32_spec.md` objections (O-1…O-3):

1. **Per-photo identifier** — identifiers are unique per stored photo, never
   reused, never overwrite an existing file (replaces any boot-count coupling).
2. **Durable counter + ceiling** — counter survives power loss; saturates at
   `999999` with `PHOTO_FAILED` (no wrap).
3. **HTTP without active BLE** — fetch needs awake + Wi-Fi/HTTP up; does not
   require a live BLE exchange; does **not** keep the LAN stack up after BLE
   disconnect or change the inactivity deep-sleep policy.

## 7. Notes / Follow-up
- Unauthenticated `CAPTURE` on the open Baby Control service is **accepted for
  this feature** and tracked as follow-up alongside the existing "BLE
  encryption / bonding" item in prior features. Mitigations already in place:
  the device is only connectable while awake; JPEG bytes still require LAN
  reachability to `GET /photos/{id}`.
