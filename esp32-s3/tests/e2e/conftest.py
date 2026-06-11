"""
pytest configuration and shared fixtures for E2E tests.
"""

import pytest
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from device_driver import WokwiDevice


@pytest.fixture
def project_dir() -> Path:
    """Path to the ESP32-S3 project root."""
    return Path(__file__).parent.parent.parent.resolve()


@pytest.fixture
def device(project_dir: Path) -> WokwiDevice:
    """Fresh WokwiDevice instance for each test."""
    return WokwiDevice(str(project_dir))
