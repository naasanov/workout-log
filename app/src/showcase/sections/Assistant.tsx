import { View } from 'react-native';
import { AssistantButton, AssistantTranscriptSkeleton, Button, Card } from '@/components';
import { Demo, Row } from '../ui';
import { useShowcase } from '../context';

export function Assistant() {
  const { openAssistant } = useShowcase();
  return (
    <View style={{ gap: 20 }}>
      <Demo label="Floating button and sheet (nearly full height on phones, right-hand panel from 900px wide)">
        <Row>
          <AssistantButton testID="showcase-assistant-button" onPress={openAssistant} />
          <Button label="Open assistant sheet" variant="secondary" onPress={openAssistant} testID="open-assistant" />
        </Row>
      </Demo>
      <Demo label="Transcript skeleton">
        <Card>
          <AssistantTranscriptSkeleton testID="transcript-skeleton" />
        </Card>
      </Demo>
    </View>
  );
}
