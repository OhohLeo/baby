"""Debug-only build knob: `NO_SLEEP=1` keeps the board awake.

Wired in from platformio.ini's [base] as `extra_scripts = pre:...`, so it
applies to every env and every entry point that builds this project —
build.sh, deploy.sh (which runs its own `pio run --target upload`), test.sh
and a bare `pio run`. Doing it here rather than exporting
PLATFORMIO_BUILD_FLAGS from build.sh means deploy.sh needs no plumbing and
there is no way to accidentally clobber ${base.build_flags}.

Sets -DBABY_NO_SLEEP=1; see include/Config.h (cfg::SLEEP_DISABLED) for what
that actually suppresses. The define is deliberately NOT named NO_SLEEP like
the environment variable: ESP-IDF's ROM header esp32s3/rom/rtc.h already uses
NO_SLEEP as an enumerator in its wakeup-reason enum, and defining it as a
macro breaks the framework build ("expected identifier before numeric
constant").
"""

import os

Import("env")  # noqa: F821 - injected by PlatformIO

_FALSEY = ("", "0", "false", "no", "off")


def _enabled(raw):
    return raw.strip().lower() not in _FALSEY


if _enabled(os.environ.get("NO_SLEEP", "")):
    env.Append(CPPDEFINES=[("BABY_NO_SLEEP", 1)])  # noqa: F821
    # Loud on purpose: a debug firmware that never sleeps must not be mistaken
    # for a production one weeks later.
    print("")
    print("=" * 72)
    print("  NO_SLEEP=1 -- DEBUG BUILD: idle timeout, BLE advertising window")
    print("  and Wi-Fi surface idle timeout are DISABLED. The device will not")
    print("  sleep on its own and will not drop Wi-Fi. Do not ship this.")
    print("=" * 72)
    print("")
