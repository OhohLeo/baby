export const TOKENS = {
  light: {
    bg: '#fbfdfb',
    surface: '#ffffff',
    surfaceDim: '#f4f6f4',
    surface1: '#f2f6f3',
    surface2: '#eaf1ec',
    surfaceHi: '#e7efe9',
    outline: '#c3cac5',
    outlineVar: '#dde3df',
    onSurface: '#191c1a',
    onSurfaceVar: '#5b635e',
    primary: '#1f8a5b',
    onPrimary: '#ffffff',
    primaryCont: '#b9f0cf',
    onPrimaryCont: '#00210f',
    secCont: '#d6e8dd',
    onSecCont: '#10231a',
    /** Bluetooth status accent (connecting / connected icons). */
    bluetooth: '#1976d2',
    /**
     * Wi-Fi accent for the connection-mode icons. Deliberately NOT `primary`:
     * the picker paints Bluetooth blue and both Wi-Fi modes green, and `primary`
     * is already the selected-segment colour — reusing it would make the
     * selection state and the mode identity the same colour.
     */
    wifi: '#2e7d32',
    /** Positive status accent (battery likely charging); pairs with `error`. */
    success: '#2e7d32',
    error: '#ba1a1a',
    errorCont: '#ffdad6',
    onErrorCont: '#410002',
    scrim: 'rgba(20,28,24,0.32)',
    shadow: 'rgba(20,40,30,0.10)',
    railBg: '#eef3f0',
    statusIcon: '#191c1a',
  },
  dark: {
    bg: '#0f1311',
    surface: '#161a18',
    surfaceDim: '#0f1311',
    surface1: '#1c211e',
    surface2: '#212824',
    surfaceHi: '#262d29',
    outline: '#3a423d',
    outlineVar: '#2a312d',
    onSurface: '#e1e3e0',
    onSurfaceVar: '#a3aca6',
    primary: '#5fdc9b',
    onPrimary: '#003920',
    primaryCont: '#0c5435',
    onPrimaryCont: '#b9f0cf',
    secCont: '#27372e',
    onSecCont: '#cdeeda',
    /** Bluetooth status accent (connecting / connected icons). */
    bluetooth: '#64b5f6',
    /** Wi-Fi accent for the connection-mode icons (see the light comment). */
    wifi: '#81c784',
    /** Positive status accent (see the light comment). */
    success: '#81c784',
    error: '#ffb4ab',
    errorCont: '#93000a',
    onErrorCont: '#ffdad6',
    scrim: 'rgba(0,0,0,0.5)',
    shadow: 'rgba(0,0,0,0.4)',
    railBg: '#131815',
    statusIcon: '#e1e3e0',
  },
};
