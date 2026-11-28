import { Camera } from 'expo-camera';
import { useRouter } from 'expo-router';
import { Accelerometer } from 'expo-sensors';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BigAction, Icon } from '../components/ui';
import { ensureLocationPermission } from '../lib/location';
import { ensureSOSPermissions } from '../lib/sos';
import { buzz, say } from '../lib/speech';
import { useApp } from '../lib/store';
import { C } from '../lib/theme';

const INTRO =
  'Welcome to Vision Assist. It describes what is around you, reads text aloud, detects falls and sends an S O S. ' +
  'The Get started button fills the bottom half of the screen. Tap it once. ' +
  'I will ask for camera, location and motion access, then you are ready. No typing needed.';

// One screen, one large button: permissions are asked in a row and a private account is created
// automatically on the server, so a blind user never has to type a username or a server address.
export default function Welcome() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { settings, update, quickStart } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const t = setTimeout(() => say(INTRO), 600);
    return () => clearTimeout(t);
  }, []);

  const start = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      say('Asking for camera access. Choose allow.');
      await Camera.requestCameraPermissionsAsync().catch(() => {});
      say('Asking for location, used for where am I and for S O S. Choose allow.');
      await ensureLocationPermission().catch(() => {});
      await Accelerometer.requestPermissionsAsync().catch(() => {});
      say('Asking to send texts and make calls, so S O S can reach your family by itself. Choose allow.');
      await ensureSOSPermissions();
      if (!settings.token) {
        say('Setting up your account.');
        await quickStart();
      }
      update({ onboarded: true });
      buzz.success();
      say('All set.');
      router.replace('/home');
    } catch (e) {
      const msg = `Could not reach the server. ${e.message} You can try again, or continue offline with fall detection and S O S.`;
      setError(msg);
      say(msg);
      buzz.error();
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[st.root, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 16 }]}>
      <View style={st.top} accessible accessibilityLabel={INTRO}>
        <Icon name="glasses" size={48} color={C.y} />
        <Text style={st.title} accessibilityRole="header">Vision Assist</Text>
        <Text style={st.sub}>Describes your surroundings, reads text aloud, detects falls and calls for help.</Text>
        {error ? <Text style={st.err} accessibilityLiveRegion="assertive">{error}</Text> : null}
      </View>
      <View style={{ gap: 12 }}>
        <View style={st.bigWrap}>
          <BigAction primary icon="arrow-right-circle" label={busy ? 'Setting up' : 'Get started'} sub="One tap. No typing." busy={busy} onPress={start} />
        </View>
        {error ? (
          <BigAction icon="shield-check" label="Continue offline" sub="Fall detection and SOS only" onPress={() => { update({ onboarded: true }); router.replace('/login'); }} />
        ) : (
          <BigAction icon="login" label="I have an account" sub="Sign in with username and password" onPress={() => { update({ onboarded: true }); router.replace('/login'); }} />
        )}
      </View>
    </View>
  );
}

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg, paddingHorizontal: 20, justifyContent: 'space-between' },
  top: { gap: 12 },
  title: { color: C.fg, fontSize: 40, fontWeight: '700', letterSpacing: -0.8 },
  sub: { color: C.mut, fontSize: 20, lineHeight: 28 },
  err: { color: C.red, fontSize: 17, lineHeight: 24, marginTop: 8 },
  bigWrap: { minHeight: 200, justifyContent: 'flex-end' },
});
