import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, Share, Text } from 'react-native';

import ServerFinder from '../../components/ServerFinder';
import { Button, Card, Chips, Pill, Row, Screen, T, Toggle } from '../../components/ui';
import { api } from '../../lib/api';
import { useSafety } from '../../lib/safety';
import { say } from '../../lib/speech';
import { useApp } from '../../lib/store';
import { C } from '../../lib/theme';

export default function Settings() {
  const { settings: s, update, signOut } = useApp();
  const router = useRouter();
  const { server } = useSafety();
  const [care, setCare] = useState('');

  useEffect(() => {
    api.get('/care-link/').then((d) => setCare(d.url)).catch(() => {});
  }, []);

  const newLink = () =>
    Alert.alert('Create a new link?', 'The old family link will stop working.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'New link', onPress: () => api.post('/care-link/').then((d) => { setCare(d.url); say('New family link created'); }).catch(() => {}) },
    ]);

  return (
    <Screen title="Settings">
      <Card title="Operating mode" icon="swap-horizontal">
        <Chips
          value={s.mode}
          onChange={(v) => {
            update({ mode: v });
            say(v === 'device' ? 'Glasses mode' : 'Phone only mode');
          }}
          options={[
            { value: 'phone', label: 'Phone only', icon: 'cellphone' },
            { value: 'device', label: 'Wearable glasses', icon: 'glasses' },
          ]}
        />
        <Text style={T.mut}>
          {s.mode === 'device'
            ? 'Uses the glasses camera, ultrasonic sensor, GPS, IMU and SOS button. Phone GPS and IMU act as backup.'
            : 'No hardware needed: uses the phone camera, phone GPS and phone motion sensors (IMU).'}
        </Text>
      </Card>

      <Card
        title="Server"
        icon="server-network"
        right={<Pill text={server.online ? 'CONNECTED' : server.online === false ? 'OFFLINE' : '…'} color={server.online ? C.green : C.red} />}
      >
        <ServerFinder value={s.serverUrl} onConnected={(url) => update({ serverUrl: url })} />
        <Button label="Run connection test" icon="stethoscope" variant="outline" onPress={() => router.push('/diagnostics')} />
      </Card>

      <Card title="Cameras & recognition" icon="cctv" color={C.blue}>
        <Text style={T.mut}>Use ESP32-CAM glasses, a spare phone (IP Webcam) or any network camera as your eyes, and teach the app the faces of people you know.</Text>
        <Button label="Cameras" icon="cctv" variant="outline" onPress={() => router.push('/cameras')} />
        <Button label="Known people" icon="account-heart" variant="outline" onPress={() => router.push('/people')} />
      </Card>

      <Card title="Family dashboard" icon="account-supervisor-circle" color={C.green}>
        <Text style={T.mut}>Share a private web page with family. It shows your live location, glasses status, alerts and what the camera saw.</Text>
        {care ? <Text style={{ color: C.fg }} selectable>{care}</Text> : null}
        <Button label="Share family link" icon="share-variant" disabled={!care} onPress={() => Share.share({ message: `Follow my Vision Assist dashboard: ${care}` })} />
        <Button label="Create new link" icon="refresh" variant="ghost" onPress={newLink} />
      </Card>

      <Card title="Voice feedback" icon="account-voice">
        <Toggle label="Spoken feedback" value={s.voice} onChange={(v) => update({ voice: v })} />
        <Toggle label="Vibration feedback" value={s.haptics} onChange={(v) => update({ haptics: v })} />
        <Text style={T.mut}>Speech rate</Text>
        <Chips
          value={s.speechRate}
          onChange={(v) => update({ speechRate: v })}
          options={[0.75, 1, 1.25, 1.5].map((v) => ({ value: v, label: `${v}x` }))}
        />
        <Button label="Test voice" icon="volume-high" variant="outline" onPress={() => say('This is how I will speak to you.', { force: true })} />
        <Text style={T.mut}>Tap the yellow microphone on any screen and say a command, for example “read text”, “find my phone”, “guide me home” or “what time is it”.</Text>
      </Card>

      <Card title="Safety" icon="shield-check">
        <Toggle label="Fall detection" value={s.fallDetection} onChange={(v) => update({ fallDetection: v })} />
        <Toggle label="Shake phone for SOS" value={s.shakeSOS} onChange={(v) => update({ shakeSOS: v })} />
        <Text style={T.mut}>Seconds before an automatic alert is sent</Text>
        <Chips value={s.sosCountdown} onChange={(v) => update({ sosCountdown: v })} options={[5, 10, 15, 30].map((v) => ({ value: v, label: `${v}s` }))} />
        <Text style={T.mut}>Warn me about obstacles closer than</Text>
        <Chips value={s.obstacleCm} onChange={(v) => update({ obstacleCm: v })} options={[50, 100, 150, 200].map((v) => ({ value: v, label: `${v} cm` }))} />
        <Toggle label="Share location" sub="Needed for SOS location and live tracking" value={s.trackLocation} onChange={(v) => update({ trackLocation: v })} />
        <Toggle label="Keep screen awake" sub="Keeps fall detection running reliably" value={s.keepAwake} onChange={(v) => update({ keepAwake: v })} />
      </Card>

      <Card title="Vision" icon="eye">
        <Text style={T.mut}>Obstacle scan interval</Text>
        <Chips value={s.scanInterval} onChange={(v) => update({ scanInterval: v })} options={[1, 2, 3, 5].map((v) => ({ value: v, label: `${v}s` }))} />
        <Toggle label="Announce glasses events" sub="Speak obstacle, fall and vision results from the glasses" value={s.announceDeviceEvents} onChange={(v) => update({ announceDeviceEvents: v })} />
      </Card>

      <Card title="Account" icon="account-circle">
        <Row icon="account" label={s.user?.profile?.full_name || s.user?.username || 'User'} sub={s.user?.email || s.user?.username} />
        {s.quickLogin && s.quickLogin.username === s.user?.username ? (
          <Text style={T.mut} selectable>Automatic login, keep it to sign in on another phone: {s.quickLogin.username} / {s.quickLogin.password}</Text>
        ) : null}
        <Button label="Profile & medical info" icon="card-account-details" variant="outline" onPress={() => router.push('/profile')} />
        <Button label="Emergency contacts" icon="account-group" variant="outline" onPress={() => router.push('/contacts')} />
        <Button label="Medical ID" icon="medical-bag" variant="outline" onPress={() => router.push('/medical')} />
        <Button label="Saved places" icon="map-marker-star" variant="outline" onPress={() => router.push('/places')} />
        <Button label="History" icon="history" variant="outline" onPress={() => router.push('/history')} />
        <Button label="Show welcome tour" icon="school" variant="ghost" onPress={() => { update({ onboarded: false }); router.replace('/welcome'); }} />
        <Button
          label="Sign out"
          icon="logout"
          color={C.red}
          textColor="#fff"
          onPress={() => {
            signOut();
            router.replace('/login');
          }}
        />
      </Card>
      <Text style={[T.mut, { textAlign: 'center' }]}>Vision Assist v{Constants.expoConfig?.version}</Text>
    </Screen>
  );
}
