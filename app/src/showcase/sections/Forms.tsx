import { useState } from 'react';
import { View } from 'react-native';
import { TextField } from '@/components';

export function Forms() {
  const [weight, setWeight] = useState('');
  const [bad, setBad] = useState('1850');
  return (
    <View style={{ gap: 16, maxWidth: 420 }}>
      <TextField testID="field-default" label="Weight (lb)" value={weight} onChangeText={setWeight} placeholder="e.g. 185" keyboardType="decimal-pad" helper="Weigh in at the same time each day." />
      <TextField testID="field-error" label="Weight (lb)" value={bad} onChangeText={setBad} error="Weight must be between 50 and 800 lb." keyboardType="decimal-pad" />
      <TextField testID="field-disabled" label="Email" value="you@example.com" onChangeText={() => {}} disabled />
    </View>
  );
}
