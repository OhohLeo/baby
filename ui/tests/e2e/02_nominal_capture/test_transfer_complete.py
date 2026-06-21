"""
02_nominal_capture — Transfer Complete / Disconnect

User Story: After a successful connection, the user taps Disconnect. The app
sends TRANSFER_COMPLETE via BLE, unbinds the network, and the UI returns to
the Disconnected state.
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


def test_disconnect_flow_valid():
    """Maestro flow for disconnect is valid YAML with disconnect steps."""
    _, steps = _parse_flow(FLOWS_DIR / "02_nominal_capture" / "transfer_complete.yaml")

    keys = _step_keys(steps)
    assert "launchApp" in keys, "Flow must launch the app"
    assert "tapOn" in keys, "Flow must tap Disconnect"
    assert "extendedWaitUntil" in keys, "Flow must wait for disconnected state"

    waits = [s for s in steps if isinstance(s, dict) and "extendedWaitUntil" in s]
    wait_visibles = [w["extendedWaitUntil"].get("visible", "") for w in waits]
    assert any("Disconnected" in v for v in wait_visibles), "Flow must wait for disconnected state"


def test_transfer_complete_command_format(simulated_device):
    """Verify the TRANSFER_COMPLETE command is a valid string write."""
    cmd_char = simulated_device.ble._chars["Command"]
    assert cmd_char["format"] == "string"
    assert "write" in cmd_char["properties"]
