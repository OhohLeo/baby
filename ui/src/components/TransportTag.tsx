import React from 'react';
import { Chip } from 'react-native-paper';
import { Transport } from '@/types/device';

type TransportTagProps = {
  transport: Transport;
};

const TransportTag: React.FC<TransportTagProps> = ({ transport }) => {
  return (
    <Chip
      icon={transport === 'bluetooth' ? 'bluetooth' : 'wifi'}
      compact
      textStyle={{ fontSize: 12 }}
    >
      {transport === 'bluetooth' ? 'Bluetooth' : 'Wi-Fi'}
    </Chip>
  );
};

export default TransportTag;
