"""
Pytest configuration and shared fixtures for the contract-driven E2E suite.

Lifecycle ownership lives here: fixtures start the Prism (HTTP) and Bumble (BLE) mocks,
poll for readiness, yield a :class:`SimulatedDevice` HAL, and guarantee teardown — so
the test bodies stay declarative and leak no processes or ports.

The suite is designed to run in a bare environment: if an external tool (Prism via npx,
a BLE transport, or the Maestro CLI) is unavailable, the dependent fixtures/tests
``skip`` cleanly rather than fail.
"""

import asyncio
import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))

from mock_driver import SimulatedDevice  # noqa: E402
from mocks.ble_mock import BleMock  # noqa: E402
from mocks.wifi_mock import WifiMock  # noqa: E402


@pytest.fixture(scope="session")
def repo_root() -> Path:
    """Repository root (ui/tests/e2e/ -> three parents up)."""
    return Path(__file__).parent.parent.parent.parent.resolve()


@pytest.fixture(scope="session")
def contracts_dir(repo_root: Path) -> Path:
    return repo_root / "contracts"


@pytest.fixture(scope="session")
def wifi_mock(contracts_dir: Path):
    """
    Session-scoped Prism HTTP mock built from contracts/http/openapi.yaml.

    If ``E2E_HTTP_BASE_URL`` is set (e.g. the Prism service in docker-compose.e2e.yml),
    the harness targets that external mock and a readiness failure is a **hard error** —
    Prism was explicitly wired, so a broken mock must fail CI rather than skip. Otherwise
    the harness spawns its own Prism and skips cleanly when the tooling is unavailable.
    """
    external_url = os.environ.get("E2E_HTTP_BASE_URL")
    mock = WifiMock(
        contracts_dir / "http" / "openapi.yaml",
        contracts_dir=contracts_dir,
        external_url=external_url,
    )
    if external_url:
        mock.start().wait_ready()  # hard-fail if the wired Prism never becomes ready
    else:
        try:
            mock.start().wait_ready()
        except Exception as exc:  # noqa: BLE001 — Prism/npx unavailable in this environment
            mock.stop()
            pytest.skip(f"Prism HTTP mock unavailable: {exc}")
    yield mock
    mock.stop()


@pytest.fixture(scope="session")
def ble_mock(contracts_dir: Path):
    """
    Session-scoped Bumble BLE peripheral built from contracts/ble/gatt-profile.yaml.

    The GATT table is always built and validated (contract drift fails loudly here).
    Advertising over an HCI transport is opt-in: set ``E2E_BLE_LIVE=1`` (and a valid
    ``BUMBLE_TRANSPORT``) to advertise to a real scanner / emulator.
    """
    # Constructing BleMock validates gatt-profile.yaml against the schema (drift fails here,
    # no bumble needed). Building the GATT objects needs bumble; skip if it's unavailable.
    mock = BleMock(
        contracts_dir / "ble" / "gatt-profile.yaml",
        contracts_dir / "ble" / "gatt-schema.json",
    )
    try:
        mock.build_gatt()
    except ModuleNotFoundError as exc:
        pytest.skip(f"bumble not installed: {exc}")

    live = _ble_is_live()
    if live:
        loop = asyncio.new_event_loop()
        try:
            loop.run_until_complete(mock.start())
        except Exception as exc:  # noqa: BLE001 — transport unavailable
            loop.run_until_complete(mock.stop())
            loop.close()
            pytest.skip(f"Bumble BLE transport unavailable: {exc}")
        yield mock
        loop.run_until_complete(mock.stop())
        loop.close()
    else:
        yield mock


@pytest.fixture
def simulated_device(wifi_mock: WifiMock, ble_mock: BleMock) -> SimulatedDevice:
    """A clean HAL handle over the running mocks for a single test."""
    return SimulatedDevice(wifi_mock, ble_mock)


def _ble_is_live() -> bool:
    import os

    return os.environ.get("E2E_BLE_LIVE", "").lower() in {"1", "true", "yes"}
