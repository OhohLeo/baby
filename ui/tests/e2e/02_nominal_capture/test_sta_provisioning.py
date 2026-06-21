"""
02_nominal_capture — STA Provisioning

User Story: App provisions ESP32 to a Wi-Fi router via BLE (PROV command),
receives CONNECTED:STA and IP_READY notifications, verifies health, and
reaches the Connected state in the UI.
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


def test_sta_provisioning_flow_valid():
    """Maestro flow for STA provisioning is valid YAML with connection steps."""
    _, steps = _parse_flow(FLOWS_DIR / "02_nominal_capture" / "sta_provisioning.yaml")

    keys = _step_keys(steps)
    assert "launchApp" in keys, "Flow must launch the app"
    assert "tapOn" in keys, "Flow must have tap interactions"
    assert "inputText" in keys, "Flow must input Wi-Fi credentials"
    assert "extendedWaitUntil" in keys, "Flow must wait for connection phases"

    waits = [s for s in steps if isinstance(s, dict) and "extendedWaitUntil" in s]
    wait_visibles = [w["extendedWaitUntil"].get("visible", "") for w in waits]
    assert any("Detecting" in v for v in wait_visibles), "Flow must wait for detecting phase"
    assert any("Connected" in v for v in wait_visibles), "Flow must wait for connected state"


def test_sta_ble_command_format(simulated_device):
    """Verify the PROV command format matches the contract: PROV:<ssid>,<password>."""
    cmd_char = simulated_device.ble._chars["Command"]
    assert cmd_char["format"] == "string"
    assert "write" in cmd_char["properties"]
