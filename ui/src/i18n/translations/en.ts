const en = {
  common: {
    welcome: 'Welcome',
    ok: 'OK',
    cancel: 'Cancel',
    close: 'Close',
    connect: 'Connect',
    disconnect: 'Disconnect',
    delete: 'Delete',
    add: 'Add',
    settings: 'Settings',
    devices: 'Devices',
    about: 'About',
    bluetooth: 'Bluetooth',
    wifi: 'Wi-Fi',
    connected: 'Connected',
    disconnected: 'Disconnected',
    connecting: 'Connecting',
    retrying: 'Retrying',
    error: 'Error',
    paired: 'Paired',
    present: 'Present',
    off: 'Off',
    rescan: 'Rescan',
    grant: 'Grant',
    openSettings: 'Open Settings',
    current: 'Current',
    rollback: 'Rollback',
    seeAll: 'See all',
    // Device-tile / accessibility label for the SLEEPING state (feature: deep-sleep
    // status notification). The 💤 is conveyed by the `sleep` icon, not the string,
    // so the label stays readable on web/Android.
    sleeping: 'Sleeping (deep sleep)',
  },
  nav: {
    openDevices: 'Open devices',
    closeDevices: 'Close devices',
    toggleTheme: 'Toggle theme',
    switchLanguage: 'Switch language',
    disconnectDevice: 'Disconnect {{name}}',
    connectDevice: 'Connect {{name}}',
    deleteDevice: 'Delete {{name}}',
    back: 'Back',
    yourDevices: 'Your devices',
    addDevice: 'Add new devices',
    toggleLogStreaming: 'Toggle log streaming for {{name}}',
    openLogs: 'Open device logs',
  },
  settings: {
    selectedDevice: 'Selected device',
    noDeviceSelected: 'No device selected',
    openDevicesHint: 'Open Devices from the sidebar to add or select equipment.',
    appVersion: 'App version',
    // Exclusive connection modes. Bluetooth = BLE-only; both Wi-Fi modes are
    // HTTP-only and differ in WHOSE network is used — the device's own hotspot
    // (Direct) or the household one (Rejoin).
    connectionMode: 'Connection mode',
    connectionModeHint:
      'No connection puts the camera into deep sleep. Bluetooth captures photos but cannot show them. Direct connection joins the camera’s own Wi-Fi; Rejoin network puts the camera back on your home Wi-Fi. Both show photos.',
    modeOff: 'No connection',
    modeBluetooth: 'Bluetooth',
    modeWifiDirect: 'Direct connection',
    modeWifiNetwork: 'Rejoin network',
    modeSwitchingOff: 'Putting the camera to sleep…',
    modeSwitchingBluetooth: 'Switching to Bluetooth…',
    modeSwitchingWifi: 'Switching to Wi-Fi…',
    modeSwitchFailed: 'Could not switch connection mode. The device kept its current mode.',
    modeBluetoothUnavailable:
      'Bluetooth is unavailable for devices added over Wi-Fi — the app has no Bluetooth identity for them.',
    // Shown while a Wi-Fi mode is active, where the OTHER Wi-Fi mode is absent
    // from the picker: changing the camera's Wi-Fi arrangement is a Bluetooth
    // request, and Bluetooth is off while Wi-Fi is up.
    modeWifiSwapHint:
      'To use the other Wi-Fi option, switch to Bluetooth first — the camera only accepts a Wi-Fi change over Bluetooth.',
    modeWifiDirectUnavailable:
      'Direct connection is unavailable here — this app cannot join the camera’s Wi-Fi itself. Use Rejoin network instead.',
    hotspotFailedTitle: 'Device hotspot failed',
    hotspotFailedBody:
      'The app could not reach the device over its hotspot. Retry the hotspot, or switch using your home Wi-Fi instead.',
    retryHotspot: 'Retry hotspot',
    useHomeWifi: 'Use home Wi-Fi',
  },
  ble: {
    deviceName: 'Device name',
    address: 'Address',
    signal: 'Signal (RSSI)',
    role: 'Role',
    roleValue: 'Triggers Wi-Fi link',
    notPaired: 'Not paired.',
  },
  logs: {
    sectionTitle: 'Logs',
    streaming: 'Streaming…',
    idle: 'Idle',
    empty: 'No log lines yet.',
    stopped: 'Streaming stopped',
    bufferTruncated: 'Buffer full — oldest lines evicted',
    viewLabel: 'Log view for {{name}}',
    // Settings only holds the switch now; the lines are read in the rail feed,
    // so this is what tells the user where they went.
    collected: {
      zero: 'No log lines yet.',
      one: '{{count}} line collected — open Logs in the sidebar to read it',
      other: '{{count}} lines collected — open Logs in the sidebar to read them',
    },
    closeLabel: 'Close logs',
    export: 'Export',
    exportFailed: 'Could not export the log file.',
  },
  wifi: {
    // Heading of the manual fallback form INSIDE the connection modal — it is
    // no longer a Settings section of its own.
    setUp: 'Set up Wi-Fi',
    connected: 'Connected',
    connectedWithIp: 'Connected · {{name}} · {{ip}}',
    reachabilityFailed: 'Wi-Fi up but unreachable · {{name}} · {{ip}}',
    ipAddress: 'IP address',
    credentials: 'Wi-Fi credentials',
    network: 'Network (SSID)',
    password: 'Password',
    showPassword: 'Show password',
    hidePassword: 'Hide password',
    scanning: 'Scanning for nearby networks…',
    selectNetwork: 'Select a network',
    noNetworks: 'No networks found',
    connecting: 'Connecting…',
    failed: 'Wi-Fi connection failed',
    startingHotspot: 'Starting device hotspot…',
    useHotspot: 'Use device hotspot',
    // Automatic in-app join (WifiNetworkSpecifier). `joining` covers the first
    // attempt including the system consent dialog; `rejoining` is recovery after
    // the OS tore the network down (backgrounding), and is deliberately worded as
    // transient so it never reads like a misconfigured device.
    joiningHotspot: 'Joining the device hotspot…',
    rejoiningHotspot: 'Reconnecting to the device hotspot…',
    joinAutomatically: 'Join automatically',
    joinDeclinedHint:
      'The app could not join the device hotspot automatically. Join it from your Wi-Fi settings instead, or try again.',
    joinPermissionHint:
      'Allow the nearby Wi-Fi devices permission to let the app join the device hotspot for you.',
    joinWifiOffHint: 'Turn Wi-Fi on so the app can join the device hotspot.',
    // Kept: these are the manual-fallback UI, still load-bearing whenever the
    // automatic join is declined, unsupported (iOS / Android < 29) or out of
    // retries.
    hotspotInstructions:
      'Join the device hotspot on your phone, then return here. SSID and password shown below.',
    hotspotReachabilityHint:
      'The device IP (192.168.4.1) is only reachable after you join the baby hotspot — ping from another network will fail.',
  },
  devicesSheet: {
    title: 'Devices',
    yourDevices: 'YOUR DEVICES',
    addDevice: 'ADD A DEVICE',
    addHint: 'Select Wi-Fi or Bluetooth to discover nearby devices.',
    scanningNetwork: 'Scanning local network…',
    scanningBle: 'Scanning for BLE devices…',
    found: '{{count}} found',
    bleUnsupported:
      'Bluetooth is not available in this browser. Use Chrome/Edge desktop or the iOS/Android app.',
    networkUnsupported:
      'Network discovery requires the iOS or Android app. Use manual entry above.',
    connectionFailed: 'Connection failed',
    connectionFailedTarget: 'Connection failed: Device not reachable at {{target}}',
    connectionFailedMessage: 'Connection failed: {{message}}',
    connectedMessage: 'Connected · {{name}}',
    disconnectedMessage: 'Disconnected · {{name}}',
    addManually: 'ADD MANUALLY',
    addDeviceLabel: 'Add device',
    addressLabel: 'HTTP target address',
    addressPlaceholder: '192.168.1.x or host.local',
    blePrefix: 'BLE',
    httpSuffix: 'HTTP',
  },
  // One row per `ConnectionSwitchStep` in the connection modal. The request,
  // bring-up and verify legs read differently in each direction, so they carry
  // a Wi-Fi / Bluetooth variant; joining and the manual fallback exist in one
  // direction only. Both Wi-Fi modes share the Wi-Fi variant — the steps are
  // the same, only the route differs.
  connectSteps: {
    requestingWifi: 'Asking the device to switch',
    requestingWifiSub: 'Sending the request over Bluetooth',
    requestingBluetooth: 'Asking the device to switch',
    requestingBluetoothSub: 'Sending the request over Wi-Fi',
    bringUpWifi: 'Starting Wi-Fi on the device',
    bringUpWifiSub: 'Bluetooth shuts down as Wi-Fi comes up',
    bringUpBluetooth: 'Restarting Bluetooth on the device',
    bringUpBluetoothSub: 'Waiting for the device to advertise again',
    joining: 'Joining the device hotspot',
    joiningSub: 'Connecting this phone to the device network',
    verifyingWifi: 'Checking the connection',
    verifyingWifiSub: 'Confirming the device answers over Wi-Fi',
    verifyingBluetooth: 'Reconnecting over Bluetooth',
    verifyingBluetoothSub: 'Pairing with the device again',
    scanning: 'Looking for networks',
    scanningSub: 'The device is scanning nearby Wi-Fi',
    selecting: 'Choose a network',
    selectingSub: 'Pick a network and enter its password',
    requestingOff: 'Asking the camera to sleep',
    requestingOffSub: 'Sending the request over the live connection',
    doneOff: 'Camera asleep',
    doneWifi: 'Connected over Wi-Fi',
    doneBluetooth: 'Connected over Bluetooth',
  },
  permissions: {
    message: 'Bluetooth and location permissions are required to discover and connect to devices.',
  },
  revisions: {
    title: 'Firmware Revisions',
    noHistory: 'No revision history available',
  },
  messages: {
    unread: {
      zero: 'No unread messages',
      one: 'You have {{count}} unread message',
      other: 'You have {{count}} unread messages',
    },
  },
  notifications: {
    title: 'Notifications',
    empty: 'No connection events yet.',
    clearAll: 'Clear all',
    openLabel: 'Open notifications',
    closeLabel: 'Close notifications',
    removeLabel: 'Remove notification',
  },
  sleep: {
    // NotificationCenter entry on GOING_TO_SLEEP — verbatim from feature.md §2.
    notification: 'ESP32 entering Deep Sleep mode',
  },
  photos: {
    title: 'Photos',
    capture: 'Take a photo',
    capturing: 'Capturing…',
    captureFailed: 'Capture failed. Try again.',
    loading: 'Loading photo…',
    loadFailed: 'Could not load the photo.',
    retry: 'Retry',
    empty: 'No photo yet. Capture one to preview it here.',
    // Exclusive energy modes: in Low the photo screen captures over BLE and
    // viewing needs a mode switch — this replaces the old `needsWifi` copy.
    // High energy but the HTTP surface is not reachable yet (hotspot join /
    // STA confirm still in flight).
    waitingForWifi: 'Waiting for the Wi-Fi connection…',
    needsBle: 'Connect over Bluetooth to capture.',
    // Manual SoftAP fallback banner — shown when `useSoftApJoin` gave up on the
    // automatic join (declined/unsupported/out of retries) while this screen,
    // unlike the connection modal, stays mounted after `TRANSPORT:wifi_ap` lands. Detail
    // copy + credentials + retry re-use the `wifi.*` strings verbatim.
    hotspotJoinTitle: 'Photo preview needs the device hotspot',
    previewLabel: 'Latest photo from {{name}}',
    notification: 'New photo on {{name}} (#{{id}})',
  },
};

