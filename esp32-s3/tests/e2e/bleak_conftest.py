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
from pathlib import Path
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


def serial_bench_wake(reset: bool = True, times: int = 1, gap_s: float = 1.0) -> bool:
    """Send the BLE_WINDOW escape on the first usable serial port.

    `reset=True` (the default) pulses DTR/RTS first, which reboots even a
    deep-sleeping board into cold boot so the token lands during the awake
    window. The bounce witness passes `reset=False, times=N` instead, to fire
    repeated triggers at a board that is already advertising.

    Returns True when the token was written to a serial port, False when no
    port / no pyserial / port busy. Never raises: the caller falls back to
    the scan-and-skip behavior when the bench has no serial access.
    """
    if pyserial is None:  # pragma: no cover
        return False
    for port in sorted(glob.glob("/dev/ttyACM*") + glob.glob("/dev/ttyUSB*")):
        try:
            with pyserial.Serial(port, SERIAL_BAUD, timeout=1) as ser:
                if reset:
                    # Classic ESP32 auto-reset: EN follows RTS. Pulse it with
                    # DTR released so the chip reboots into the app (not the
                    # ROM bootloader), then let the app reach loop() before
                    # writing.
                    ser.dtr = False
                    ser.rts = True
                    time.sleep(0.1)
                    ser.rts = False
                    time.sleep(SERIAL_BOOT_DELAY_S)
                for _ in range(times):
                    ser.write(SERIAL_WAKE_TOKEN)
                    ser.flush()
                    # The window opens within one loop() iteration; give the
                    # NimBLE stack a beat to start advertising before rescanning.
                    time.sleep(gap_s)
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
        self,
        prefixes: Tuple[str, ...],
        timeout: float = DEFAULT_NOTIFY_TIMEOUT,
        required: bool = True,
    ) -> str | None:
        """Return the next notification starting with any of `prefixes`.

        Skips (and consumes) non-matching tokens on the way — per the Status
        contract the app MUST ignore tokens it does not recognise, so tests
        awaiting a specific reply must tolerate interleaved state notifies
        (e.g. `TRANSPORT:ble` before the first command's reply).

        `required=True` (the default) fails the test on timeout. Pass
        `required=False` to get `None` instead — needed both by callers that
        RETRY (pytest.fail raises a BaseException subclass they cannot catch)
        and by negative tests asserting "no such token within N s".
        """
        prefixes = tuple(prefixes)
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout

        def give_up() -> None:
            if required:
                pytest.fail(f"No {'/'.join(prefixes)} Status notification within {timeout}s")

        while True:
            token = self._pop_unconsumed()
            if token is not None:
                if token.startswith(prefixes):
                    return token
                continue
            remaining = deadline - loop.time()
            if remaining <= 0:
                give_up()
                return None
            self._event.clear()
            try:
                await asyncio.wait_for(self._event.wait(), timeout=remaining)
            except asyncio.TimeoutError:
                give_up()
                return None


@pytest.fixture
def status_collector() -> StatusNotificationCollector:
    return StatusNotificationCollector()


# ---------------------------------------------------------------------------
# Shared retry helpers (exclusive-energy-modes tests). These originated in the
# now-deleted device-AP survival witness (whose premise — a device-hosted AP
# and a BLE central coexisting as a steady state — is impossible under the
# exclusivity invariant; the only sanctioned overlap is the SWITCH:ble window);
# the
# retry rationale they encode is still load-bearing for every Wi-Fi/SWITCH
# witness, so they live here now.
# ---------------------------------------------------------------------------


async def await_token(collector, prefixes, timeout):
    """Non-fatal `wait_for_token`: the matching notification, or None on timeout.

    Named separately because "returns None instead of failing the test" is the
    whole reason these call sites exist — they retry, and `pytest.fail()` raises
    a BaseException subclass a caller cannot catch. Consumption is the
    collector's own cursor, so a retry waits for the NEXT answer rather than
    re-matching the one that made it retry.
    """
    return await collector.wait_for_token(tuple(prefixes), timeout, required=False)


