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
from typing import List, Tuple

import pytest

try:
    from bleak import BleakClient, BleakScanner
except ImportError:  # pragma: no cover - bleak is optional in sim-only CI
    BleakClient = None  # type: ignore[assignment]
    BleakScanner = None  # type: ignore[assignment]

# Contract UUIDs — must match contracts/ble/gatt-profile.yaml exactly.
DEVICE_NAME = "baby"
SERVICE_DEVICE_INFORMATION = "0000180a-0000-1000-8000-00805f9b34fb"
SERVICE_BABY_CONTROL = "a1b2c3d4-1234-5678-9abc-def012345678"
CHAR_FIRMWARE_REVISION = "00002a26-0000-1000-8000-00805f9b34fb"
CHAR_COMMAND = "a1b2c3d4-1234-5678-9abc-def012345679"
CHAR_STATUS = "a1b2c3d4-1234-5678-9abc-def01234567a"

# Payload tokens — single source of truth (feature.md §2 Payload Dictionary).
PAYLOAD_LINK_READY = "LINK_READY"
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


def _bleak_available() -> bool:
    return BleakClient is not None and BleakScanner is not None


@pytest.fixture
def real_ble_device():
    """Discover the real ESP32-S3 advertising as `baby`.

    Yields a `bleak.backends.device.BLEDevice` or `None` if the device was
    not found within the scan window. The caller should `pytest.skip()` if
    `None` is returned (the `bleak` marker already gates these tests, but
    a missing physical device is a skip, not a failure).
    """
    if not _bleak_available():
        pytest.skip("bleak library not installed — install with: pip install bleak")

    loop = asyncio.new_event_loop()
    try:
        device = loop.run_until_complete(
            BleakScanner.find_device_by_name(DEVICE_NAME, timeout=DEFAULT_SCAN_TIMEOUT)
        )
    finally:
        loop.close()

    if device is None:
        pytest.skip(
            f"Device '{DEVICE_NAME}' not found within {DEFAULT_SCAN_TIMEOUT}s — "
            "ensure the ESP32-S3 is powered on and advertising."
        )

    yield device


class StatusNotificationCollector:
    """Thread-safe collector for Status characteristic notifications."""

    def __init__(self) -> None:
        self._notifications: List[str] = []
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
        self._event.clear()

    async def wait_for_next(self, timeout: float = DEFAULT_NOTIFY_TIMEOUT) -> str:
        self._event.clear()
        try:
            await asyncio.wait_for(self._event.wait(), timeout=timeout)
        except asyncio.TimeoutError:
            pytest.fail(f"No Status notification within {timeout}s")
        return self._notifications[-1]


@pytest.fixture
def status_collector() -> StatusNotificationCollector:
    return StatusNotificationCollector()
