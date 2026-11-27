import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { RefreshControl, StyleSheet, Text, View } from 'react-native';

import { Banner, BigAction, Card, Row, Screen, SectionTitle, T } from '../../components/ui';
import { api } from '../../lib/api';
import { describeHere } from '../../lib/location';
import { useSafety } from '../../lib/safety';
import { buzz, say, sayUI, stopSpeaking } from '../../lib/speech';
import { useApp } from '../../lib/store';
import { C } from '../../lib/theme';
import { listenOnce } from '../../lib/voice';
import { parseCommand } from '../../lib/commands';
import { useAssistant } from '../../lib/assistant';

let greeted = false;

const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};

export default function Home() {
  const { settings } = useApp();
  const safety = useSafety();
  const router = useRouter();
  const assistant = useAssistant();
  const [dash, setDash] = useState(null);
  const [where, setWhere] = useState(null);
  const [locating, setLocating] = useState(false);
  const [listening, setListening] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const deviceMode = settings.mode === 'device';
  const name = dash?.user?.profile?.full_name || settings.user?.profile?.full_name || '';
  const { server } = safety;
  const dev = dash?.device;

  const load = useCallback(async () => {
    try {
      setDash(await api.get('/dashboard/'));
    } catch {}
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
      if (!greeted) {
        greeted = true;
        say('Vision Assist is ready. Describe surroundings is the first button.');
      } else sayUI('Home');
      const id = setInterval(load, 10000);
      return () => clearInterval(id);
    }, [load]),
  );

  const go = (path) => router.push(path);
  const vision = (task) => go(`/vision?task=${task}&auto=1&t=${Date.now()}`);

  const whereAmI = async () => {
    setLocating(true);
    say('Finding your location');
    try {
      const here = await describeHere(deviceMode ? dev : null);
      setWhere(here);
      say(here.text);
    } catch (e) {
      say(e.message);
      setWhere({ text: e.message, source: '' });
    } finally {
      setLocating(false);
    }
  };

  const voice = async () => {
    stopSpeaking();
    setListening(true);
    try {
      const text = await listenOnce({});
      if (!text) say("I didn't hear anything. Try again.");
      else {
        buzz.success();
        await assistant(parseCommand(text));
      }
    } catch (e) {
      say(e.message);
    } finally {
      setListening(false);
    }
  };

  // One sentence that says everything about the system state, read as a single element.
  const parts = [
    server.online === false ? 'Server not reachable' : server.online ? 'Connected' : 'Connecting',
    safety.motionOn ? 'fall detection on' : 'fall detection off',
  ];
  if (deviceMode) parts.push(dev ? (dev.is_online ? 'glasses connected' : 'glasses offline') : 'glasses not paired');
  const status = `${parts.join(', ')}.`;

  return (
    <Screen
      title={name ? `${greeting()}, ${name.split(' ')[0]}` : greeting()}
      subtitle={status}
      refreshControl={<RefreshControl refreshing={refreshing} tintColor={C.y} onRefresh={async () => { setRefreshing(true); await Promise.all([load(), safety.checkServer()]); setRefreshing(false); }} />}
    >
      {safety.activeSOS && (
        <Banner icon="alarm-light" title="Emergency alert active" text={`Contacts notified · ${safety.activeSOS.trigger_display}`} action="I'm safe" onAction={safety.cancelSOS} />
      )}
      {server.online === false && (
        <Banner title="Can't reach the server" text="Seeing and reading need the internet. Fall detection and SOS still work." action="Test" onAction={() => go('/diagnostics')} />
      )}
      {server.online && server.vision && !server.vision.ready && (
        <Banner icon="progress-download" color={C.orange} title="AI is warming up" text="The first scan can take up to a minute." />
      )}

      <BigAction primary icon="eye" label="Describe surroundings" sub="What is in front of you, and how far" hint="Opens the camera and speaks what it sees" onPress={() => vision('detect')} />
      <BigAction icon="text-recognition" label="Read text" sub="Signs, labels, letters" hint="Point the camera at text, then wait" onPress={() => vision('ocr')} />
      <BigAction icon="map-marker-radius" label={locating ? 'Finding location' : 'Where am I'} sub="Speaks your street and area" busy={locating} onPress={whereAmI} />
      <BigAction icon="microphone" label={listening ? 'Listening' : 'Voice command'} sub="Say describe, read, or where am I" busy={listening} onPress={voice} />

      {where && (
        <Card>
          <Text style={T.body} accessibilityLiveRegion="polite">{where.text}</Text>
        </Card>
      )}

      <BigAction
        danger
        icon="alarm-light"
        label="Emergency SOS"
        sub="Tap for 3 second countdown. Hold to send now."
        hint="Alerts your emergency contacts with your location"
        onPress={() => safety.startCountdown('app', 'SOS button pressed', 3)}
        onLongPress={() => safety.fire('app')}
      />

      <SectionTitle>More</SectionTitle>
      <Card style={{ gap: 0, paddingVertical: 4 }}>
        {[
          ['magnify-scan', 'Find an object', () => go(`/vision?task=find&t=${Date.now()}`)],
          ['cash', 'Identify money', () => vision('money')],
          ['palette', 'Colour', () => vision('color')],
          ['account-group', "Who's here", () => vision('people')],
          ['navigation-variant', 'Walking guide', () => go('/places')],
          ['medical-bag', 'Medical ID', () => go('/medical')],
          ['history', 'History', () => go('/history')],
        ].map(([icon, label, onPress], i) => (
          <View key={label} style={i ? st.sep : null}>
            <Row icon={icon} color={C.y} label={label} onPress={() => { buzz.tap(); onPress(); }} right={<Text style={st.chev}>›</Text>} />
          </View>
        ))}
      </Card>

      {dash?.recent?.[0] && (
        <Text style={T.mut} accessibilityLabel={`Last event: ${dash.recent[0].message}`}>Last: {dash.recent[0].message}</Text>
      )}
    </Screen>
  );
}

const st = StyleSheet.create({
  sep: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.border },
  chev: { color: C.mut, fontSize: 28, lineHeight: 30 },
});
