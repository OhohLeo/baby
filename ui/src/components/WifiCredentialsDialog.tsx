import React, { useState } from 'react';
import { Dialog, Portal, TextInput, Button } from 'react-native-paper';

type WifiCredentialsDialogProps = {
  visible: boolean;
  onDismiss: () => void;
  onSubmit: (ssid: string, password: string) => void;
};

const WifiCredentialsDialog: React.FC<WifiCredentialsDialogProps> = ({
  visible,
  onDismiss,
  onSubmit,
}) => {
  const [ssid, setSsid] = useState('');
  const [password, setPassword] = useState('');

  const handleSubmit = () => {
    onSubmit(ssid, password);
    setSsid('');
    setPassword('');
  };

  return (
    <Portal>
      <Dialog visible={visible} onDismiss={onDismiss}>
        <Dialog.Title>Wi-Fi credentials</Dialog.Title>
        <Dialog.Content>
          <TextInput
            label="Network (SSID)"
            value={ssid}
            onChangeText={setSsid}
            mode="outlined"
            autoCapitalize="none"
            autoCorrect={false}
          />
          <TextInput
            label="Password"
            value={password}
            onChangeText={setPassword}
            mode="outlined"
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            style={{ marginTop: 12 }}
          />
        </Dialog.Content>
        <Dialog.Actions>
          <Button onPress={onDismiss}>Cancel</Button>
          <Button onPress={handleSubmit} disabled={!ssid || !password}>
            Connect
          </Button>
        </Dialog.Actions>
      </Dialog>
    </Portal>
  );
};

export default WifiCredentialsDialog;
