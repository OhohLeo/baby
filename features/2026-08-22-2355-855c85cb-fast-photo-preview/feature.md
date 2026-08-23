---
id: 2026-08-22-2355-855c85cb-fast-photo-preview
title: Fast photo preview — show a picture in under a second
status: validated
created: 2026-08-22
---

# Feature: Fast photo preview — show a picture in under a second

## 1. Summary

Taking a photo from the app is quick, but *seeing* it is not. On the bench the device
commits a capture to storage in a fraction of a second, yet the user waits several
seconds staring at a spinner before anything appears. The whole of that wait is the
image travelling over the wireless link: the device sends a full-detail photo of several
megapixels to a preview card a couple of hundred pixels tall.

This feature makes the photo appear in **under a second**, without giving up the
full-detail archive.

The device offers each stored photo in **two levels of detail**:

- a **preview** — the same picture at a fraction of the detail, small enough to arrive
  almost immediately, meant for looking at on screen;
- the **full** photo — exactly what is archived today, unchanged.

The app shows the preview as soon as it lands, then quietly replaces it with the full
photo once that has arrived. The user sees a recognisable picture right away instead of
a spinner, and never sees a photo disappear again once shown.

Two related annoyances are fixed at the same time:

- **Re-opening a photo the user has already seen** currently downloads it all over
  again. It should not; a picture already received should reappear immediately.
- **Where the platform can paint a picture as it arrives**, the app currently hides it
  until the very last byte has landed. It should let the picture fill in.

No change to how a capture is triggered, and no change to what is archived.

## 2. Shared Contract (firmware ↔ app)

### Hardware

- The existing camera module and local storage. No new hardware, no new wiring.

### Transport

- Protocol: HTTP (image retrieval only). BLE is unchanged and still carries no image
  bytes.
- Direction: device→app
- Cadence / trigger: on-demand, when the app wants to display a photo

Triggering a capture is untouched, over either transport. The identifier announced after
a capture continues to mean the same thing, and both levels of detail are addressed by
that same identifier — a photo has one identity and two representations.

### Data Schema

- Retrieval of a stored photo gains an optional **level of detail**: `full` (the
  default, and what every existing client keeps getting) or `preview`.
- Both levels are ordinary JPEG images **derived from the same captured frame**. Only
  the amount of detail and the resulting size differ. The preview is not a second
  photograph: it must show the same instant, at the same exposure and colour balance, as
  the full photo it previews.
- The two levels must share the same aspect ratio, so replacing one with the other on
  screen cannot change the shape of the picture.
- The archived full photo, its naming, and the photo identifier are unchanged.
- The device may store additional derived files of its own alongside the archive to serve
  previews efficiently. These are an implementation detail of the device, must not be
  mistaken for archived photos, and must never outlive the photo they were derived from.
- The cache validator the device already returns must distinguish the two levels, so a
  cached preview is never mistaken for the full photo.

### Behavior

- Requesting a photo without asking for a level of detail returns the full photo exactly
  as today. Existing clients are unaffected.
- A preview is available for any stored photo. If one cannot be produced for a
  particular photo, the device serves the full photo instead — the user must never meet
  an error that only exists because of this feature. **That substitution must be
  detectable by the client**, so an app that asked for a preview and received the full
  photo can recognise it and skip the redundant second request. A device that predates
  this feature ignores the request for a level of detail entirely, which counts as the
  same substitution and must be equally detectable.
- Asking for either level of a photo that does not exist fails the same way it does
  today.
- The app shows the preview first and the full photo when it arrives. If the full photo
  fails to load, the preview stays on screen: a visible picture is never replaced by an
  error message.
- A photo the app has already received is shown again without going back to the device.
- Producing a preview must not delay or interfere with a capture already in flight, nor
  block other requests to the device.

## 3. Verdict

- **ESP32**: Feasible — see `esp32_spec.md`. The reduced-detail image is derived from the
  captured frame the device already holds. Deriving it from a *second* camera exposure was
  assessed and rejected: it is slower overall, and it would make the two levels differ in
  moment, brightness and colour, which the app cannot hide.
- **UI**: Feasible with no new libraries — see `ui_spec.md`. Image data is written
  straight to local storage by the platform without passing through the app, so the
  earlier decision not to hold photo bytes in the app is preserved rather than reopened.

