"""
Wi-Fi / HTTP simulation via Prism.

Spins up a local mock HTTP server **directly from** ``contracts/http/openapi.yaml``.
Endpoints, schemas, examples and status codes are read from the OpenAPI document at
runtime — this module never hardcodes a path, schema, or response. Adding a new
endpoint to the contract makes it available here automatically.

Prism is an external CLI (``@stoplight/prism-cli``). It is invoked via ``npx`` from
the ``contracts/`` workspace by default, so no global install is required; set
``PRISM_BIN`` to point at a different binary if you have one on PATH.
"""

from __future__ import annotations

import os
import shutil
import signal
import socket
import subprocess
import time
from pathlib import Path
from typing import Optional

import httpx


def _free_port() -> int:
    """Ask the OS for an unused TCP port and return it."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class WifiMock:
    """
    Contract-driven HTTP mock backed by Prism.

    Usage::

        mock = WifiMock(openapi_path)
        mock.start()
        mock.wait_ready()
        ...                 # app/tests hit mock.base_url
        mock.stop()         # idempotent
    """

    def __init__(
        self,
        openapi_path: Path,
        host: str = "127.0.0.1",
        port: Optional[int] = None,
        contracts_dir: Optional[Path] = None,
        external_url: Optional[str] = None,
    ) -> None:
        self.openapi_path = Path(openapi_path).resolve()
        if not self.openapi_path.exists():
            raise FileNotFoundError(f"OpenAPI contract not found: {self.openapi_path}")
        self.host = host
        self.port = port or _free_port()
        # Run npx from the contracts workspace so the local prism-cli devDependency resolves.
        self.contracts_dir = (
            Path(contracts_dir).resolve()
            if contracts_dir
            else self.openapi_path.parent.parent
        )
        # External mode: target a Prism started elsewhere (e.g. a docker-compose service)
        # instead of spawning one. start()/stop() become no-ops; wait_ready() still polls.
        self.external_url = external_url.rstrip("/") if external_url else None
        self._proc: Optional[subprocess.Popen] = None

    @property
    def base_url(self) -> str:
        if self.external_url:
            return self.external_url
        return f"http://{self.host}:{self.port}"

    def _command(self) -> list[str]:
        """Resolve the Prism invocation: explicit bin, PATH, or npx fallback."""
        prism_bin = os.environ.get("PRISM_BIN")
        if prism_bin:
            base = [prism_bin]
        elif shutil.which("prism"):
            base = ["prism"]
        else:
            base = ["npx", "--yes", "@stoplight/prism-cli"]
        return [
            *base,
            "mock",
            str(self.openapi_path),
            "--host",
            self.host,
            "--port",
            str(self.port),
        ]

    def start(self) -> "WifiMock":
        if self.external_url is not None:  # nothing to spawn — Prism runs elsewhere
            return self
        if self._proc is not None:
            return self
        self._proc = subprocess.Popen(
            self._command(),
            cwd=str(self.contracts_dir),
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            # New process group so we can signal the whole npx → prism tree on teardown.
            start_new_session=True,
        )
        return self

    def wait_ready(self, timeout_s: float = 30.0, interval_s: float = 0.25) -> "WifiMock":
        """
        Poll ``GET /health`` until Prism answers. Never sleeps blindly.

        The contract defines ``/health -> {"status": "ok"}``, so a 2xx here proves the
        mock is serving the OpenAPI document.
        """
        deadline = time.monotonic() + timeout_s
        last_err: Optional[Exception] = None
        url = f"{self.base_url}/health"
        while time.monotonic() < deadline:
            if self._proc is not None and self._proc.poll() is not None:
                raise RuntimeError(
                    f"Prism exited early (code {self._proc.returncode}):\n{self._drain()}"
                )
            try:
                resp = httpx.get(url, timeout=2.0)
                if resp.status_code < 500:
                    return self
            except httpx.HTTPError as exc:  # not up yet
                last_err = exc
            time.sleep(interval_s)
        raise TimeoutError(
            f"Prism not ready at {url} after {timeout_s}s (last error: {last_err})"
        )

    def _drain(self) -> str:
        if self._proc and self._proc.stdout:
            try:
                return self._proc.stdout.read() or ""
            except Exception:
                return ""
        return ""

    def stop(self) -> None:
        """Terminate the Prism process group. Idempotent."""
        if self._proc is None:
            return
        if self._proc.poll() is None:
            try:
                os.killpg(os.getpgid(self._proc.pid), signal.SIGTERM)
            except (ProcessLookupError, PermissionError):
                self._proc.terminate()
            try:
                self._proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(os.getpgid(self._proc.pid), signal.SIGKILL)
                except (ProcessLookupError, PermissionError):
                    self._proc.kill()
        self._proc = None

    def __enter__(self) -> "WifiMock":
        return self.start().wait_ready()

    def __exit__(self, *exc) -> None:
        self.stop()
