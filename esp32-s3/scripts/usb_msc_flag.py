"""Opt-in build knob: `USB_MSC=1` shares the SD card over USB Mass Storage.

Wired in from platformio.ini's [base] as `extra_scripts = pre:...`, so it
applies to every env and every entry point that builds this project — build.sh,
deploy.sh (which runs its own `pio run --target upload`), test.sh and a bare
`pio run`. Same reasoning as no_sleep_flag.py: doing it here rather than
exporting PLATFORMIO_BUILD_FLAGS means deploy.sh needs no plumbing and there is
no way to accidentally clobber ${base.build_flags}.

Unset (the default) this is a no-op, which is the point. TinyUSB device classes
need the USB-OTG stack, but the board definition esp32-s3-devkitc-1.json pins
-DARDUINO_USB_MODE=1 (USB-Serial-JTAG). Flipping it re-binds `Serial` from HWCDC
to USBCDC, which changes how log.sh, deploy.sh port detection, the BLE_WINDOW
serial bench hook and every serial-assertion E2E test reach the device. So the
default realhw / realhw_ov3660 / wokwi builds stay exactly as they were, and you
opt in with `USB_MSC=1 ./build.sh --deploy`.

Removing the board's -DARDUINO_USB_MODE=1 goes through BUILD_UNFLAGS, the same
mechanism platformio.ini already uses for ARDUINO_RUNNING_CORE. A `pre:` script
runs BEFORE the platform builder merges the board manifest, so CPPDEFINES does
not exist yet at this point and cannot be filtered here — the CPPDEFINES sweep
below is only a no-op guard for the day that ordering changes. The real safety
net is lib/USBMscManager/USBMscManager.h, which #errors if ARDUINO_USB_MODE is
still 1 by the time it is compiled, rather than silently building a firmware
where MSC never enumerates.
"""

import os

Import("env")  # noqa: F821 - injected by PlatformIO

_FALSEY = ("", "0", "false", "no", "off")


def _enabled(raw):
    return raw.strip().lower() not in _FALSEY


def _is_usb_mode(define):
    """True for the board's -DARDUINO_USB_MODE=1, in either tuple or str form."""
    if isinstance(define, (list, tuple)):
        return define and str(define[0]) == "ARDUINO_USB_MODE"
    return str(define).split("=", 1)[0] == "ARDUINO_USB_MODE"


if _enabled(os.environ.get("USB_MSC", "")):
    env.Append(BUILD_UNFLAGS=["-DARDUINO_USB_MODE=1"])  # noqa: F821
    existing = env.get("CPPDEFINES")  # noqa: F821 - absent at `pre:` time today
    if existing:
        env.Replace(CPPDEFINES=[d for d in existing if not _is_usb_mode(d)])  # noqa: F821
    env.Append(  # noqa: F821
        CPPDEFINES=[
            ("ARDUINO_USB_MODE", 0),
            ("ARDUINO_USB_CDC_ON_BOOT", 1),
            ("ENABLE_USB_MSC", 1),
        ]
    )
    # Loud on purpose: this firmware talks to the host over a different USB
    # peripheral than every other build, and that surprises people at 2am.
    print("")
    print("=" * 72)
    print("  USB_MSC=1 -- USB-OTG BUILD: the SD card is shared with the host as")
    print("  a mass-storage device while plugged in. Serial is now TinyUSB CDC,")
    print("  not USB-Serial-JTAG; if flashing stalls, hold BOOT and tap RESET.")
    print("=" * 72)
    print("")
