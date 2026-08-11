package expo.modules.localnetwork

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiManager
import android.net.wifi.WifiNetworkSpecifier
import android.os.Build
import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.atomic.AtomicBoolean

private const val EVENT_NETWORK_LOST = "onNetworkLost"
private const val EVENT_NETWORK_UNAVAILABLE = "onNetworkUnavailable"

private const val KIND_JOINED = "joined"
private const val KIND_UNAVAILABLE = "unavailable"
private const val KIND_UNSUPPORTED = "unsupported"
private const val KIND_PERMISSION = "permission"
private const val KIND_WIFI_OFF = "wifi-off"
private const val KIND_FAILED = "failed"

/**
 * Joins the device's SoftAP as a LOCAL-ONLY, NON-DEFAULT network and binds this
 * process to it.
 *
 * WHY THIS MODULE EXISTS
 * The ESP32's `baby` AP has no internet. Telling the user to join it from OS
 * settings makes Android run a captive-portal probe against it, fail
 * validation, fall back to a remembered network or cellular, and route the app's
 * HTTP at the internet instead of at 192.168.4.1.
 *
 * `WifiNetworkSpecifier` + `requestNetwork` with
 * `removeCapability(NET_CAPABILITY_INTERNET)` sidesteps all of that: the network
 * is never validated, never becomes the default, and is reachable only by a
 * process that explicitly binds to it.
 *
 * WHY NOT react-native-wifi-reborn
 * It runs the same platform sequence, then "verifies" it by polling the PRIMARY
 * SSID via `WifiManager.getConnectionInfo()` — which a local-only secondary
 * network never becomes. So it rejected with `android10ImmediatelyDroppedConnection`
 * while the process was already bound and working. Its defect is in exactly this
 * code path, so the library was dropped rather than worked around.
 *
 * `onAvailable` is therefore THE ONLY success signal here. No SSID
 * cross-check, no "inconclusive" outcome — adding either would reintroduce the
 * bug this module was written to remove.
 *
 * API LEVELS
 * `WifiNetworkSpecifier` and the local-only behaviour are API 29+ (`minSdk` is
 * 24), and the `requestNetwork` timeout overload is API 26+. The `SDK_INT` gate
 * at the top of [joinLocalNetwork] guards both; androidx's `@RequiresApi` is
 * deliberately not used so this module needs no dependency beyond
 * expo-modules-core.
 */
class LocalNetworkModule : Module() {
  private var callback: ConnectivityManager.NetworkCallback? = null
  private var boundNetwork: Network? = null
  private var joined: String? = null

  override fun definition() = ModuleDefinition {
    Name("LocalNetwork")
    Events(EVENT_NETWORK_LOST, EVENT_NETWORK_UNAVAILABLE)

    Function("isSupported") {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
    }

    Function("joinedSsid") {
      joined
    }

    AsyncFunction("joinLocalNetwork") { ssid: String, passphrase: String, timeoutMs: Int, promise: Promise ->
      joinLocalNetwork(ssid, passphrase, timeoutMs, promise)
    }

    AsyncFunction("releaseLocalNetwork") { promise: Promise ->
      releaseInternal()
      promise.resolve(null)
    }

    OnDestroy {
      releaseInternal()
    }
  }

  /**
   * The app context can be gone by the time [OnDestroy] runs (it is held
   * weakly), and `appContext` throws rather than returning null in that case.
   */
  private fun contextOrNull(): Context? =
    runCatching { appContext.reactContext }.getOrNull()

  private fun connectivityManagerOrNull(): ConnectivityManager? =
    contextOrNull()?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager

