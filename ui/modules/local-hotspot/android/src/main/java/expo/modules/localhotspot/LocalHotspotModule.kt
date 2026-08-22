package expo.modules.localhotspot

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val EVENT_HOTSPOT_STOPPED = "onHotspotStopped"

private const val KIND_STARTED = "started"
private const val KIND_UNSUPPORTED = "unsupported"
private const val KIND_PERMISSION = "permission"
private const val KIND_WIFI_OFF = "wifi-off"
private const val KIND_TETHERING_ACTIVE = "tethering-active"
private const val KIND_FAILED = "failed"

/**
 * Creates a LOCAL-ONLY Wi-Fi hotspot on THIS phone and reports its credentials,
 * so the ESP32 can be told to join it.
 *
 * WHY THIS MODULE EXISTS
 * The relationship used to be the other way round: the device raised its own
 * access point and the phone joined it. That AP has no internet, so Android
 * probes it, fails the probe, and routes the app's HTTP at cellular instead of
 * at the device — which is why the old module had to hold a
 * `WifiNetworkSpecifier` network open and bind the whole process to it, and why
 * the test bench had to disable mobile data to pass.
 *
 * Inverting it removes the problem instead of working around it. When the phone
 * is the access point, the phone keeps cellular as its default network — there
 * is no internet-less network for the OS to reject, and nothing to disable.
 *
 * WHY LocalOnlyHotspot AND NOT THE REAL PERSONAL HOTSPOT
 * `WifiManager.setWifiApEnabled()` was removed from the public SDK at API 26 and
 * `TetheringManager`/`ConnectivityManager.startTethering()` are `@SystemApi`, so
 * an ordinary app cannot switch tethering on. `getWifiApConfiguration()` is
 * likewise privileged, so it cannot even READ the user's own hotspot
 * credentials to forward them. `startLocalOnlyHotspot()` is the one public API
 * that both creates a network AND hands the caller its SSID/passphrase.
 *
 * CREDENTIALS ARE GENERATED, AND THAT IS FINE
 * The SSID/passphrase are chosen by the framework and rotate per reservation.
 * That would be a problem if anything had to remember them — nothing does: the
 * firmware deliberately persists nothing about a connection across a power
 * cycle, so every session re-provisions from scratch anyway. The app reads them
 * here and forwards them over the live BLE link.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO
 * No `bindProcessToNetwork`. The phone owns the tether interface, so the route
 * to the device is a directly-connected subnet rather than a separate `Network`
 * the process must be pinned to — and LOHS hands the caller no `Network` object
 * to pin to in any case.
 *
 * API LEVELS
 * `startLocalOnlyHotspot` is API 26+ (`minSdk` is 24), and the reservation's
 * `getSoftApConfiguration()` accessor is API 30+ — below that the deprecated
 * `getWifiConfiguration()` is the only way to read the credentials. Both are
 * gated on `SDK_INT` below; androidx's `@RequiresApi` is deliberately not used
 * so this module needs no dependency beyond expo-modules-core.
 */
class LocalHotspotModule : Module() {
  private var reservation: WifiManager.LocalOnlyHotspotReservation? = null
  private var activeSsid: String? = null

  override fun definition() = ModuleDefinition {
    Name("LocalHotspot")
    Events(EVENT_HOTSPOT_STOPPED)

    Function("isSupported") {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
    }

    Function("activeSsid") {
      activeSsid
    }

    AsyncFunction("startHotspot") { promise: Promise ->
      startHotspot(promise)
    }

    AsyncFunction("stopHotspot") { promise: Promise ->
      stopHotspot()
      promise.resolve(null)
    }

    OnDestroy {
      stopHotspot()
    }
  }

  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("No react context")

  private fun outcome(kind: String, message: String? = null): Map<String, Any?> =
    mapOf("kind" to kind, "message" to message)

