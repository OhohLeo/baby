"""
Shared fixtures for the USB Mass Storage (SD-card sharing) E2E witnesses.

These talk to a real ESP32-S3 over its USB serial console. They cannot run under
the Wokwi simulator (no USB device model) and they cannot run against a default
build (USB MSC is compiled out unless `USB_MSC=1` was set at build time), so
every test here is tagged `usb_msc` and every fixture skips — never fails — when
the bench cannot satisfy it. Three independent gates:

  1. A serial device must be present (`/dev/ttyACM*` / `/dev/ttyUSB*`).
  2. The firmware on it must be a USB_MSC build, proved by the boot banner
     `usbMsc::begin()` emits. Detecting the build rather than assuming it is
     what keeps this suite honest when someone reflashes a default firmware and
     forgets — the tests skip with a precise reason instead of failing on a
     board that was never asked to do this.
  3. A USB host must actually be attached to the board's NATIVE port. This is a
     separate cable from the serial console on most benches: this one reaches
     the board through a CH343 USB-UART bridge (1a86:55d3), which cannot carry
     a USB device class at all. Without the native cable the firmware correctly
     never takes the card — the fail-safe direction — so the gate proves host
     presence by asking for the handover and watching for it.

The `usb_msc` marker itself is registered in `conftest.py` — do not duplicate it
here (same convention as `bleak_conftest.py`).
"""

import glob
import re
import threading
import time
from typing import List, Optional

import pytest

try:
    import serial as pyserial
except ImportError:  # pragma: no cover - pyserial is optional in sim-only CI
    pyserial = None  # type: ignore[assignment]

SERIAL_BAUD = 115200
# ROM + app boot before loop() starts draining Serial. Matches the value the
# bleak bench-wake helper uses, for the same reason.
SERIAL_BOOT_DELAY_S = 3.5

# Hot-toggle tokens, handled by handleSerialBenchWake() in src/main.cpp on the
# same line-oriented channel as BLE_WINDOW.
TOKEN_MSC_ON = b"USB_MSC_ON\n"
TOKEN_MSC_OFF = b"USB_MSC_OFF\n"

# Firmware log fragments. Deliberately ASCII-only substrings: the logger emits
# UTF-8 JSON and several of these lines contain an em dash, which is not worth
# matching across encodings.
LOG_MSC_BANNER = "USB MSC initialised"
LOG_MSC_ACQUIRE = "MSC acquire"
LOG_MSC_ACTIVE = "MSC active"
LOG_MSC_RELEASE = "MSC release"
LOG_MSC_RETURNED = "SD card returned to camera"
LOG_SD_UNMOUNTED = "SD card unmounted"
LOG_SD_SUSPENDED = "SD access suspended"
LOG_SD_RESUMED = "SD access resumed"
LOG_SHARING_ENABLED = "MSC sharing enabled"
LOG_SHARING_DISABLED = "MSC sharing disabled"
LOG_CAPTURE_REFUSED = "CAPTURE refused"

# A handover drains the camera, flushes the logger and re-probes the card, so it
# is not instantaneous; 20 s covers a worst-case in-flight capture drain.
HANDOVER_TIMEOUT_S = 20.0
BOOT_BANNER_TIMEOUT_S = 15.0
# Host-presence probe. Generous enough that a slow first handover (camera drain +
# logger flush + card re-probe) is not mistaken for an absent host.
HOST_PROBE_TIMEOUT_S = 12.0


def find_serial_port() -> Optional[str]:
    """First ESP32-S3 serial port on the bench, or None."""
    ports = sorted(glob.glob("/dev/ttyACM*") + glob.glob("/dev/ttyUSB*"))
    return ports[0] if ports else None


