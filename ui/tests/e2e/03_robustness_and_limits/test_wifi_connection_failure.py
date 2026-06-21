"""
03_robustness_and_limits — Wi-Fi Connection Failure

User Story: When Wi-Fi credentials are invalid or the network is unreachable,
the ESP32 sends ERROR_WIFI via BLE. The app surfaces a recoverable error
message and remains usable.
"""

from pathlib import Path

import pytest
import yaml


FLOWS_DIR = Path(__file__).parent.parent / "flows"


def _parse_flow(flow_path: Path) -> tuple[str, list]:
    assert flow_path.exists(), f"Flow not found: {flow_path}"
    with open(flow_path) as f:
        content = f.read()
    parts = content.split("---")
    assert len(parts) >= 2, "Flow must have appId header and steps separated by ---"
    header = parts[0].strip()
    assert "appId:" in header, "Flow must define appId"
    steps = yaml.safe_load("---".join(parts[1:]))
    assert isinstance(steps, list), "Flow steps must be a list"
    return header, steps


def _step_keys(steps: list) -> list[str]:
    keys = []
    for step in steps:
        if isinstance(step, str):
            keys.append(step)
        elif isinstance(step, dict):
            keys.extend(step.keys())
    return keys


def test_wifi_connection_failure_flow_valid():
    """Maestro flow for Wi-Fi connection failure is valid YAML."""
    _, steps = _parse_flow(FLOWS_DIR / "03_robustness_and_limits" / "wifi_connection_failure.yaml")

    keys = _step_keys(steps)
    assert "launchApp" in keys, "Flow must launch the app"
    assert "tapOn" in keys, "Flow must have tap interactions"
    assert "inputText" in keys, "Flow must input bad credentials"
    assert "extendedWaitUntil" in keys, "Flow must wait for detecting phase"


def test_error_wifi_notification_format(simulated_device):
    """Verify the Status characteristic can carry ERROR_WIFI notification."""
    status_char = simulated_device.ble._chars["Status"]
    assert status_char["format"] == "string"
    assert "notify" in status_char["properties"]
