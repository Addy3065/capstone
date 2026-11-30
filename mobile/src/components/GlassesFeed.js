import { useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';

import { authHeaders, normalizeUrl, serverUrl } from '../lib/api';
import { C } from '../lib/theme';

// What the glasses camera sees, during walking guidance. `seq` comes from /device/live/ and changes
// with every new glasses frame; the next frame loads hidden and replaces the shown one once ready,
// so the picture never blanks between frames.
export default function GlassesFeed({ seq, live }) {
  const [shown, setShown] = useState(null);
  const next = live && seq ? `${normalizeUrl(serverUrl())}/api/device/live/frame/?seq=${seq}` : null;
  const headers = authHeaders();
  return (
    <View style={StyleSheet.absoluteFill} accessible accessibilityLabel="Live view from the glasses camera">
      {shown && live ? (
        <Image source={{ uri: shown, headers }} style={StyleSheet.absoluteFill} resizeMode="cover" fadeDuration={0} />
      ) : (
        <Text style={st.note}>Waiting for the glasses camera…</Text>
      )}
      {next && next !== shown ? (
        <Image
          key={next}
          source={{ uri: next, headers }}
          style={[StyleSheet.absoluteFill, { opacity: 0 }]}
          fadeDuration={0}
          onLoad={() => setShown(next)}
        />
      ) : null}
    </View>
  );
}

const st = StyleSheet.create({
  note: { position: 'absolute', left: 16, bottom: 16, color: C.mut, fontSize: 17 },
});
