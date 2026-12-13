package expo.modules.wifilock

import android.content.Context
import android.net.wifi.WifiManager
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Holds a WifiManager.WifiLock so Android's Wi-Fi power save is off while the
 * app has a live link to the camera.
 *
 * WHY THIS MODULE EXISTS
 * The bench work of 2026-09-05 (esp32-s3/tests/bench/README.md) traced the
 * erratic device→phone throughput to CLIENT-side Wi-Fi power save: the device
 * fills its ~5.7 KB TCP send buffer, then stalls exactly one beacon interval
 * (102.4 ms) because the AP holds the dozing client's frames until its next
 * wake. A phone's Wi-Fi power save cannot be turned off globally, but an app
 * CAN hold WIFI_MODE_FULL_LOW_LATENCY, which disables it while the app is
 * foreground with the screen on — exactly the transfer window.
 *
 * API LEVELS
 * WIFI_MODE_FULL_LOW_LATENCY is API 29+; below that WIFI_MODE_FULL_HIGH_PERF
 * (deprecated at API 34, still honoured) is the closest behaviour. Gated on
 * `SDK_INT` so this module needs no dependency beyond expo-modules-core.
 *
 * NOT REFERENCE COUNTED, ON PURPOSE
 * acquire/release are idempotent level-setters, so the JS side can re-assert
 * the desired state on every devices-state change without bookkeeping. The
 * framework downgrades the low-latency mode in background on its own, so no
 * AppState plumbing is needed here; OnDestroy releases the OS handle when the
 * JS runtime goes away.
 */
class WifiLockModule : Module() {
  private var lock: WifiManager.WifiLock? = null

  override fun definition() = ModuleDefinition {
    Name("WifiLock")

    Function("acquire") {
      val held = lock ?: createLock().also { lock = it }
      held.acquire()
      held.isHeld
    }

    Function("release") {
      lock?.takeIf { it.isHeld }?.release()
    }

    Function("isHeld") {
      lock?.isHeld ?: false
    }

    OnDestroy {
      lock?.takeIf { it.isHeld }?.release()
      lock = null
    }
  }

  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("No react context")

  private fun createLock(): WifiManager.WifiLock {
    val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
    val mode =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        WifiManager.WIFI_MODE_FULL_LOW_LATENCY
      } else {
        @Suppress("DEPRECATION")
        WifiManager.WIFI_MODE_FULL_HIGH_PERF
      }
    return wifi.createWifiLock(mode, "baby:wifi-transfer").also { it.setReferenceCounted(false) }
  }
}
