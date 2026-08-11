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


def pytest_configure(config: pytest.Config) -> None:
    """Register custom markers so `-m "not bleak"` does not warn."""
    config.addinivalue_line(
        "markers",
        "bleak: hardware-required — talks to a real ESP32-S3 over BLE via the "
        "Python `bleak` library. Deselect with `-m \"not bleak\"` "
        "(or `SKIP_HARDWARE_E2E=1 ./test.sh e2e`).",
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
    """If hardware is skipped via `SKIP_HARDWARE_E2E=1`, deselect `bleak` tests
    instead of running them (mirrors the `-m "not bleak"` filter set in test.sh)."""
    skip_hw = config.getoption("-m") in (None, "") and _env_truthy("SKIP_HARDWARE_E2E")
    if not skip_hw:
        return
    skip_marker = pytest.mark.skip(
        reason="SKIP_HARDWARE_E2E=1 set — bleak (real-hardware) tests deselected"
    )
    for item in items:
        if item.get_closest_marker("bleak") is not None:
            item.add_marker(skip_marker)


def _env_truthy(name: str) -> bool:
    import os

    return os.environ.get(name, "").lower() in ("1", "true", "yes", "on")
