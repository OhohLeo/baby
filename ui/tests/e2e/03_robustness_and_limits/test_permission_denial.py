"""
03_robustness_and_limits — Permission Denial

User Story: When BLE/location permissions are denied, the app shows a recoverable
PermissionBanner with "Grant" and "Open Settings" actions. The app does not crash
and remains usable.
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


def test_permission_banner_flow_valid():
    """Maestro flow for permission denial is valid YAML with banner assertions."""
    _, steps = _parse_flow(FLOWS_DIR / "03_robustness_and_limits" / "permission_denial.yaml")

    keys = _step_keys(steps)
    assert "launchApp" in keys, "Flow must launch the app"
    assert "assertVisible" in keys, "Flow must assert permission banner visible"

    assertions = [s for s in steps if isinstance(s, dict) and ("assertVisible" in s or "extendedWaitUntil" in s)]
    assert len(assertions) >= 3, "Flow must assert banner text and action buttons"
