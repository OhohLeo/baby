import React from 'react';
import { Banner } from 'react-native-paper';
import { useLocale } from '@/contexts/LocaleContext';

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
  const { t } = useLocale();

  return (
    <Banner
      visible={visible}
      elevation={0}
      actions={[
        { label: t('common.grant'), onPress: onGrant },
        ...(onOpenSettings ? [{ label: t('common.openSettings'), onPress: onOpenSettings }] : []),
      ]}
      icon="bluetooth"
    >
      {t('permissions.message')}
    </Banner>
  );
};

export default PermissionBanner;
