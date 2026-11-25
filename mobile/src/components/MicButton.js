import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAssistant } from '../lib/assistant';
import { parseCommand } from '../lib/commands';
import { buzz, say, stopSpeaking } from '../lib/speech';
import { C } from '../lib/theme';
import { listenOnce, stopListening } from '../lib/voice';
import { Icon, Pulse } from './ui';

export default function MicButton({ bottom = 84 }) {
  const insets = useSafeAreaInsets();
  const run = useAssistant();
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState('');

  const start = async () => {
    stopSpeaking();
    buzz.medium();
    setHeard('');
    setListening(true);
    try {
      const text = await listenOnce({ onPartial: setHeard });
      setListening(false);
      if (!text) return say("I didn't hear anything. Tap the microphone and try again.");
      buzz.success();
      await run(parseCommand(text));
    } catch (e) {
      setListening(false);
      say(e.message);
    }
  };

  const cancel = () => {
    stopListening();
    setListening(false);
  };

  return (
    <>
      <Pressable
        onPress={start}
        style={({ pressed }) => [st.fab, { bottom: bottom + insets.bottom }, pressed && { transform: [{ scale: 0.94 }] }]}
        accessibilityRole="button"
        accessibilityLabel="Voice command"
        accessibilityHint="Say a command such as describe, read text, find my phone, or where am I"
      >
        <Icon name="microphone" size={30} color="#000" />
      </Pressable>
      <Modal visible={listening} transparent animationType="fade" onRequestClose={cancel}>
        <Pressable style={st.overlay} onPress={cancel} accessibilityLabel="Listening. Tap to cancel">
          <Pulse color={C.y} size={130}>
            <View style={st.micBig}><Icon name="microphone" size={56} color="#000" /></View>
          </Pulse>
          <Text style={st.title}>Listening…</Text>
          <Text style={st.heard}>{heard || 'Say "describe", "read text", "find my phone", "where am I"…'}</Text>
          <Text style={st.hint}>Tap anywhere to cancel</Text>
        </Pressable>
      </Modal>
    </>
  );
}

const st = StyleSheet.create({
  fab: { position: 'absolute', right: 18, width: 66, height: 66, borderRadius: 33, backgroundColor: C.y, alignItems: 'center', justifyContent: 'center', elevation: 8, shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 10, shadowOffset: { width: 0, height: 4 } },
  overlay: { flex: 1, backgroundColor: '#000000E6', alignItems: 'center', justifyContent: 'center', padding: 28, gap: 12 },
  micBig: { width: 130, height: 130, borderRadius: 65, backgroundColor: C.y, alignItems: 'center', justifyContent: 'center' },
  title: { color: C.fg, fontSize: 30, fontWeight: '900' },
  heard: { color: C.y, fontSize: 20, textAlign: 'center', fontWeight: '600' },
  hint: { color: C.mut, fontSize: 15, marginTop: 20 },
});