async def join_phone_hotspot(client, collector, ssid, password):
    """Write HOTSPOT:<ssid>,<password> and return the device's IP.

    The bench stands in for the phone: any AP works, since the firmware cannot
    tell a LocalOnlyHotspot from a router. Retried rather than asserted once:
    the firmware serialises radio work, so queueWifiOp refuses a HOTSPOT
    landing while another radio op is still in flight, answering WIFI_FAILED
    with no retry of its own.

    Note the SEPARATOR: HOTSPOT: splits on "," while CONNECT: splits on ":".
    That inconsistency is deliberate and pinned in contracts/ble/gatt-profile.yaml.
    """
    payload = f"HOTSPOT:{ssid},{password}".encode()
    for _ in range(4):
        await client.write_gatt_char(CHAR_COMMAND, payload, response=True)
        token = await await_token(collector, ("WIFI_READY:", "WIFI_FAILED"), 60.0)
        if token is not None and token.startswith("WIFI_READY:"):
            return token.split(":", 1)[1]
        await asyncio.sleep(5.0)  # let the in-flight radio op drain
    pytest.fail(
        f"HOTSPOT never produced WIFI_READY in 4 attempts; "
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


# ---------------------------------------------------------------------------
# Real external network (STA) helpers. The device stores no credentials, so
# every STA witness provisions the bench's household network fresh from the
# repo-root `.env` (`NETWORK_ID` / `NETWORK_PASS`) — the same no-memory
# contract the app follows. The host must sit on that same LAN for the HTTP
# phase of these tests to be routable.
# ---------------------------------------------------------------------------

_REPO_ROOT = Path(__file__).resolve().parents[3]


def _read_dotenv(path: Path) -> dict:
    """Minimal `.env` parser: KEY=VALUE lines, `#` comments, optional quotes.

    Hand-rolled on purpose — python-dotenv is not in requirements.txt, and the
    two keys these tests need do not justify a dependency.
    """
    values: dict = {}
    try:
        text = path.read_text()
    except OSError:
        return values
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        value = value.strip().strip("'\"")
        values[key.strip()] = value
    return values


@pytest.fixture
def home_network_credentials():
    """(ssid, password) of the bench's household network, from the root .env.

    Skips — rather than fails — when the keys are absent, so the real-hardware
    suite stays runnable on a bench without a provisionable network.
    """
    env = _read_dotenv(_REPO_ROOT / ".env")
    ssid = env.get("NETWORK_ID", "")
    password = env.get("NETWORK_PASS", "")
    if not ssid or not password:
        pytest.skip(
            "NETWORK_ID / NETWORK_PASS not set in the repo-root .env — "
            "cannot provision a real external network on this bench."
        )
    return ssid, password


async def join_home_network(client, collector, ssid, password):
    """Write CONNECT:<ssid>:<password> and return the device's STA IP.

    Mirrors join_phone_hotspot's retry shape: the firmware serialises radio work,
    so a CONNECT landing while another op drains is refused with WIFI_FAILED
    and deserves one more attempt before the test gives up. WIFI_READY:<ip>
    is the success tail (double-notify after CONNECTED:STA).
    """
    payload = f"CONNECT:{ssid}:{password}".encode()
    for _ in range(3):
        await client.write_gatt_char(CHAR_COMMAND, payload, response=True)
        token = await await_token(collector, ("WIFI_READY:", "WIFI_FAILED"), 60.0)
        if token is not None and token.startswith("WIFI_READY:"):
            return token.split(":", 1)[1]
        await asyncio.sleep(5.0)  # let the in-flight radio op drain
    pytest.fail(
        f"CONNECT:{ssid}:*** never produced WIFI_READY in 3 attempts; "
        f"saw {collector.notifications!r}"
    )
