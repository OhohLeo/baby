"""
pytest configuration and shared fixtures for E2E tests.

Hardware-required tests (the Python `bleak` witnesses that talk to a real
ESP32-S3 over BLE) are tagged with the `bleak` marker. They are *selected*
by default and can be deselected with `pytest -m "not bleak"` — see the
`SKIP_HARDWARE_E2E` flag in `test.sh`.
"""

import pytest
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from device_driver import WokwiDevice

# Re-export the bleak fixtures so pytest actually REGISTERS them.
#
# `bleak_conftest.py` is not a conftest as far as pytest is concerned — only
# files literally named `conftest.py` are auto-loaded, so defining fixtures in a
# `*_conftest.py` and merely `import`ing its constants from a test (which is what
# every bleak witness does) left `real_ble_device` / `status_collector`
# unregistered. Every one of those tests errored at setup with
# "fixture 'real_ble_device' not found" — the whole real-hardware suite, not just
# one test. Importing the fixture functions into a real conftest is what binds
# them. Safe without bleak installed: bleak_conftest guards its own import.
from bleak_conftest import real_ble_device, status_collector  # noqa: F401
from bleak_conftest import home_network_credentials  # noqa: F401

# Same story for the USB Mass Storage witnesses: `usb_msc_conftest.py` is not a
# conftest by name, so its fixture has to be imported here to be registered.
from usb_msc_conftest import usb_msc_console  # noqa: F401

# Same story again for the photo detail-tier witnesses: `preview_http.py` is a
# helper module, not a conftest, so its fixtures have to be imported here to be
# registered with pytest.
from preview_http import captured_photo_id, device_http_ip  # noqa: F401


def pytest_configure(config: pytest.Config) -> None:
    """Register custom markers so `-m "not bleak"` does not warn."""
    config.addinivalue_line(
        "markers",
        "bleak: hardware-required — talks to a real ESP32-S3 over BLE via the "
        "Python `bleak` library. Deselect with `-m \"not bleak\"` "
        "(or `SKIP_HARDWARE_E2E=1 ./test.sh e2e`).",
    )
    config.addinivalue_line(
        "markers",
        "usb_msc: hardware-required — drives the USB Mass Storage SD-card "
        "sharing over the device's serial console. Needs a board attached AND a "
        "firmware built with `USB_MSC=1`; the fixture skips with a precise "
        "reason when either is missing. Not simulable (Wokwi has no USB device "
        'model). Deselect with `-m "not usb_msc"`.',
    )


@pytest.fixture
def project_dir() -> Path:
    """Path to the ESP32-S3 project root."""
    return Path(__file__).parent.parent.parent.resolve()


@pytest.fixture
def device(project_dir: Path) -> WokwiDevice:
    """Fresh WokwiDevice instance for each test."""
    return WokwiDevice(str(project_dir))


def pytest_collection_modifyitems(
    config: pytest.Config, items: list[pytest.Item]
) -> None:
    """If hardware is skipped via `SKIP_HARDWARE_E2E=1`, deselect the
    hardware-required tests instead of running them (mirrors the marker filters
    set in test.sh)."""
    skip_hw = config.getoption("-m") in (None, "") and _env_truthy("SKIP_HARDWARE_E2E")
    if not skip_hw:
        return
    skip_marker = pytest.mark.skip(
        reason="SKIP_HARDWARE_E2E=1 set — real-hardware tests deselected"
    )
    for item in items:
        if (
            item.get_closest_marker("bleak") is not None
            or item.get_closest_marker("usb_msc") is not None
        ):
            item.add_marker(skip_marker)


def _env_truthy(name: str) -> bool:
    import os

    return os.environ.get(name, "").lower() in ("1", "true", "yes", "on")
