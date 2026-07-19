"""
E2E witness — discover, connect, discover services, read Firmware Revision.

Validates that the ESP32-S3 advertises as `baby`, exposes exactly the
contracted Device Information + Baby Control services with the expected
characteristics and properties, and that the Firmware Revision
characteristic is readable (connection-integrity probe).

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`.
"""

import asyncio

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import (
    CHAR_COMMAND,
    CHAR_FIRMWARE_REVISION,
    CHAR_STATUS,
    DEFAULT_SCAN_TIMEOUT,
    DEVICE_NAME,
    SERVICE_BABY_CONTROL,
    SERVICE_DEVICE_INFORMATION,
    _bleak_available,
)

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]


@pytest.mark.asyncio
async def test_ble_discover_and_connect(real_ble_device):
    """Scan, connect, discover services, read Firmware Revision."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    async with BleakClient(real_ble_device) as client:
        assert client.is_connected, "Client should be connected"

        # Service discovery — both contracted services must be present.
        di_service = client.services.get_service(SERVICE_DEVICE_INFORMATION)
        bc_service = client.services.get_service(SERVICE_BABY_CONTROL)
        assert di_service is not None, "Device Information service missing"
        assert bc_service is not None, "Baby Control service missing"

        # Firmware Revision characteristic — must have `read` property.
        fw_char = di_service.get_characteristic(CHAR_FIRMWARE_REVISION)
        assert fw_char is not None, "Firmware Revision characteristic missing"
        assert "read" in fw_char.properties, "Firmware Revision must be readable"

        # Command characteristic — must have `write` property.
        cmd_char = bc_service.get_characteristic(CHAR_COMMAND)
        assert cmd_char is not None, "Command characteristic missing"
        assert "write" in cmd_char.properties, "Command must be writable"

        # Status characteristic — must have `notify` property.
        status_char = bc_service.get_characteristic(CHAR_STATUS)
        assert status_char is not None, "Status characteristic missing"
        assert "notify" in status_char.properties, "Status must be notifiable"

        # Connection-integrity probe — read Firmware Revision.
        fw_bytes = await client.read_gatt_char(CHAR_FIRMWARE_REVISION)
        fw_value = bytes(fw_bytes).decode("utf-8")
        assert len(fw_value) > 0, "Firmware Revision must be non-empty"
        assert fw_value == "baby-fw-1.0.0", (
            f"Expected 'baby-fw-1.0.0', got '{fw_value}'"
        )
