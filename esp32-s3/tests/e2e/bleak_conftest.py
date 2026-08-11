"""
Shared pytest fixtures for the bleak (real-hardware) BLE E2E witnesses.

These fixtures talk to a real ESP32-S3 over BLE via the Python `bleak`
library. They are NOT usable under the Wokwi simulator (which does not
emulate a BLE radio). Every test that imports from here must be tagged
with the `bleak` pytest marker so `-m "not bleak"` deselects them in
simulator-only CI.

The `bleak` marker itself is registered in `conftest.py` (top-level
`pytest_configure`) — do not duplicate the registration here.
"""

import asyncio
import glob
import time
from typing import List, Tuple

import pytest

try:
    from bleak import BleakClient, BleakScanner
except ImportError:  # pragma: no cover - bleak is optional in sim-only CI
    BleakClient = None  # type: ignore[assignment]
    BleakScanner = None  # type: ignore[assignment]

try:
    import serial as pyserial
except ImportError:  # pragma: no cover - pyserial is optional
    pyserial = None  # type: ignore[assignment]

# Contract UUIDs — must match contracts/ble/gatt-profile.yaml exactly.
DEVICE_NAME = "baby"
SERVICE_DEVICE_INFORMATION = "0000180a-0000-1000-8000-00805f9b34fb"
SERVICE_BABY_CONTROL = "a1b2c3d4-1234-5678-9abc-def012345678"
CHAR_FIRMWARE_REVISION = "00002a26-0000-1000-8000-00805f9b34fb"
CHAR_COMMAND = "a1b2c3d4-1234-5678-9abc-def012345679"
CHAR_STATUS = "a1b2c3d4-1234-5678-9abc-def01234567a"

# Payload tokens — single source of truth (feature.md §2 Payload Dictionary).
PAYLOAD_LINK_READY = "LINK_READY"
# Transport-switch progress prefixes (exclusive-energy-modes / gatt-profile
# Command block): `SWITCHING:<kind>` acks an accepted SWITCH, then either
# `TRANSPORT:<kind>` (success) or `SWITCH_FAILED:<kind>` (device reverted).
PAYLOAD_SWITCHING = "SWITCHING:"
PAYLOAD_SWITCH_FAILED = "SWITCH_FAILED:"
PAYLOAD_PING = b"PING"
PAYLOAD_PONG = "PONG"
# New heartbeat / sleep-vocabulary tokens (feature.md §2 / esp32_spec.md §6
# preamble). `SLEEP` is the app→device manual sleep request (bytes, written to
# the Command characteristic); `GOING_TO_SLEEP` is the device→app notice
# emitted exactly once before the BLE radio is torn down (str, compared against
# Status notifications).
PAYLOAD_SLEEP = b"SLEEP"
PAYLOAD_GOING_TO_SLEEP = "GOING_TO_SLEEP"

DEFAULT_SCAN_TIMEOUT = 10.0
DEFAULT_NOTIFY_TIMEOUT = 5.0

# Bench wake (serial escape). The firmware treats a `BLE_WINDOW` line on the
# USB serial exactly like a physical long press (opens/renews the BLE
# advertising window). A DTR/RTS toggle resets even a deep-sleeping board
# into cold boot, after which the token lands during the awake window — so
# the suite can run unattended: no operator pressing the button between
# tests that deliberately let the device sleep.
SERIAL_BAUD = 115200
SERIAL_BOOT_DELAY_S = 3.5  # ROM + app boot before loop() drains Serial
SERIAL_WAKE_TOKEN = b"BLE_WINDOW\n"


def _bleak_available() -> bool:
    return BleakClient is not None and BleakScanner is not None


