import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { RefreshControl, Text } from 'react-native';

import { Banner, BigAction, Card, Screen, T } from '../../components/ui';
import { api } from '../../lib/api';
import { describeHere } from '../../lib/location';
import { useSafety } from '../../lib/safety';
import { say, sayUI } from '../../lib/speech';
import { useApp } from '../../lib/store';
import { C } from '../../lib/theme';

let greeted = false;

// Kept deliberately short: SOS, four everyday actions, and the voice button below (root layout).
// Everything else is one tap away in the top bar or one sentence away by voice.
export default function Home() {
  const { settings } = useApp();
  const safety = useSafety();
  const router = useRouter();
  const [dev, setDev] = useState(null);
  const [where, setWhere] = useState(null);
  const [locating, setLocating] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const deviceMode = settings.mode === 'device';
  const { server } = safety;

  const load = useCallback(() => {
    if (deviceMode) api.get('/devices/').then((d) => setDev(d?.[0] || null)).catch(() => {});
  }, [deviceMode]);

  useFocusEffect(
    useCallback(() => {
      load();
      if (!greeted) {
        greeted = true;
        say('Vision Assist is ready. The voice button is at the bottom of the screen.');
      } else sayUI('Home');
    }, [load]),
  );

  const vision = (task) => router.push(`/vision?task=${task}&auto=1&t=${Date.now()}`);

  const whereAmI = async () => {
    setLocating(true);
    say('Finding your location');
    try {
      const here = await describeHere(deviceMode ? dev : null);
      setWhere(here.text);
      say(here.text);
    } catch (e) {
      setWhere(e.message);
      say(e.message);
    } finally {
      setLocating(false);
    }
  };

  const parts = [
    server.online === false ? 'Server not reachable' : server.online ? 'Connected' : 'Connecting',
    safety.motionOn ? 'fall detection on' : 'fall detection off',
  ];
  if (deviceMode) parts.push(dev ? (dev.is_online ? 'glasses connected' : 'glasses offline') : 'glasses not paired');

  return (
    <Screen
      refreshControl={<RefreshControl refreshing={refreshing} tintColor={C.y} onRefresh={async () => { setRefreshing(true); await safety.checkServer(); load(); setRefreshing(false); }} />}
    >
      <BigAction
        danger
        icon="alarm-light"
        label="SOS"
        sub="Tap for a 3 second countdown. Hold to send now."
        hint="Alerts your emergency contacts with your location"
        onPress={() => safety.startCountdown('app', 'SOS button pressed', 3)}
        onLongPress={() => safety.fire('app')}
      />

      {server.online === false && (
        <Banner title="Can't reach the server" text="Navigation and the camera need the internet. Fall detection and SOS still work." action="Test" onAction={() => router.push('/diagnostics')} />
      )}

      <BigAction primary icon="navigation-variant" label="Navigate" sub="Turn-by-turn walking route with hazard alerts" onPress={() => router.push('/places')} />
      <BigAction icon="walk" label="Walk" sub="Live footpath guidance" hint="Opens the camera and guides you until you stop it" onPress={() => vision('walk')} />
      <BigAction icon="text-recognition" label="Read text" sub="Signs, labels, letters" onPress={() => vision('ocr')} />
      <BigAction icon="map-marker-radius" label={locating ? 'Finding location' : 'Where am I'} sub="Speaks your street and area" busy={locating} onPress={whereAmI} />

      {where && (
        <Card>
          <Text style={T.body} accessibilityLiveRegion="polite">{where}</Text>
        </Card>
      )}
      <Text style={T.mut}>{`${parts.join(', ')}.`}</Text>
    </Screen>
  );
}
