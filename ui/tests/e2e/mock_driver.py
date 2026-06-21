"""
Device Abstraction Layer for contract-driven full-stack E2E testing.

``SimulatedDevice`` is the analog of ``esp32-s3/tests/e2e/device_driver.py``'s
``WokwiDevice``: it isolates test logic from the mock/automation plumbing. Tests stage
the simulated device with high-level methods (``set_http_value``, ``set_ble_value``,
``notify``) and then drive the real Expo UI with ``run_flow(...)``, asserting on the
Maestro exit code rather than touching subprocess details.

It does not start/stop the mocks itself — the Pytest fixtures in ``conftest.py`` own the
mock lifecycle and inject already-running ``WifiMock`` / ``BleMock`` instances here.
"""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path
from typing import Any, Optional

from mocks.ble_mock import BleMock
from mocks.wifi_mock import WifiMock

FLOWS_DIR = Path(__file__).parent / "flows"


class SimulatedDevice:
    """High-level handle over the HTTP (Prism) and BLE (Bumble) mocks + Maestro runner."""

    def __init__(self, wifi: WifiMock, ble: BleMock, flows_dir: Path = FLOWS_DIR) -> None:
        self.wifi = wifi
        self.ble = ble
        self.flows_dir = Path(flows_dir)
        self.last_output: str = ""

    # -- staging simulated state --------------------------------------------------------
    @property
    def http_base_url(self) -> str:
        """Base URL the app-under-test should target for HTTP (see README wiring)."""
        return self.wifi.base_url

    def set_ble_value(self, char_name: str, value: Any) -> None:
        """Set a BLE characteristic value (served on the next read)."""
        self.ble.set_value(char_name, value)

    async def notify(self, char_name: str, value: Any) -> None:
        """Update a BLE characteristic and push a notification to subscribers."""
        await self.ble.notify(char_name, value)

    # -- driving the UI -----------------------------------------------------------------
    def run_flow(self, flow: str, env: Optional[dict[str, str]] = None) -> bool:
        """
        Run a Maestro flow (path relative to ``flows/``) and return True on exit code 0.

        Captures combined output in ``last_output`` for assertion messages.
        """
        maestro = os.environ.get("MAESTRO_BIN") or shutil.which("maestro")
        if not maestro:
            raise RuntimeError(
                "maestro CLI not found — install Maestro or set MAESTRO_BIN. "
                "See ui/tests/e2e/README.md."
            )
        flow_path = (self.flows_dir / flow).resolve()
        if not flow_path.exists():
            raise FileNotFoundError(f"Maestro flow not found: {flow_path}")

        # Pass the live mock endpoint to the flow/app so it targets the simulated device.
        run_env = {**os.environ, "E2E_HTTP_BASE_URL": self.http_base_url}
        if env:
            run_env.update(env)

        result = subprocess.run(
            [maestro, "test", str(flow_path), "--format", "junit"],
            capture_output=True,
            text=True,
            env=run_env,
        )
        self.last_output = (result.stdout or "") + (result.stderr or "")
        return result.returncode == 0