def serial_bench_wake() -> bool:
    """Reset the board over DTR/RTS and send the BLE_WINDOW escape.

    Returns True when the token was written to a serial port, False when no
    port / no pyserial / port busy. Never raises: the caller falls back to
    the scan-and-skip behavior when the bench has no serial access.
    """
    if pyserial is None:  # pragma: no cover
        return False
    for port in sorted(glob.glob("/dev/ttyACM*") + glob.glob("/dev/ttyUSB*")):
        try:
            with pyserial.Serial(port, SERIAL_BAUD, timeout=1) as ser:
                # Classic ESP32 auto-reset: EN follows RTS. Pulse it with DTR
                # released so the chip reboots into the app (not the ROM
                # bootloader), then let the app reach loop() before writing.
                ser.dtr = False
                ser.rts = True
                time.sleep(0.1)
                ser.rts = False
                time.sleep(SERIAL_BOOT_DELAY_S)
                ser.write(SERIAL_WAKE_TOKEN)
                ser.flush()
                # The window opens within one loop() iteration; give the
                # NimBLE stack a beat to start advertising before rescanning.
                time.sleep(1.0)
            return True
        except (OSError, pyserial.SerialException):
            continue
    return False


def _scan_for_device():
    loop = asyncio.new_event_loop()
    try:
        return loop.run_until_complete(
            BleakScanner.find_device_by_name(DEVICE_NAME, timeout=DEFAULT_SCAN_TIMEOUT)
        )
    finally:
        loop.close()


@pytest.fixture
def real_ble_device():
    """Discover the real ESP32-S3 advertising as `baby`.

    When the first scan misses (device asleep or its advertising window
    expired), the fixture wakes it through the serial bench escape and
    rescans, so an attended button press is never required. Skips only when
    the device stays undiscoverable after a successful wake attempt failed —
    i.e. when the bench genuinely has no reachable board.
    """
    if not _bleak_available():
        pytest.skip("bleak library not installed — install with: pip install bleak")

    device = _scan_for_device()
    if device is None and serial_bench_wake():
        device = _scan_for_device()

    if device is None:
        pytest.skip(
            f"Device '{DEVICE_NAME}' not found within {DEFAULT_SCAN_TIMEOUT}s "
            "(including after a serial bench wake) — ensure the ESP32-S3 is "
            "connected over USB or wake it with a long press."
        )

    yield device


