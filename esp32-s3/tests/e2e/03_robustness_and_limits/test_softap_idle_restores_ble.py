"""
E2E witness — hotspot idle timeout returns the device to Low energy (BLE).

exclusive-energy-modes, feature.md AC #8: if the device leaves High energy on
its own (SoftAP idle timeout — no HTTP activity for SOFTAP_IDLE_TIMEOUT_MS),
it must return to BLE advertising so the app can find it again. Firmware side:
`shutdownSoftApSurface()` restores advertising and logs the exact key
`SoftAP down: BLE advertising restored (low energy fallback)`; the
unconditional `lastActivityMs` reset then grants one fresh IDLE_TIMEOUT_MS
window before deep sleep — which is precisely the window this test's final
scan must land in.

Continues the state test_startap_tears_ble.py leaves behind: AP up, BLE gone.
This test recreates that state itself so it can run standalone (ordering
between files is not guaranteed), then waits out the AP lifetime with NO
client — the test host never joins the AP, so no HTTP activity ever resets
the idle deadline.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`. SLOW: ~170-200 s
wall-clock at the default SOFTAP_IDLE_TIMEOUT_MS (160 s) — same order as the
existing ~150 s inactivity witnesses. An e2e build with
`-DSOFTAP_IDLE_TIMEOUT_MS_DEFAULT=<small>` shortens it proportionally.
"""

import asyncio

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import (
    CHAR_STATUS,
    DEVICE_NAME,
    PAYLOAD_LINK_READY,
    _bleak_available,
    await_token,
    raise_softap,
)

try:
    from bleak import BleakClient, BleakScanner
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]
    BleakScanner = None  # type: ignore[assignment]

# Mirrors cfg::SOFTAP_IDLE_TIMEOUT_MS (Config.h default 160 000 ms). Kept as a
# constant here because pytest cannot read the firmware's compile-time config;
# an e2e build override shrinks the real timeout, in which case this test just
# finds the device earlier inside the same budget.
_SOFTAP_IDLE_TIMEOUT_S = 160.0
# Teardown grace + advertising restart + scan slack on top of the timeout.
_FALLBACK_GRACE_S = 40.0
_SCAN_SLICE_S = 10.0


@pytest.mark.asyncio
async def test_softap_idle_restores_ble(real_ble_device, status_collector):
    """AP up + no client → idle timeout → device advertises over BLE again."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    async with BleakClient(real_ble_device) as client:
        assert client.is_connected
        await client.start_notify(CHAR_STATUS, status_collector)
        assert (
            await await_token(status_collector, (PAYLOAD_LINK_READY,), 15.0)
            is not None
        ), "No LINK_READY on connect"

        ip = await raise_softap(client, status_collector)
        assert ip.startswith("192.168.4."), f"Unexpected SoftAP IP: {ip!r}"

    # The exclusive teardown drops the link on its own (witnessed by
    # test_startap_tears_ble.py); leaving the context manager merely stops us
    # from holding a zombie handle. From here on: no AP client, no HTTP
    # traffic, nothing resetting the AP's idle deadline.

    # Scan in slices until the low-energy fallback restores advertising. The
    # deadline covers the full idle timeout plus teardown grace; finding the
    # device EARLY is fine (an e2e build override may have shrunk the timeout).
    loop = asyncio.get_running_loop()
    deadline = loop.time() + _SOFTAP_IDLE_TIMEOUT_S + _FALLBACK_GRACE_S
    device = None
    while loop.time() < deadline:
        device = await BleakScanner.find_device_by_name(
            DEVICE_NAME, timeout=_SCAN_SLICE_S
        )
        if device is not None:
            break

    assert device is not None, (
        f"Device '{DEVICE_NAME}' never resumed BLE advertising within "
        f"{_SOFTAP_IDLE_TIMEOUT_S + _FALLBACK_GRACE_S:.0f}s of raising the AP — "
        "the low-energy fallback (`SoftAP down: BLE advertising restored "
        "(low energy fallback)`) did not run, or the device deep-slept "
        "immediately (the unconditional lastActivityMs reset regressed)."
    )

    # The restored radio must be connectable, not just visible in a scan —
    # and a fresh LINK_READY proves the GATT surface was rebuilt after the
    # earlier NimBLE deinit (teardown resets s_initialized; init() re-creates
    # the server).
    status_collector.reset()
    async with BleakClient(device) as client2:
        assert client2.is_connected
        await client2.start_notify(CHAR_STATUS, status_collector)
        assert (
            await await_token(status_collector, (PAYLOAD_LINK_READY,), 15.0)
            is not None
        ), "Rediscovered device did not answer with LINK_READY (GATT not rebuilt?)"