export default en;

export type TranslationDictionary = {
  common: {
    welcome: string;
    ok: string;
    cancel: string;
    close: string;
    connect: string;
    disconnect: string;
    delete: string;
    add: string;
    settings: string;
    devices: string;
    about: string;
    bluetooth: string;
    wifi: string;
    connected: string;
    disconnected: string;
    connecting: string;
    retrying: string;
    error: string;
    paired: string;
    present: string;
    off: string;
    rescan: string;
    grant: string;
    openSettings: string;
    current: string;
    rollback: string;
    seeAll: string;
    sleeping: string;
  };
  nav: {
    openDevices: string;
    closeDevices: string;
    toggleTheme: string;
    switchLanguage: string;
    disconnectDevice: string;
    connectDevice: string;
    deleteDevice: string;
    back: string;
    yourDevices: string;
    addDevice: string;
    toggleLogStreaming: string;
    openLogs: string;
  };
  settings: {
    selectedDevice: string;
    noDeviceSelected: string;
    openDevicesHint: string;
    appVersion: string;
    connectionMode: string;
    connectionModeHint: string;
    modeOff: string;
    modeBluetooth: string;
    modeWifiDirect: string;
    modeWifiNetwork: string;
    modeSwitchingOff: string;
    modeSwitchingBluetooth: string;
    modeSwitchingWifi: string;
    modeSwitchFailed: string;
    modeBluetoothUnavailable: string;
    modeWifiSwapHint: string;
    modeWifiDirectUnavailable: string;
    hotspotFailedTitle: string;
    hotspotFailedBody: string;
    retryHotspot: string;
    useHomeWifi: string;
  };
  ble: {
    deviceName: string;
    address: string;
    signal: string;
    role: string;
    roleValue: string;
    notPaired: string;
  };
  logs: {
    sectionTitle: string;
    streaming: string;
    idle: string;
    empty: string;
    stopped: string;
    bufferTruncated: string;
    viewLabel: string;
    collected: {
      zero: string;
      one: string;
      other: string;
    };
    closeLabel: string;
    export: string;
    exportFailed: string;
  };
  wifi: {
    setUp: string;
    connected: string;
    ipAddress: string;
    credentials: string;
    network: string;
    password: string;
    showPassword: string;
    hidePassword: string;
    scanning: string;
    selectNetwork: string;
    noNetworks: string;
    connecting: string;
    failed: string;
    startingHotspot: string;
    useHotspot: string;
    joiningHotspot: string;
    rejoiningHotspot: string;
    joinAutomatically: string;
    joinDeclinedHint: string;
    joinPermissionHint: string;
    joinWifiOffHint: string;
    hotspotInstructions: string;
    hotspotReachabilityHint: string;
    connectedWithIp: string;
    reachabilityFailed: string;
  };
  devicesSheet: {
    title: string;
    yourDevices: string;
    addDevice: string;
    addHint: string;
    scanningNetwork: string;
    scanningBle: string;
    found: string;
    bleUnsupported: string;
    networkUnsupported: string;
    connectionFailed: string;
    connectionFailedTarget: string;
    connectionFailedMessage: string;
    connectedMessage: string;
    disconnectedMessage: string;
    addManually: string;
    addDeviceLabel: string;
    addressLabel: string;
    addressPlaceholder: string;
    blePrefix: string;
    httpSuffix: string;
  };
  connectSteps: {
    requestingWifi: string;
    requestingWifiSub: string;
    requestingBluetooth: string;
    requestingBluetoothSub: string;
    bringUpWifi: string;
    bringUpWifiSub: string;
    bringUpBluetooth: string;
    bringUpBluetoothSub: string;
    joining: string;
    joiningSub: string;
    verifyingWifi: string;
    verifyingWifiSub: string;
    verifyingBluetooth: string;
    verifyingBluetoothSub: string;
    scanning: string;
    scanningSub: string;
    selecting: string;
    selectingSub: string;
    requestingOff: string;
    requestingOffSub: string;
    doneOff: string;
    doneWifi: string;
    doneBluetooth: string;
  };
  permissions: {
    message: string;
  };
  revisions: {
    title: string;
    noHistory: string;
  };
  messages: {
    unread: {
      zero: string;
      one: string;
      other: string;
    };
  };
  notifications: {
    title: string;
    empty: string;
    clearAll: string;
    openLabel: string;
    closeLabel: string;
    removeLabel: string;
  };
  sleep: {
    notification: string;
  };
  photos: {
    title: string;
    capture: string;
    capturing: string;
    captureFailed: string;
    loading: string;
    loadFailed: string;
    retry: string;
    empty: string;
    waitingForWifi: string;
    needsBle: string;
    hotspotJoinTitle: string;
    previewLabel: string;
    notification: string;
  };
};
