"""Opt-in build knob: `USB_MSC=1` shares the SD card over USB Mass Storage.

Wired in from platformio.ini's [base] as `extra_scripts = pre:...`, so it
applies to every env and every entry point that builds this project — build.sh,
deploy.sh (which delegates to build.sh --deploy), test.sh and a bare
`pio run`. Same reasoning as no_sleep_flag.py: doing it here rather than
exporting PLATFORMIO_BUILD_FLAGS means deploy.sh needs no plumbing and there is
no way to accidentally clobber ${base.build_flags}.

Unset (the default) this is a no-op, which is the point. TinyUSB device classes
need the USB-OTG stack, but the board definition esp32-s3-devkitc-1.json pins
-DARDUINO_USB_MODE=1 (USB-Serial-JTAG). So the default realhw / realhw_ov3660 /
wokwi builds stay exactly as they were, and you opt in with
`USB_MSC=1 ./build.sh --deploy`.

On the Dev bench, `Serial` is deliberately LEFT ON UART0
(ARDUINO_USB_CDC_ON_BOOT stays 0). This bench reaches the board through a
CH343 USB-UART bridge (1a86:55d3 →
/dev/ttyACM0), not through the S3's native port, so binding Serial to the native
USB CDC silently moved every app log line onto a connector nothing was plugged
into — the bridge still showed ESP-IDF's own UART0 logging, which makes the
failure look like a partial hang rather than a redirect. Bench-verified.

Keeping the console on UART0 also means: log.sh, build.sh port detection, the
BLE_WINDOW / USB_MSC_ON bench hooks and every serial-assertion E2E test keep
working unchanged; flashing keeps going over the bridge, so there is no
BOOT+RESET recovery dance; and the native port is left as a clean MSC-only
device, which is what lets the E2E suite hold the console while the host has the
drive mounted.

The Waveshare POC routes `Serial` to its native USB port because UART0's
GPIO43/44 are also SD_CMD/D0. USB_MSC builds keep CDC enabled by default on
POC. Set USB_MSC_CDC=1 on any other board whose only connection is native USB.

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
    env.Append(BUILD_UNFLAGS=["-DARDUINO_USB_CDC_ON_BOOT=1"])  # noqa: F821
    existing = env.get("CPPDEFINES")  # noqa: F821 - absent at `pre:` time today
    if existing:
        env.Replace(CPPDEFINES=[d for d in existing if not _is_usb_mode(d)])  # noqa: F821
    poc_target = env.subst("$PIOENV") == "poc"  # noqa: F821
    cdc_on_boot = 1 if poc_target or _enabled(os.environ.get("USB_MSC_CDC", "")) else 0
    env.Append(  # noqa: F821
        CPPDEFINES=[
            ("ARDUINO_USB_MODE", 0),
            ("ARDUINO_USB_CDC_ON_BOOT", cdc_on_boot),
            ("ENABLE_USB_MSC", 1),
        ]
    )
    # Loud on purpose: this firmware drives a USB peripheral no other build
    # touches, and where the console lives is the first thing anyone debugging
    # it needs to know.
    print("")
    print("=" * 72)
    print("  USB_MSC=1 -- USB-OTG BUILD: the SD card is shared with the host as")
    print("  a mass-storage device over the board's NATIVE USB port (D+/D- on")
    print("  GPIO 19/20). A UART-bridge port cannot enumerate a device class.")
    if cdc_on_boot:
        print("")
        print("  USB_MSC_CDC=1 -- Serial is TinyUSB CDC on that same native")
        print("  port, NOT UART0. If flashing stalls, hold BOOT and tap RESET.")
    else:
        print("")
        print("  Serial stays on UART0 (the USB-UART bridge), so logs, the")
        print("  bench hooks and flashing are unchanged. Set USB_MSC_CDC=1 if")
        print("  the native port is the board's only connection.")
    print("=" * 72)
    print("")