  private fun joinLocalNetwork(ssid: String, passphrase: String, timeoutMs: Int, promise: Promise) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      promise.resolve(mapOf("kind" to KIND_UNSUPPORTED))
      return
    }

    val context = contextOrNull()
    val connectivityManager = connectivityManagerOrNull()
    val wifiManager =
      context?.applicationContext?.getSystemService(Context.WIFI_SERVICE) as? WifiManager
    if (context == null || connectivityManager == null || wifiManager == null) {
      promise.resolve(mapOf("kind" to KIND_FAILED, "message" to "System services unavailable"))
      return
    }

    // Q+ cannot enable Wi-Fi programmatically, so this is a user action to
    // report — not an error to throw.
    if (!wifiManager.isWifiEnabled) {
      promise.resolve(mapOf("kind" to KIND_WIFI_OFF))
      return
    }

    // Report a missing runtime permission; JS owns the request dialog.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
      context.checkSelfPermission(Manifest.permission.NEARBY_WIFI_DEVICES) !=
      PackageManager.PERMISSION_GRANTED
    ) {
      promise.resolve(mapOf("kind" to KIND_PERMISSION))
      return
    }

    // A second join must not leak the first request's callback.
    releaseInternal()

    val specifier = WifiNetworkSpecifier.Builder()
      .setSsid(ssid)
      .setWpa2Passphrase(passphrase)
      .build()

    // removeCapability(NET_CAPABILITY_INTERNET) is what makes this a local-only,
    // non-default network: no captive-portal probe, no "no internet" fallback,
    // and traffic reaches it ONLY through bindProcessToNetwork below.
    val request = NetworkRequest.Builder()
      .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
      .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
      .setNetworkSpecifier(specifier)
      .build()

    // Expo rejects a promise that settles twice, and a late onAvailable after
    // onUnavailable (or the reverse) is reachable, so every settle goes through
    // this one-shot gate.
    val settled = AtomicBoolean(false)

    val networkCallback = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        // Bind first, resolve second: even a late onAvailable (one whose promise
        // was already settled as unavailable) leaves a working route behind,
        // which is strictly better than an unbound process.
        connectivityManager.bindProcessToNetwork(network)
        boundNetwork = network
        joined = ssid
        if (settled.compareAndSet(false, true)) {
          promise.resolve(mapOf("kind" to KIND_JOINED, "ssid" to ssid))
        }
      }

      override fun onUnavailable() {
        // Covers a declined consent dialog, an absent AP and the requestNetwork
        // timeout alike. The UI answer is the same in all three (fall back to
        // the manual instructions), so they are deliberately not distinguished.
        if (settled.compareAndSet(false, true)) {
          promise.resolve(mapOf("kind" to KIND_UNAVAILABLE))
          sendEvent(EVENT_NETWORK_UNAVAILABLE)
          releaseInternal()
        }
        // If the promise was already settled, onAvailable got there first and
        // the process is bound — tearing that down here would break a working
        // route.
      }

      override fun onLost(network: Network) {
        if (network != boundNetwork) {
          return
        }
        releaseInternal()
        // The event react-native-wifi-reborn could not give us: it lets the app
        // re-join precisely (backgrounding the app tears this network down)
        // instead of guessing.
        sendEvent(EVENT_NETWORK_LOST)
      }
    }

    callback = networkCallback
    try {
      // The timeout overload delivers onUnavailable instead of hanging forever;
      // the explicit main-thread Handler keeps callback ordering deterministic
      // (without it they arrive on a binder thread).
      connectivityManager.requestNetwork(
        request,
        networkCallback,
        Handler(Looper.getMainLooper()),
        timeoutMs
      )
    } catch (exception: Exception) {
      callback = null
      if (settled.compareAndSet(false, true)) {
        promise.resolve(
          mapOf("kind" to KIND_FAILED, "message" to (exception.message ?: exception.toString()))
        )
      }
    }
  }

  /**
   * Idempotent teardown. Unbinds BEFORE unregistering so no request can be
   * issued against a network that is already going away, and tolerates a
   * callback the framework already released (the requestNetwork timeout does
   * that itself, which makes `unregisterNetworkCallback` throw
   * `IllegalArgumentException`).
   */
  private fun releaseInternal() {
    val connectivityManager = connectivityManagerOrNull()
    if (connectivityManager != null) {
      connectivityManager.bindProcessToNetwork(null)
      callback?.let { registered ->
        try {
          connectivityManager.unregisterNetworkCallback(registered)
        } catch (_: IllegalArgumentException) {
          // Already unregistered — nothing to undo.
        }
      }
    }
    callback = null
    boundNetwork = null
    joined = null
  }
}