class StatusNotificationCollector:
    """Thread-safe collector for Status characteristic notifications.

    Consumption is CURSOR-based and lossless. The previous implementation
    cleared an event and returned `notifications[-1]`, which dropped every
    notification that landed while the caller was still awaiting its GATT
    write — and the exclusive-energy-modes firmware now interleaves a
    `TRANSPORT:ble` promotion notify ~20 ms before the reply to the first
    command of a session, which made that race a deterministic failure.
    """

    def __init__(self) -> None:
        self._notifications: List[str] = []
        self._cursor = 0
        self._event = asyncio.Event()

    def __call__(self, sender: int, data: bytearray) -> None:
        text = bytes(data).decode("utf-8", errors="replace")
        self._notifications.append(text)
        self._event.set()

    @property
    def notifications(self) -> List[str]:
        return list(self._notifications)

    def reset(self) -> None:
        self._notifications.clear()
        self._cursor = 0
        self._event.clear()

    def _pop_unconsumed(self) -> str | None:
        if self._cursor < len(self._notifications):
            token = self._notifications[self._cursor]
            self._cursor += 1
            return token
        return None

    async def wait_for_next(self, timeout: float = DEFAULT_NOTIFY_TIMEOUT) -> str:
        """Return the next unconsumed notification (waiting if none pending)."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        while True:
            token = self._pop_unconsumed()
            if token is not None:
                return token
            remaining = deadline - loop.time()
            if remaining <= 0:
                pytest.fail(f"No Status notification within {timeout}s")
            self._event.clear()
            try:
                await asyncio.wait_for(self._event.wait(), timeout=remaining)
            except asyncio.TimeoutError:
                pytest.fail(f"No Status notification within {timeout}s")

    async def wait_for_token(
        self, prefixes: Tuple[str, ...], timeout: float = DEFAULT_NOTIFY_TIMEOUT
    ) -> str:
        """Return the next notification starting with any of `prefixes`.

        Skips (and consumes) non-matching tokens on the way — per the Status
        contract the app MUST ignore tokens it does not recognise, so tests
        awaiting a specific reply must tolerate interleaved state notifies
        (e.g. `TRANSPORT:ble` before the first command's reply). Fails the
        test on timeout.
        """
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        while True:
            token = self._pop_unconsumed()
            if token is not None:
                if token.startswith(prefixes):
                    return token
                continue
            remaining = deadline - loop.time()
            if remaining <= 0:
                pytest.fail(f"No {'/'.join(prefixes)} Status notification within {timeout}s")
            self._event.clear()
            try:
                await asyncio.wait_for(self._event.wait(), timeout=remaining)
            except asyncio.TimeoutError:
                pytest.fail(f"No {'/'.join(prefixes)} Status notification within {timeout}s")


@pytest.fixture
def status_collector() -> StatusNotificationCollector:
    return StatusNotificationCollector()


# ---------------------------------------------------------------------------
# Shared retry helpers (exclusive-energy-modes tests). These originated in the
# deleted test_softap_survives_ble_disconnect.py (whose premise — AP + BLE
# central coexisting — is impossible under the exclusivity invariant); the
# retry rationale they encode is still load-bearing for every SoftAP/SWITCH
# witness, so they live here now.
# ---------------------------------------------------------------------------


async def await_token(collector, prefixes, timeout):
    """Wait for a notification starting with any of `prefixes`. None on timeout.

    Polls the collector's own `.notifications` list instead of using
    `wait_for_next()`, which is unusable for awaiting a SPECIFIC token: it
    returns only `notifications[-1]` (so a burst loses everything but the last —
    and raising the SoftAP emits CONNECTED:AP, WIFI_READY:<ip> and
    TRANSPORT:wifi_ap back to back), and on timeout it calls `pytest.fail()`,
    which raises a BaseException subclass that a caller cannot catch in order to
    retry. The collector already accumulates every notification, so scanning that
    is both lossless and non-fatal.
    """
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while loop.time() < deadline:
        for token in collector.notifications:
            if any(token.startswith(p) for p in prefixes):
                return token
        await asyncio.sleep(0.1)
    return None


async def raise_softap(client, collector):
    """Write START_AP until the device actually brings the AP up. Returns the IP.

    Retried rather than asserted once: the firmware serialises radio work, so
    queueWifiOp refuses START_AP while the boot scan it queued at startup
    (provisioning_strategy=scan_first) is still in flight, answering WIFI_FAILED
    with no retry of its own. That is the same race wifi-ap-establish.yaml waits
    out by gating on the scan spinner.
    """
    for _ in range(4):
        await client.write_gatt_char(CHAR_COMMAND, b"START_AP", response=True)
        token = await await_token(collector, ("WIFI_READY:", "WIFI_FAILED"), 45.0)
        if token is not None and token.startswith("WIFI_READY:"):
            return token.split(":", 1)[1]
        await asyncio.sleep(5.0)  # let the in-flight radio op drain
    pytest.fail(
        f"START_AP never produced WIFI_READY in 4 attempts; "
        f"saw {collector.notifications!r}"
    )


async def query_transport(client, collector):
    """Write STATUS until a TRANSPORT: notification actually arrives.

    Retried because a single Status notify is genuinely unreliable while any
    Wi-Fi work is in flight: the RF arbiter biases the shared 2.4 GHz radio to
    Wi-Fi (ESP_COEX_PREFER_WIFI), starving the BLE slice. Same fragility the
    firmware already works around for scan results, where finishScanNotify()
    sends NETWORKS cfg::BLE_NETWORKS_NOTIFY_ATTEMPTS times for exactly this
    reason. STATUS is non-mutating, so asking repeatedly is free.
    """
    for _ in range(4):
        await client.write_gatt_char(CHAR_COMMAND, b"STATUS", response=True)
        token = await await_token(collector, ("TRANSPORT:",), 6.0)
        if token is not None:
            return token
    pytest.fail(
        f"No TRANSPORT: notification after 4 STATUS queries; "
        f"saw {collector.notifications!r}"
    )
