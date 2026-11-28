import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAssistant } from '../lib/assistant';
import { parseCommand } from '../lib/commands';
import { buzz, say, stopSpeaking } from '../lib/speech';
import { C } from '../lib/theme';
import { listenOnce, stopListening } from '../lib/voice';
import { Icon, Pulse } from './ui';

// Voice command, pinned to the bottom of every screen (rendered once by the root layout).
export default function VoiceBar() {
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
      <View style={[st.bar, { paddingBottom: Math.max(insets.bottom, 8) + 4 }]}>
        <Pressable
          onPress={start}
          style={({ pressed }) => [st.btn, pressed && { opacity: 0.8 }]}
          accessibilityRole="button"
          accessibilityLabel="Voice command"
          accessibilityHint="Say navigate to a place, walk, read text, settings, or home page"
        >
          <Icon name="microphone" size={28} color="#000" />
          <Text style={st.btnText}>Voice command</Text>
        </Pressable>
      </View>
      <Modal visible={listening} transparent animationType="fade" onRequestClose={cancel}>
        <Pressable style={st.overlay} onPress={cancel} accessibilityLabel="Listening. Tap to cancel">
          <Pulse color={C.y} size={130}>
            <View style={st.micBig}><Icon name="microphone" size={56} color="#000" /></View>
          </Pulse>
          <Text style={st.title}>Listening…</Text>
          <Text style={st.heard}>{heard || 'Say "navigate to…", "walk", "read text", "settings"…'}</Text>
          <Text style={st.hint}>Tap anywhere to cancel</Text>
        </Pressable>
      </Modal>
    </>
  );
}

const st = StyleSheet.create({
  bar: { backgroundColor: C.bg, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.border, paddingHorizontal: 16, paddingTop: 8 },
  btn: { minHeight: 64, borderRadius: 14, backgroundColor: C.y, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  btnText: { color: '#000', fontSize: 20, fontWeight: '700' },
  overlay: { flex: 1, backgroundColor: '#000000E6', alignItems: 'center', justifyContent: 'center', padding: 28, gap: 12 },
  micBig: { width: 130, height: 130, borderRadius: 65, backgroundColor: C.y, alignItems: 'center', justifyContent: 'center' },
  title: { color: C.fg, fontSize: 30, fontWeight: '700' },
  heard: { color: C.y, fontSize: 20, textAlign: 'center', fontWeight: '600' },
  hint: { color: C.mut, fontSize: 15, marginTop: 20 },
});
