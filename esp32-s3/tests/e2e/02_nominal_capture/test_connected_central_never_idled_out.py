"""
E2E witness — a connected central is NEVER idled out; only the app ends it.

User story (feature.md §2 / esp32_spec A6): once the app is connected, going
to sleep is the app's decision. A phone that is connected but quiet — screen
off, user watching rather than tapping, heartbeat stopped by the OS — must not
be disconnected by a timer. The device stays up past the full inactivity
window with zero traffic, and then sleeps PROMPTLY when the app finally asks
with `SLEEP` — proving the app is still the way out, not that sleep broke.

This file replaces `test_idle_timeout_emits_going_to_sleep.py`, which pinned
the pre-A6 contract (a silent-but-connected central slept at 120 s). The idle
timeout still exists — it now governs only the NO-central case, which
`test_cold_boot_sleeps.py` and the advertising-window witnesses cover.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`.

Note: ~150 s wall-clock per run (the whole point is outlasting the 120 s
window); acceptable for a real-hardware-only witness.
"""

import asyncio

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import (
    CHAR_COMMAND,
    CHAR_STATUS,
    PAYLOAD_GOING_TO_SLEEP,
    PAYLOAD_LINK_READY,
    PAYLOAD_PING,
    PAYLOAD_PONG,
    PAYLOAD_SLEEP,
    _bleak_available,
)

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]

# Strictly past the 120 s inactivity window (feature.md §2) with margin — if
# the device still idled a connected central out, GOING_TO_SLEEP would land
# inside this silence.
_SILENCE_PAST_IDLE_WINDOW_S = 150.0
_SLEEP_NOTICE_WAIT_S = 10.0
_DISCONNECT_AFTER_NOTICE_WAIT_S = 5.0
_CRASH_MARKERS = ("Guru Meditation Error", "panic", "abort", "Backtrace:")


@pytest.mark.asyncio
async def test_connected_central_never_idled_out(real_ble_device, status_collector):
    """Subscribe → PING once → 150 s of silence stays up → SLEEP sleeps it."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    async with BleakClient(real_ble_device) as client:
        assert client.is_connected

        await client.start_notify(CHAR_STATUS, status_collector)
        try:
            first = await status_collector.wait_for_next(timeout=10.0)
            assert first == PAYLOAD_LINK_READY, (
                f"Expected '{PAYLOAD_LINK_READY}', got '{first}'"
            )

            # One PING anchors the inactivity timer at a known point (and, per
            # the promotion contract, graduates a long-press window session to
            # the full connectivity mode).
            await client.write_gatt_char(CHAR_COMMAND, PAYLOAD_PING)
            pong = await status_collector.wait_for_token((PAYLOAD_PONG,))
            assert pong == PAYLOAD_PONG, (
                f"Expected '{PAYLOAD_PONG}' after PING, got '{pong}'"
            )

            # Total silence, well past the idle window. `required=False` turns
            # this into the negative assertion: no GOING_TO_SLEEP may arrive.
            notice = await status_collector.wait_for_token(
                (PAYLOAD_GOING_TO_SLEEP,),
                timeout=_SILENCE_PAST_IDLE_WINDOW_S,
                required=False,
            )
            assert notice is None, (
                f"Device emitted '{notice}' during silence with a central "
                "connected — an established link must never be idled out."
            )
            assert client.is_connected, (
                "BLE link dropped during silence — the device disconnected a "
                "connected central without even a GOING_TO_SLEEP."
            )

            # No crash marker leaked through the Status notifications.
            observed = " | ".join(status_collector.notifications)
            for marker in _CRASH_MARKERS:
                assert marker not in observed, (
                    f"Crash marker '{marker}' leaked into Status stream"
                )

            # The app is still the way out: SLEEP sleeps it promptly.
            await client.write_gatt_char(CHAR_COMMAND, PAYLOAD_SLEEP)
            notice = await status_collector.wait_for_token(
                (PAYLOAD_GOING_TO_SLEEP,), timeout=_SLEEP_NOTICE_WAIT_S
            )
            assert notice == PAYLOAD_GOING_TO_SLEEP, (
                f"Expected '{PAYLOAD_GOING_TO_SLEEP}' after SLEEP, got '{notice}'"
            )

            try:
                await asyncio.wait_for(
                    _wait_for_disconnect(client),
                    timeout=_DISCONNECT_AFTER_NOTICE_WAIT_S,
                )
            except asyncio.TimeoutError:
                pytest.fail(
                    "Device did not disconnect within "
                    f"{_DISCONNECT_AFTER_NOTICE_WAIT_S}s of GOING_TO_SLEEP"
                )
            assert client.is_connected is False
        finally:
            try:
                await client.stop_notify(CHAR_STATUS)
            except Exception:
                pass  # already disconnected


async def _wait_for_disconnect(client) -> None:
    """Poll until the BleakClient reports disconnected."""
    while client.is_connected:
        await asyncio.sleep(0.25)
