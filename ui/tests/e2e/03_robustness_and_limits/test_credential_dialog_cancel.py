"""
03_robustness_and_limits — Credential Dialog Cancel

User Story: When the user opens the Wi-Fi credentials dialog and taps Cancel,
the dialog dismisses without initiating a connection. The app remains in the
Disconnected state.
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


def test_credential_dialog_cancel_flow_valid():
    """Maestro flow for cancelling credentials dialog is valid YAML."""
    _, steps = _parse_flow(FLOWS_DIR / "03_robustness_and_limits" / "credential_dialog_cancel.yaml")

    keys = _step_keys(steps)
    assert "launchApp" in keys, "Flow must launch the app"
    assert "tapOn" in keys, "Flow must tap Connect and Cancel"
    assert "extendedWaitUntil" in keys, "Flow must wait for dialog"

    waits = [s for s in steps if isinstance(s, dict) and "extendedWaitUntil" in s]
    wait_visibles = [w["extendedWaitUntil"].get("visible", "") for w in waits]
    assert any("credentials" in v.lower() for v in wait_visibles), "Flow must wait for credentials dialog"
