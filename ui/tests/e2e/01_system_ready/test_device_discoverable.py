"""
01_system_ready — BLE/Wi-Fi Connectivity

User Story: When the device is powered and advertising over BLE, the app launches
and presents the Settings screen with the device discoverable. The HTTP contract
is served and the BLE GATT profile is valid.
"""

from pathlib import Path

import httpx
import pytest
import yaml


FLOWS_DIR = Path(__file__).parent.parent / "flows"


def test_http_health_endpoint(simulated_device):
    """Prism mock serves GET /health -> {status: ok} per openapi.yaml."""
    resp = httpx.get(f"{simulated_device.http_base_url}/health", timeout=5.0)
    assert resp.status_code == 200
    body = resp.json()
    assert body.get("status") == "ok"


def test_http_status_endpoint_schema(simulated_device):
    """Prism mock serves GET /status with required DeviceStatus fields (mode, storage_free)."""
    resp = httpx.get(f"{simulated_device.http_base_url}/status", timeout=5.0)
    assert resp.status_code == 200
    body = resp.json()
    assert "mode" in body
    assert "storage_free" in body
    assert body["mode"] in ("STA", "AP", "HOTSPOT", "IDLE")


def test_http_upload_endpoint_exists(simulated_device):
    """Prism mock serves POST /upload (contract path exists)."""
    resp = httpx.post(
        f"{simulated_device.http_base_url}/upload",
        content=b"test",
        headers={"Content-Type": "application/octet-stream"},
        timeout=5.0,
    )
    assert resp.status_code < 500


def test_ble_gatt_profile_valid(simulated_device):
    """BLE mock loaded and validated gatt-profile.yaml against gatt-schema.json."""
    ble = simulated_device.ble
    assert ble.device_name == "baby"
    assert len(ble.profile["services"]) >= 2

    service_names = [s["name"] for s in ble.profile["services"]]
    assert "Device Information" in service_names
    assert "Baby Control" in service_names

    baby_control = next(s for s in ble.profile["services"] if s["name"] == "Baby Control")
    char_names = [c["name"] for c in baby_control["characteristics"]]
    assert "Command" in char_names
    assert "Status" in char_names

    command_char = next(c for c in baby_control["characteristics"] if c["name"] == "Command")
    assert command_char["uuid"] == "a1b2c3d4-1234-5678-9abc-def012345679"
    assert "write" in command_char["properties"]
    assert command_char["format"] == "string"

    status_char = next(c for c in baby_control["characteristics"] if c["name"] == "Status")
    assert status_char["uuid"] == "a1b2c3d4-1234-5678-9abc-def01234567a"
    assert "notify" in status_char["properties"]
    assert status_char["format"] == "string"


def _parse_flow(flow_path: Path) -> tuple[str, list]:
    """Parse a Maestro flow YAML, returning (header, steps)."""
    assert flow_path.exists(), f"Flow not found: {flow_path}"
    with open(flow_path) as f:
        content = f.read()
    parts = content.split("---")
    assert len(parts) >= 2, "Flow must have appId header and steps separated by ---"
    header = parts[0].strip()
    assert "appId:" in header, "Flow must define appId"
    steps = yaml.safe_load("---".join(parts[1:]))
    assert isinstance(steps, list), "Flow steps must be a list"
    assert len(steps) >= 1, "Flow must have at least one step"
    return header, steps


def _step_keys(steps: list) -> list[str]:
    """Extract all step types from a Maestro flow (handles bare strings and dicts)."""
    keys = []
    for step in steps:
        if isinstance(step, str):
            keys.append(step)
        elif isinstance(step, dict):
            keys.extend(step.keys())
    return keys


def test_device_discoverable_flow_valid():
    """Maestro flow for device discoverable is valid YAML with required fields."""
    _, steps = _parse_flow(FLOWS_DIR / "01_system_ready" / "device_discoverable.yaml")

    keys = _step_keys(steps)
    assert "launchApp" in keys, "Flow must launch the app"

    assertions = [s for s in steps if isinstance(s, dict) and "assertVisible" in s]
    assert len(assertions) >= 1, "Flow must have at least one assertVisible"
