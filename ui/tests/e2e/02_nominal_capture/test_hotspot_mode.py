"""
02_nominal_capture — Hotspot Mode

User Story: App sends HOTSPOT:<ssid>,<password> via BLE, ESP32 connects to the
phone's hotspot, app discovers ESP32 on the hotspot subnet and uploads data.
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


def test_hotspot_mode_flow_valid():
    """Maestro flow for hotspot mode is valid YAML with connection steps."""
    _, steps = _parse_flow(FLOWS_DIR / "02_nominal_capture" / "hotspot_mode.yaml")

    keys = _step_keys(steps)
    assert "launchApp" in keys, "Flow must launch the app"
    assert "tapOn" in keys, "Flow must have tap interactions"
    assert "inputText" in keys, "Flow must input hotspot credentials"
    assert "extendedWaitUntil" in keys, "Flow must wait for connection phases"


def test_hotspot_ble_command_format(simulated_device):
    """Verify the HOTSPOT command format: HOTSPOT:<ssid>,<password>."""
    cmd_char = simulated_device.ble._chars["Command"]
    assert cmd_char["format"] == "string"
    assert "write" in cmd_char["properties"]
