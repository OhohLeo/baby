import React from 'react';
import { StyleSheet } from 'react-native';
import type { Device } from '@/types/device';
import { useLocale } from '@/contexts/LocaleContext';
import { connectionModeOf, isWifiMode } from '@/utils/device-helpers';
import { formatDateTime } from '@/utils/datetime';
import InfoRow from './InfoRow';
import M3Card from './M3Card';

type ConnectionDetailsProps = {
  device: Device;
};

/**
 * The RESULT of the established connection — Settings' read-only counterpart to
 * the connection modal, which owns everything about establishing it. Which side
 * is shown follows the connection mode, since the two are exclusive by contract:
 * Wi-Fi mode is Wi-Fi and Bluetooth mode is Bluetooth, never both.
 *
 * Rows are omitted rather than filled with a placeholder when the app genuinely
 * does not know the value — the SSID of a device adopted on boot, for one (the
 * app never saw it and `GET /status` may not report it).
 */
const ConnectionDetails: React.FC<ConnectionDetailsProps> = ({ device }) => {
  const { t: translate, locale } = useLocale();
  const onWifi = isWifiMode(connectionModeOf(device));

  // What the device last said about its clock, on whichever transport. Omitted
  // until it answers (older firmware never does), per the rule above. When set,
  // the instant it reported, in the phone's local time and the app's one
  // wall-clock format.
  const clock = device.clock;
  const clockRow =
    clock === undefined ? null : (
      <InfoRow
        icon="clock-outline"
        label={translate('device.clock')}
        value={
          clock.set ? formatDateTime(clock.utc * 1000, locale) : translate('device.clockUnset')
        }
        muted={!clock.set}
      />
    );

  if (onWifi) {
    // Whatever network the device joined — the app either put it there (the
    // manual Wi-Fi form) or read it back from `GET /status`.
    const ssid = device.ssid;
    return (
      <M3Card style={styles.card}>
        {ssid ? <InfoRow icon="router" label={translate('wifi.network')} value={ssid} /> : null}
        {device.ip ? (
          <InfoRow icon="lan" label={translate('wifi.ipAddress')} value={device.ip} mono />
        ) : null}
        {clockRow}
      </M3Card>
    );
  }

  return (
    <M3Card style={styles.card}>
      <InfoRow icon="bluetooth" label={translate('ble.deviceName')} value={device.name} />
      {device.mac ? (
        <InfoRow icon="label" label={translate('ble.address')} value={device.mac} mono />
      ) : null}
      {device.btRssi ? (
        <InfoRow icon="signal" label={translate('ble.signal')} value={device.btRssi} />
      ) : null}
      {clockRow}
    </M3Card>
  );
};

const styles = StyleSheet.create({
  card: {
    marginBottom: 16,
  },
});

export default ConnectionDetails;
