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
    sleeping: 'Sleeping',
  },
  nav: {
    openDevices: 'Open devices',
    closeDevices: 'Close devices',
    toggleTheme: 'Toggle theme',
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
    // --- Camera ---------------------------------------------------------
    //
    // Every string here names the RESULT, never the camera. The device maps
    // each setting to whatever registers the fitted sensor needs, and those
    // differ per sensor for the same user-visible control — so naming the
    // mechanism would be both meaningless to the reader and wrong on one of
    // the sensors.
    camera: 'Camera',
    // "Indoor light", not "flicker filter" or "banding". Mains electricity
    // flickers at a rate that differs by country and that flicker is what puts
    // bands across an indoor photo; the person knows which country they are in
    // and the device cannot work it out.
    cameraLightFrequency: 'Indoor light',
    cameraLightFrequency_hz50: '50 Hz',
    cameraLightFrequency_hz60: '60 Hz',
    cameraLightFrequency_auto: 'Detect',
    // A nudge either side of what the camera chose, for someone who
    // consistently wants photos lighter or darker. Not an exposure control:
    // the camera keeps deciding, this just leans on it.
    cameraExposureBias: 'Brighter / darker',
    // "Low light", not "gain" or "night mode" — on one sensor it IS night mode
    // and on the other it is a gain ceiling, and the user should not have to
    // know which is fitted.
    cameraLowLight: 'Low light',
    cameraLowLight_on: 'On',
    cameraLowLight_off: 'Off',
    cameraLowLight_auto: 'Auto',
    cameraOrientation: 'Orientation',
    cameraOrientation_normal: 'Normal',
    cameraOrientation_flip: 'Flip',
    cameraOrientation_mirror: 'Mirror',
    cameraOrientation_rotate180: '180°',
    // Announced by a screen reader for the segment currently in force.
    // Paper renders plain role="button" on web with no aria-checked, so
    // without this a screen reader reads four equal options and never says
    // which one is active — the one fact the control exists to convey.
    cameraOptionSelected: '{{control}}: {{option}}, selected',
    cameraSensor: 'Sensor',
    cameraResolution: 'Resolution',
    // The device refused the value and changed NOTHING, so the controls still
    // show what is really in force — there is no stuck state to undo, which is
    // why this says "unchanged" rather than asking the user to retry.
    cameraRejected: 'The camera would not accept that setting. Nothing was changed.',
    cameraUnreachable: 'Could not reach the camera. Its settings are unchanged.',
    appVersion: 'App version',
    // Language moved out of the nav rail: picking a language is a preference,
    // not a destination, and a rail icon that silently cycled locales gave no
    // way to see which ones existed.
    language: 'Language',
    // Autonyms, deliberately NOT translated — a French speaker looking for
    // French looks for "Français", not "French".
    languageEnglish: 'English',
    languageFrench: 'Français',
    // Exclusive connection modes. Bluetooth = BLE-only; both Wi-Fi modes are
    // HTTP-only and differ in WHOSE network the camera joins — the hotspot this
    // phone creates, or the household one.
    connectionMode: 'Connection mode',
    modeOff: 'No connection',
    modeBluetooth: 'Bluetooth',
    modeWifiHotspot: 'Phone hotspot',
    modeWifiNetwork: 'Rejoin network',
    modeSwitchingOff: 'Putting the camera to sleep…',
    modeSwitchingBluetooth: 'Switching to Bluetooth…',
    modeSwitchingWifi: 'Switching to Wi-Fi…',
    modeSwitchFailed: 'Could not switch connection mode. The device kept its current mode.',
    modeBluetoothUnavailable:
      'Bluetooth is unavailable for devices added over Wi-Fi — the app has no Bluetooth identity for them.',
    modeBluetoothWebUnavailable:
      'Switching back to Bluetooth isn’t available in the web app. Open the mobile app to return the camera to Bluetooth.',
    // Shown while a Wi-Fi mode is active, where the OTHER Wi-Fi mode is absent
    // from the picker: changing the camera's Wi-Fi arrangement is a Bluetooth
    // request, and Bluetooth is off while Wi-Fi is up.
    modeWifiSwapHint:
      'To use the other Wi-Fi option, switch to Bluetooth first — the camera only accepts a Wi-Fi change over Bluetooth.',
    // Web/iOS/older Android: this phone cannot create a hotspot for the camera.
    modeWifiHotspotUnavailable:
      'Phone hotspot is unavailable here — this app cannot create a Wi-Fi network on this device. Use Rejoin network instead.',
    // One line per way raising the hotspot can be refused. Each names its own
    // remedy: a single "it failed" would leave the user with nothing to do.
    hotspotFailedPermission:
      'The app needs the nearby-devices permission to create a Wi-Fi hotspot for the camera.',
    hotspotFailedWifiOff: 'Turn Wi-Fi on — the phone needs it to host a hotspot, even offline.',
    // NOT a failure: shown above the network list when the user's own hotspot is
    // already running. The camera joins THAT one — it shares real internet, and
    // Android would not let the app add a second alongside it anyway.
    hotspotUseExisting:
      'Your phone’s hotspot is already on, so the camera will join that one. Pick it from the list and enter its password.',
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
    // Automatic in-app join (WifiNetworkSpecifier). `joining` covers the first
    // attempt including the system consent dialog; `rejoining` is recovery after
    // the OS tore the network down (backgrounding), and is deliberately worded as
    // transient so it never reads like a misconfigured device.
    // Kept: these are the manual-fallback UI, still load-bearing whenever the
    // automatic join is declined, unsupported (iOS / Android < 29) or out of
    // retries.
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
  battery: {
    title: 'Battery',
    charging: 'Likely charging',
    not_charging: 'Likely not charging',
    full_estimated: 'Estimated full',
    unknown: 'Charge state undetermined',
    unavailable: 'Reading unavailable',
    unsupported: 'Unsupported',
    lastReading: 'Last reading',
    refresh: 'Refresh battery reading',
    // Compact Settings badge: "Battery 72%, likely charging".
    badge: {
      charging: 'likely charging',
      not_charging: 'likely discharging',
      full_estimated: 'estimated full',
      unknown: 'charge state undetermined',
    },
  },
  sleep: {
    // NotificationCenter entry on GOING_TO_SLEEP — verbatim from feature.md §2.
    notification: 'ESP32 entering sleep; charge monitoring may continue',
  },
  library: {
    title: 'Library',
    // Two words the timeline cannot get from ICU, because they are relative to
    // the reader's day rather than a format of the date itself.
    today: 'Today',
    yesterday: 'Yesterday',
    empty: 'No photos on the camera yet.',
    // The link affordance in the header. Tapping `online` forces a sync;
    // tapping `offline` attempts to reconnect.
    online: 'Online',
    offline: 'Offline',
    loadingPreviews: 'Loading previews… {{done}}/{{total}}',
    storingFull: 'Storing full photos in background · {{done}}/{{total}}',
    allStored: '{{total}} photos stored on this phone',
    // Bluetooth is a first-class state, never an error: the index is there, the
    // pixels are not, and that is the contract rather than a fault.
    bluetoothIndexOnly: '{{done}} of {{total}} photos on this phone · rest not downloaded',
    pause: 'Pause downloading',
    resume: 'Resume downloading',
    // Tile label: the ONLY selector both E2E suites have, since this project
    // uses no testIDs.
    tileLabel: 'Photo #{{id}}, {{day}} {{time}}, {{state}}',
    stateIndexOnly: 'not downloaded',
    stateThumb: 'preview only',
    stateFull: 'on this phone',
    dayLabel: '{{day}}, {{count}} photos',
    viewerClose: 'Close photo',
    viewerQueued: 'Preview only · full photo queued',
    viewerNotDownloaded: 'not downloaded',
    viewerOnPhone: 'on this phone',
    onlyLocationKnown:
      'Only this photo\u2019s place is known. Bluetooth carries the photo index, not the pixels — switch to Wi-Fi and it downloads to your phone.',
    scrubber: 'Jump through the archive',
  },
  photos: {
    title: 'Photos',
    capture: 'Take a photo',
    capturing: 'Capturing…',
    captureFailed: 'Capture failed. Try again.',
    loading: 'Loading photo…',
    // Distinct from `loading` ON PURPOSE. `loading` means "nothing is on
    // screen yet"; this one labels the small badge shown while the
    // full-resolution photo streams in BEHIND a preview that is already
    // visible. Reusing `loading` for the badge would break the Maestro
    // by-elimination assertion in wifi-ap-photo.yaml, which waits for
    // 'Loading photo…' to disappear as proof that a picture has landed.
    loadingFull: 'Loading the full photo…',
    loadFailed: 'Could not load the photo.',
    retry: 'Retry',
    // The `thumbOnly` retry: a preview IS on screen and only the
    // full-resolution level failed. Given its own label rather than reusing
    // `retry` because it is the sole thing distinguishing "preview showing,
    // full photo failed" from "full photo showing" — both otherwise render
    // just an image, and the Maestro flow pins the terminal state by
    // asserting the absence of every non-terminal marker.
    retryFullPhoto: 'Load the full photo',
    empty: 'No photo yet. Capture one to preview it here.',
    // Exclusive energy modes: in Low the photo screen captures over BLE and
    // viewing needs a mode switch — this replaces the old `needsWifi` copy.
    // High energy but the HTTP surface is not reachable yet (the STA confirm
    // is still in flight).
    waitingForWifi: 'Waiting for the Wi-Fi connection…',
    needsBle: 'Connect over Bluetooth to capture.',
    previewLabel: 'Latest photo from {{name}}',
    notification: 'New photo on {{name}} (#{{id}})',
  },
  device: {
    // Settings → connection details: what the device last reported about its
    // own clock, which the app sets from the phone on every connection.
    clock: 'Device clock',
    clockUnset: 'Not set',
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
    camera: string;
    cameraLightFrequency: string;
    cameraLightFrequency_hz50: string;
    cameraLightFrequency_hz60: string;
    cameraLightFrequency_auto: string;
    cameraExposureBias: string;
    cameraLowLight: string;
    cameraLowLight_on: string;
    cameraLowLight_off: string;
    cameraLowLight_auto: string;
    cameraOrientation: string;
    cameraOrientation_normal: string;
    cameraOrientation_flip: string;
    cameraOrientation_mirror: string;
    cameraOrientation_rotate180: string;
    cameraOptionSelected: string;
    cameraSensor: string;
    cameraResolution: string;
    cameraRejected: string;
    cameraUnreachable: string;
    appVersion: string;
    language: string;
    languageEnglish: string;
    languageFrench: string;
    connectionMode: string;
    modeOff: string;
    modeBluetooth: string;
    modeWifiHotspot: string;
    modeWifiNetwork: string;
    modeSwitchingOff: string;
    modeSwitchingBluetooth: string;
    modeSwitchingWifi: string;
    modeSwitchFailed: string;
    modeBluetoothUnavailable: string;
    modeBluetoothWebUnavailable: string;
    modeWifiSwapHint: string;
    modeWifiHotspotUnavailable: string;
    hotspotFailedPermission: string;
    hotspotFailedWifiOff: string;
    hotspotUseExisting: string;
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
  battery: {
    title: string;
    charging: string;
    not_charging: string;
    full_estimated: string;
    unknown: string;
    unavailable: string;
    unsupported: string;
    lastReading: string;
    refresh: string;
    badge: {
      charging: string;
      not_charging: string;
      full_estimated: string;
      unknown: string;
    };
  };
  sleep: {
    notification: string;
  };
  library: {
    title: string;
    today: string;
    yesterday: string;
    empty: string;
    online: string;
    offline: string;
    loadingPreviews: string;
    storingFull: string;
    allStored: string;
    bluetoothIndexOnly: string;
    pause: string;
    resume: string;
    tileLabel: string;
    stateIndexOnly: string;
    stateThumb: string;
    stateFull: string;
    dayLabel: string;
    viewerClose: string;
    viewerQueued: string;
    viewerNotDownloaded: string;
    viewerOnPhone: string;
    onlyLocationKnown: string;
    scrubber: string;
  };
  photos: {
    title: string;
    capture: string;
    capturing: string;
    captureFailed: string;
    loading: string;
    loadingFull: string;
    loadFailed: string;
    retry: string;
    retryFullPhoto: string;
    empty: string;
    waitingForWifi: string;
    needsBle: string;
    previewLabel: string;
    notification: string;
  };
  device: {
    clock: string;
    clockUnset: string;
  };
};
