import React from 'react';
import { Banner, Button } from 'react-native-paper';

type PermissionBannerProps = {
  visible: boolean;
  onGrant: () => void;
  onOpenSettings?: () => void;
};

const PermissionBanner: React.FC<PermissionBannerProps> = ({
  visible,
  onGrant,
  onOpenSettings,
}) => {
  return (
    <Banner
      visible={visible}
      actions={[
        { label: 'Grant', onPress: onGrant },
        ...(onOpenSettings ? [{ label: 'Open Settings', onPress: onOpenSettings }] : []),
      ]}
      icon="bluetooth"
    >
      Bluetooth and location permissions are required to discover and connect to devices.
    </Banner>
  );
};

export default PermissionBanner;