class SerialConsole:
    """Line-oriented reader/writer over the device's USB serial console.

    A background thread drains the port continuously. Draining matters: the
    firmware logs steadily, and a test that only read around its own assertions
    would let the OS buffer overflow and silently lose the very transition it is
    waiting for.

    `wait_for()` is cursor-based over the accumulated line list, so a line that
    arrived before the call is still matched — a handover can complete inside a
    single loop() iteration, well before the test gets around to looking.
    """

    def __init__(self, port: str) -> None:
        self._port = port
        self._serial: Optional["pyserial.Serial"] = None
        self._lines: List[str] = []
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._reader: Optional[threading.Thread] = None

    def open(self, reset: bool = True) -> None:
        self._serial = pyserial.Serial(self._port, SERIAL_BAUD, timeout=0.2)
        if reset:
            # Classic ESP32 auto-reset: EN follows RTS, DTR released so the chip
            # reboots into the app rather than the ROM bootloader.
            self._serial.dtr = False
            self._serial.rts = True
            time.sleep(0.1)
            self._serial.rts = False
        self._reader = threading.Thread(target=self._drain, daemon=True)
        self._reader.start()
        if reset:
            time.sleep(SERIAL_BOOT_DELAY_S)

    def _drain(self) -> None:
        buf = b""
        while not self._stop.is_set():
            try:
                chunk = self._serial.read(256)
            except Exception:  # port yanked mid-run; stop quietly
                return
            if not chunk:
                continue
            buf += chunk
            while b"\n" in buf:
                raw, buf = buf.split(b"\n", 1)
                line = raw.decode("utf-8", errors="replace").strip()
                if line:
                    with self._lock:
                        self._lines.append(line)

    def close(self) -> None:
        self._stop.set()
        if self._reader is not None:
            self._reader.join(timeout=2)
        if self._serial is not None:
            self._serial.close()

    @property
    def lines(self) -> List[str]:
        with self._lock:
            return list(self._lines)

    @property
    def log(self) -> str:
        return "\n".join(self.lines)

    def mark(self) -> int:
        """Cursor into the log, so a later wait_for() ignores earlier history."""
        with self._lock:
            return len(self._lines)

    def send(self, token: bytes) -> None:
        self._serial.write(token)
        self._serial.flush()

    def wait_for(
        self, fragment: str, timeout: float = HANDOVER_TIMEOUT_S, since: int = 0
    ) -> str:
        """Block until a log line at or after `since` contains `fragment`."""
        deadline = time.time() + timeout
        while time.time() < deadline:
            for line in self.lines[since:]:
                if fragment in line:
                    return line
            time.sleep(0.05)
        pytest.fail(
            f"'{fragment}' not seen within {timeout}s.\n"
            f"--- serial log from cursor {since} ---\n"
            + "\n".join(self.lines[since:][-40:])
        )

    def index_of(self, fragment: str, since: int = 0) -> int:
        """Position of the first line at/after `since` containing `fragment`."""
        for offset, line in enumerate(self.lines[since:]):
            if fragment in line:
                return since + offset
        pytest.fail(f"'{fragment}' never appeared in the serial log")

    def saw(self, fragment: str, since: int = 0) -> bool:
        return any(fragment in line for line in self.lines[since:])


@pytest.fixture
def usb_msc_console():
    """Serial console to a board running a USB_MSC build.

    Skips (never fails) when the bench cannot provide one: no pyserial, no
    device attached, port busy, or a firmware without USB MSC compiled in.
    """
    if pyserial is None:
        pytest.skip("pyserial not installed — install with: pip install pyserial")

    port = find_serial_port()
    if port is None:
        pytest.skip(
            "No ESP32-S3 serial device detected (no /dev/ttyACM* or /dev/ttyUSB*) "
            "— connect the board to run the USB MSC witnesses."
        )

    console = SerialConsole(port)
    try:
        console.open(reset=True)
    except Exception as exc:  # busy port, permissions, unplugged mid-run
        pytest.skip(f"Could not open {port}: {exc}")

    # Gate 2: prove this is a USB_MSC build before asserting anything about it.
    deadline = time.time() + BOOT_BANNER_TIMEOUT_S
    while time.time() < deadline:
        if console.saw(LOG_MSC_BANNER):
            break
        time.sleep(0.1)
    else:
        log_tail = "\n".join(console.lines[-20:])
        console.close()
        pytest.skip(
            f"No '{LOG_MSC_BANNER}' banner on {port} within {BOOT_BANNER_TIMEOUT_S}s "
            "— the attached firmware was not built with USB_MSC=1. "
            "Reflash with: USB_MSC=1 ./build.sh --deploy\n"
            f"--- last serial lines ---\n{log_tail}"
        )

    # Gate 3: a USB host must be attached to the NATIVE port. Ask for the
    # handover and watch for it; no host means the firmware correctly declines
    # to take the card, which is indistinguishable here from a failed acquire —
    # and either way this suite cannot run, so the message names both.
    probe_mark = console.mark()
    console.send(TOKEN_MSC_ON)
    deadline = time.time() + HOST_PROBE_TIMEOUT_S
    while time.time() < deadline:
        if console.saw(LOG_MSC_ACTIVE, since=probe_mark):
            break
        time.sleep(0.1)
    else:
        log_tail = "\n".join(console.lines[probe_mark:][-20:])
        console.close()
        pytest.skip(
            f"No '{LOG_MSC_ACTIVE}' within {HOST_PROBE_TIMEOUT_S}s of USB_MSC_ON "
            f"on {port}. Either no USB host is attached to the board's NATIVE "
            "port (D+/D- on GPIO 19/20 — a USB-UART bridge port cannot carry a "
            "device class, so this usually means the second cable is missing), "
            "or the card handover failed.\n"
            f"--- serial log since the probe ---\n{log_tail}"
        )

    try:
        yield console
    finally:
        # Always hand the card back, so a failed test does not leave the bench
        # board with its SD locked to the host for the next test.
        try:
            console.send(TOKEN_MSC_OFF)
            time.sleep(1.0)
        except Exception:
            pass
        console.close()