  private fun startHotspot(promise: Promise) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      promise.resolve(outcome(KIND_UNSUPPORTED, "Requires Android 8 (API 26) or newer"))
      return
    }

    // An existing reservation is this app's own hotspot from a previous switch.
    // Reuse it rather than failing: the framework refuses a second concurrent
    // request, and re-provisioning the device with the same credentials is
    // exactly what a retry wants.
    val existing = reservation
    if (existing != null) {
      val creds = readCredentials(existing)
      if (creds != null) {
        promise.resolve(creds)
        return
      }
      // Credentials unreadable — the reservation is stale. Drop it and re-request.
      stopHotspot()
    }

    if (!hasPermission()) {
      promise.resolve(outcome(KIND_PERMISSION, "Location / nearby-devices permission not granted"))
      return
    }

    val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager

    // LOHS needs the Wi-Fi radio even though it will not associate to anything.
    // Checked up front so "Wi-Fi is off" is a distinct, actionable answer rather
    // than an opaque onFailed reason code.
    if (!wifi.isWifiEnabled) {
      promise.resolve(outcome(KIND_WIFI_OFF, "Wi-Fi is turned off"))
      return
    }

    val settled = java.util.concurrent.atomic.AtomicBoolean(false)

    try {
      wifi.startLocalOnlyHotspot(
        object : WifiManager.LocalOnlyHotspotCallback() {
          override fun onStarted(res: WifiManager.LocalOnlyHotspotReservation) {
            reservation = res
            val creds = readCredentials(res)
            if (!settled.compareAndSet(false, true)) return
            if (creds == null) {
              stopHotspot()
              promise.resolve(outcome(KIND_FAILED, "Hotspot started but its credentials were unreadable"))
            } else {
              promise.resolve(creds)
            }
          }

          override fun onFailed(reason: Int) {
            reservation = null
            activeSsid = null
            if (!settled.compareAndSet(false, true)) return
            // REASON_TETHERING_DISALLOWED (3) is the one worth naming: it is
            // what the framework answers when the user's own Personal Hotspot
            // is already running, and the remedy ("turn it off") is different
            // from every other failure.
            val kind = if (reason == 3) KIND_TETHERING_ACTIVE else KIND_FAILED
            promise.resolve(outcome(kind, "startLocalOnlyHotspot failed (reason $reason)"))
          }

          override fun onStopped() {
            // The framework tore the hotspot down on its own (Wi-Fi turned off,
            // the user started tethering, the OS reclaimed it). The device is
            // now on a network that no longer exists, so the app has to hear
            // about it rather than wait for HTTP to time out.
            reservation = null
            activeSsid = null
            sendEvent(EVENT_HOTSPOT_STOPPED, mapOf<String, Any?>())
          }
        },
        Handler(Looper.getMainLooper()),
      )
    } catch (e: SecurityException) {
      if (settled.compareAndSet(false, true)) {
        promise.resolve(outcome(KIND_PERMISSION, e.message))
      }
    } catch (e: IllegalStateException) {
      // Thrown when a LOHS request is already outstanding for this process.
      if (settled.compareAndSet(false, true)) {
        promise.resolve(outcome(KIND_FAILED, e.message))
      }
    }
  }

  /** Reads SSID + passphrase off a reservation, or null when neither accessor works. */
  private fun readCredentials(res: WifiManager.LocalOnlyHotspotReservation): Map<String, Any?>? {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val config = res.softApConfiguration
      val ssid = config.ssid ?: return null
      val passphrase = config.passphrase ?: return null
      activeSsid = ssid
      return mapOf("kind" to KIND_STARTED, "ssid" to ssid, "passphrase" to passphrase)
    }
    // API 26-29: getWifiConfiguration() is deprecated but is the only accessor.
    @Suppress("DEPRECATION")
    val legacy = res.wifiConfiguration ?: return null
    @Suppress("DEPRECATION")
    val ssid = legacy.SSID ?: return null
    @Suppress("DEPRECATION")
    val passphrase = legacy.preSharedKey ?: return null
    activeSsid = ssid
    return mapOf("kind" to KIND_STARTED, "ssid" to ssid, "passphrase" to passphrase)
  }

  private fun stopHotspot() {
    reservation?.close()
    reservation = null
    activeSsid = null
  }

  /**
   * Android 13+ gates LOHS on NEARBY_WIFI_DEVICES; below that on
   * ACCESS_FINE_LOCATION. Both are checked against the level that actually
   * applies rather than asking for both everywhere.
   */
  private fun hasPermission(): Boolean {
    val needed =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        Manifest.permission.NEARBY_WIFI_DEVICES
      } else {
        Manifest.permission.ACCESS_FINE_LOCATION
      }
    return context.checkSelfPermission(needed) == PackageManager.PERMISSION_GRANTED
  }
}
