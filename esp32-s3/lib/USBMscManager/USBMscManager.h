#ifndef USB_MSC_MANAGER_H
#define USB_MSC_MANAGER_H

#include <cstdint>

// USB Mass Storage sharing of the SD card with a host OS (Windows/Linux/Android).
//
// Built only when USB_MSC=1 is set at build time (scripts/usb_msc_flag.py defines
// ENABLE_USB_MSC). With the flag unset every hardware entry point below is a
// no-op returning false, so src/ needs no #ifdef of its own — same shape as the
// CameraHandler mock/real split.
//
// TinyUSB device classes need the USB-OTG stack, but the board JSON pins
// -DARDUINO_USB_MODE=1 (USB-Serial-JTAG). The build script unflags it; this
// guard is the safety net if that ever fails to apply, so a broken build stops
// here instead of shipping a firmware where MSC silently never enumerates.
#if defined(ENABLE_USB_MSC) && (!defined(ARDUINO_USB_MODE) || ARDUINO_USB_MODE != 0)
#error "ENABLE_USB_MSC requires ARDUINO_USB_MODE=0 — see esp32-s3/scripts/usb_msc_flag.py"
#endif

namespace usbMsc {

// Who owns the SD card right now. The card is a single-owner resource: raw MSC
// sector access and a mounted FAT VFS cannot coexist, because the VFS caches FAT
// and directory sectors and a host write behind its back corrupts the volume.
enum class Owner : uint8_t { Sd, Msc };

// One-shot init from setup(). Allocates the DMA bounce buffer, registers the MSC
// interface descriptor and starts the USB stack. MUST run before the descriptor
// is frozen: tinyusb_enable_interface() hard-fails once TinyUSB is initialised,
// so nothing may call USB.begin() ahead of this.
bool begin();

// Loop pump. The ONLY place ownership transitions happen — USB event callbacks
// and the MSC start/stop callback run on the TinyUSB task and merely set
// volatile flags, matching the rule the NimBLE callbacks already follow.
void update();

// Runtime "hot" toggle. Disabling while the cable is plugged in gracefully
// detaches: the host sees a card reader with no card and the drive disappears,
// while the USB device stays enumerated so the CDC serial console survives.
// (On this core the MSC interface itself cannot be removed after USB.begin().)
void setMscAllowed(bool allowed);
void enable();
void disable();
bool isMscAllowed();

// True while a USB host is believed to be attached. Derived from TinyUSB events
// (STARTED/RESUME vs SUSPEND/STOPPED), not from an electrical VBUS sense line —
// the DevKit does not route VBUS to a GPIO. A charge-only cable or a suspended
// host therefore reads as "no host", in which case MSC never activates and the
// camera keeps the card. That is the fail-safe direction.
bool isHostConnected();

// True while USB MSC currently owns the card (media presented to the host).
bool isMscActive();
Owner currentOwner();

// Synchronously return the card to the camera before deep sleep. Cutting power
// while the host holds a mounted volume is the most likely corruption path we
// can actually control.
void prepareForSleep();

// Camera gate, injected as function pointers rather than an extern into src/:
// PlatformIO does not compile src/ into `pio test`, so an extern would fail to
// link every unit-test env (same reasoning as HttpServer's callbacks).
// `pause` must not return until any in-flight capture has finished writing.
using CameraGateFn = void (*)();
void setCameraGateCallbacks(CameraGateFn pause, CameraGateFn resume);

// ---------------------------------------------------------------------------
// Pure policy — compiled unconditionally so it is unit-testable on the wokwi
// env, which never builds the USB hardware path.
// ---------------------------------------------------------------------------

// The whole ownership decision, as a total function of the three inputs.
Owner decideOwner(bool hostPresent, bool allowed, bool sleepPending);

// Maps one MSC callback (lba, offset, bufsize) onto whole-sector reads/writes
// through the bounce buffer. `valid` is false when the request falls outside the
// card or the geometry is nonsense; `byteCount` may be clamped below `bufsize`
// when the request would overflow the bounce buffer, and callers must report the
// clamped count back to TinyUSB.
struct TransferPlan {
    uint32_t startSector;
    uint32_t sectorCount;
    uint32_t byteOffset;  // offset of the payload within the first sector
    uint32_t byteCount;   // payload bytes actually covered by this plan
    bool valid;
};
TransferPlan planTransfer(uint32_t lba, uint32_t offset, uint32_t bufsize, uint32_t sectorSize,
                          uint32_t bufCapacity, uint32_t cardSectors);

}  // namespace usbMsc

#endif