## 4. Acceptance Criteria

- [ ] After triggering a capture on the reference camera module, a recognisable picture
      is on screen in **under a second** on the bench, where today it takes several
      seconds. On the higher-resolution sensor variant this is best-effort: the same
      journey must be materially faster than today, but the one-second promise is not
      asserted there.
- [ ] The full-detail photo still reaches the screen, replacing the preview without a
      visible flash, blank frame or layout jump.
- [ ] What is archived on the device is unchanged in detail and in file naming.
- [ ] A client that does not ask for a level of detail receives exactly what it receives
      today.
- [ ] Re-opening a photo already seen in this session displays it without fetching it
      from the device again.
- [ ] If the full-detail photo fails to load, the preview remains visible and no error
      replaces it.
- [ ] The app never hides a picture it already holds. If a photo is already available
      locally, it is shown as soon as the platform can decode it, and no loading
      indicator is ever displayed in front of it.
- [ ] Capture over either transport behaves exactly as before.

## 5. Open Questions

- How much detail should a preview keep? Enough to recognise the scene at the size the
  app actually displays it; the precise figure is a technical decision for
  `esp32_spec.md`.
- How many recently viewed photos are worth keeping ready on the device for instant
  re-display, and how many in the app? Both are technical decisions for the respective
  specs; both should be adjustable without a code change.
- Should the time-to-first-picture be asserted by an automated test, and at which level?
  No existing test asserts any latency ceiling on photo transfer. See §5 of the specs.

## 6. Resolutions

Amendments made to this contract after the domain reviews. Each records what changed and
which objection it answers; the technical reasoning lives in the specs.

1. **Two levels, one exposure** (§2 Data Schema). Both reviews independently objected that
   the preview must not be a second photograph. A separate exposure would land a moment
   later with independently re-converged brightness and colour — and that gap is precisely
   the interval over which the subject moves. The contract now affirms the guarantee
   rather than relaxing it, so the shortcut cannot be taken silently. Deriving both levels
   from one frame was also measured as the faster option, so nothing is traded away.

2. **Same aspect ratio** (§2 Data Schema). The preview and the full photo are displayed in
   the same frame; a ratio mismatch would letterbox differently and shift the layout at
   the moment of the swap, which §4 forbids.

3. **Derived files are permitted** (§2 Data Schema). §2 previously said only that archived
   files were unchanged and was silent on whether the device could write anything else.
   The device may now keep its own derived copies, bounded by the rule that they never
   outlive the photo they came from — without which a deleted photo's leftover could be
   served as the preview of a later photo reusing its identifier.

4. **Substitution must be visible to the client** (§2 Behavior). Falling back to the full
   photo silently would cost two full transfers on a device that serves one request at a
   time. This is not an edge case: every device running older firmware ignores the request
   for a level of detail, so it is the normal path throughout a rollout.

5. **The one-second promise is scoped** (§4). Measurement showed the reference camera
   module can meet it but the higher-resolution variant cannot, because it has more pixels
   to read out and reduce. Rather than weaken the target everywhere, it is asserted on the
   reference module and stated as best-effort on the other.

6. **The progressive-display criterion was replaced** (§4). As originally written it
   described something neither platform actually does, and it could never fail. Its first
   replacement over-corrected — it promised display in the very first rendered frame,
   which neither platform can honour, and which an automated test would have asserted
   literally and flaked on. The criterion now states what is both true and observable: a
   picture already held locally is shown as soon as it can be decoded, and never sits
   behind a spinner.

## 7. Notes / Follow-up

- **Implementation is gated on a transport measurement.** The contract is validated, but
  the first commit is deliberately held until the link's actual throughput is known — see
  the item below. If the transport turns out to be the binding constraint, the scope of
  this feature should be reconsidered before any code is written, not after.

- **The transport itself is under investigation.** Present transfers run far below what
  this hardware should sustain, and the round-trip latency recorded on an idle link is
  orders of magnitude higher than a local network warrants. If that is the real
  constraint, it caps every transfer including the full photo, and fixing it would help
  more than this feature does. Being measured before implementation starts; tracked
  separately because it is not specific to photos.
