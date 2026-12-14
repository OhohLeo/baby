# Waveshare POC wiring

This target is selected with `./build.sh --platform poc`. Add `--deploy` to
flash. The Waveshare POC defaults to OV5640; for an OV3660 module use
`./build.sh --platform poc --camera OV3660 --deploy`. The board wiring below
is shared by both sensors. The existing Freenove target remains
the Dev platform (`./build.sh --platform dev`).

Use the Waveshare native USB-C port for the POC serial monitor. The firmware
routes `Serial` to USB Serial/JTAG because GPIO43 and GPIO44 are shared by
UART0 and the SD card's CMD/D0 lines. Dev keeps its existing UART console.

## EYESPI breakout and button / RGB LED

Connect the Adafruit EYESPI breakout to the Waveshare LCD 18-pin FPC connector
using the EYESPI 18-pin 100 mm cable. The pin mapping below assumes the cable
connects pin 1 to pin 1; verify continuity while unpowered before connecting
the LED or button. Do not connect an LCD while using this connector for the
button and LED.

The breakout is a passive FPC adapter. Its labels describe the display-side
signals; here, MISO/MOSI/SCK are repurposed as ordinary GPIO outputs. The
Waveshare FPC mapping is:

| EYESPI breakout label | Waveshare FPC signal | ESP32-S3 GPIO | POC use |
| --- | --- | ---: | --- |
| MISO | LCD_MISO / QSPI_D1 | 2 | KY-016 red input |
| MOSI | LCD_MOSI / QSPI_D0 | 1 | KY-016 blue input |
| SCK | LCD_SCK / QSPI_SCK | 5 | KY-016 green input |
| TCS | LCD_CS / QSPI_CS | 6 | Shutter button input |
| DC | LCD_DC / QSPI_D2 | 3 | Shutter button return, held LOW |
| GND | GND | — | KY-016 common pin (see polarity note) |
| RST | LCD_RST | — (CH32V003 expander EXIO1) | Unused: not an ESP32 GPIO |

Connect the KY-016 FZ0455 RGB module as follows:

- Module R → breakout MISO (GPIO2)
- Module G → breakout SCK (GPIO5)
- Module B → breakout MOSI (GPIO1)
- Module common pin / `-` → breakout GND
- Polarity (bench 2026-12-14): the fitted module behaves as **common anode**
  (blue rendered yellow, LOW-held sleep pins lit white), so the `poc` envs
  build with `-DRGB_LED_COMMON_ANODE`. Re-check this flag if the module or
  its cable is replaced.
- Shutter switch between breakout TCS (GPIO6) and DC (GPIO3)

The firmware uses PWM on the three LED GPIOs. GPIO6 is the active-low shutter
input with the ESP32-S3 internal pull-up. GPIO3 is configured LOW as the other
button contact and held through deep sleep, so pressing TCS to DC pulls GPIO6
low and wakes the camera. Both pins are RTC-capable and do not conflict with
the OV5640, SD_MMC, or I2C pins. GPIO3 is also an ESP32-S3 strapping pin; avoid
holding the shutter while powering on or resetting the board, since that can
affect strap/JTAG configuration. Verify the LED module pin labels against its
documentation before powering it; do not apply 5 V to any EYESPI signal.

Unused breakout signals include RST, Lite, and Vin. RST lands on the
Waveshare's LCD_RST, which is driven by the on-board I/O expander, not the
ESP32-S3, so a switch wired there is never seen by the firmware. In particular, Lite is
the display backlight control and is not a general-purpose GPIO; Vin is a
power input, not a signal output.

### Reversed cable (breakout pin n → Waveshare pin 19−n)

With the wrong FPC cable type (A-A vs A-B for these two connectors) the
pin order is mirrored. Symptoms: breakout Vin and GND read 0 V / open, while
SDCS reads 3.3 V (GPIO6's pull-up) and BUSY is continuous with the Waveshare
GND. Either swap the cable for the other type, or keep it and wire to these
breakout labels instead — the firmware is unchanged:

| EYESPI breakout label | Waveshare FPC pin / signal | ESP32-S3 GPIO | POC use |
| --- | --- | ---: | --- |
| SCL | 6 / LCD_MISO | 2 | KY-016 red input |
| SDA | 5 / LCD_MOSI | 1 | KY-016 blue input |
| INT | 4 / LCD_SCK | 5 | KY-016 green input |
| SDCS | 9 / LCD_CS | 6 | Shutter button input |
| TSCS | 7 / LCD_DC | 3 | Shutter button return, held LOW |
| BUSY | 3 / GND | — | KY-016 common cathode |
| GPIO2 | 1 / 3V3 | — | 3.3 V (unused) |

Do not use the breakout's MISO/MOSI labels with this cable: they land on
TP_SCL/TP_SDA, the camera/RTC I2C bus (GPIO7/GPIO8).

## PCF85063A RTC on I2C

The PCF85063A remains on the Waveshare I2C bus, shared with the OV5640 camera
control interface:

- Waveshare GPIO8 / SDA → PCF85063A SDA
- Waveshare GPIO7 / SCL → PCF85063A SCL
- Waveshare 3V3 → RTC VCC; common GND
- PCF85063A address: `0x51`

The firmware uses 400 kHz. Keep all SDA/SCL pull-ups at 3.3 V. Immediately
before a capture attempt it reads the clock and logs an ISO-8601 local date
and time (`[RTC] capture time ...`). It rejects the value if the oscillator
integrity flag is set. Photo filenames remain `photo_NNNNNN.jpg`; the RTC must
be set using a service tool before use. No timezone or clock-setting protocol
is added here.

## Board pin audit

- OV5640: XCLK38, PCLK41, VSYNC17, HREF18, D0..D7 = 45,47,48,46,42,40,39,21
- SD_MMC 1-bit: CLK16, CMD43, D0=44; CS/D3 is EXIO2 on the CH32V003 I/O expander
  (I2C 0x24), pulled low at power-on and driven high at boot by
  `pocHardware::releaseSdD3()` — without it the card latches SPI mode (0x107)
- I2C shared with RTC/camera control: SCL7, SDA8
- RGB: R=GPIO2, G=GPIO5, B=GPIO1
- Button / EXT1 wake: GPIO6 (TCS sense), GPIO3 (DC return held LOW)

## Examples

- [`examples/Freenove_ESP32_S3_WROOM_Board`](examples/Freenove_ESP32_S3_WROOM_Board)
  — Dev camera/SD reference sketches.
- [`examples/Esp32-CamWebsocket`](examples/Esp32-CamWebsocket) — camera capture
  and streaming reference; useful for bring-up diagnostics, not a POC pin map.
