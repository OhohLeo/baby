"""
02_nominal_capture — SoftAP Mode

User Story: App sends START_SOFTAP via BLE, ESP32 creates a Wi-Fi AP at 192.168.4.1,
app joins the network and uploads data. UI shows the Connected state.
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


def test_softap_mode_flow_valid():
    """Maestro flow for SoftAP mode is valid YAML with connection steps."""
    _, steps = _parse_flow(FLOWS_DIR / "02_nominal_capture" / "softap_mode.yaml")

    keys = _step_keys(steps)
    assert "launchApp" in keys, "Flow must launch the app"
    assert "tapOn" in keys, "Flow must have tap interactions"
    assert "extendedWaitUntil" in keys, "Flow must wait for connection phases"


def test_softap_ble_command_format(simulated_device):
    """Verify the START_SOFTAP command is a valid string write."""
    cmd_char = simulated_device.ble._chars["Command"]
    assert cmd_char["format"] == "string"
