import { useState } from 'react';
import { View } from 'react-native';
import { Button, IconButton, type ButtonVariant } from '@/components';
import { Demo, Row } from '../ui';

const VARIANTS: ButtonVariant[] = ['primary', 'secondary', 'ghost', 'destructive'];

export function Buttons() {
  const [count, setCount] = useState(0);
  return (
    <View style={{ gap: 20 }}>
      {(['Default', 'With icon', 'Loading', 'Disabled'] as const).map((state) => (
        <Demo key={state} label={state}>
          <Row>
            {VARIANTS.map((variant) => (
              <Button
                key={variant}
                testID={`button-${state === 'Default' ? '' : state.replace(' ', '-').toLowerCase() + '-'}${variant}`}
                variant={variant}
                label={variant === 'destructive' ? 'Delete' : variant[0].toUpperCase() + variant.slice(1)}
                icon={state === 'With icon' ? 'add' : undefined}
                loading={state === 'Loading'}
                disabled={state === 'Disabled'}
                onPress={() => setCount((c) => c + 1)}
              />
            ))}
          </Row>
        </Demo>
      ))}
      <Demo label="Full width">
        <Button label="Start workout" fullWidth />
      </Demo>
      <Demo label="Icon buttons (44px)">
        <Row>
          <IconButton icon="add" label="Add" />
          <IconButton icon="trash-outline" label="Delete" color="danger" />
          <IconButton icon="gift-outline" label="What's New" badge />
          <IconButton icon="settings-outline" label="Settings" filled />
          <IconButton icon="close" label="Close" disabled />
        </Row>
      </Demo>
      <Demo label={`Presses: ${count}`}>
        <View />
      </Demo>
    </View>
  );
}
