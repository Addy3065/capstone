import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Linking, Pressable, Share, StyleSheet, Text, View } from 'react-native';

import { Button, Card, Chips, Icon, Meter, Pulse, Row, Screen, T, Tile, Toggle } from '../../components/ui';
import { api } from '../../lib/api';
import { ago, fixed } from '../../lib/format';
import { describePlace, mapsUrl } from '../../lib/location';
import { useSafety } from '../../lib/safety';
import { cacheContacts } from '../../lib/sos';
import { buzz, say } from '../../lib/speech';
import { useApp } from '../../lib/store';
import { C } from '../../lib/theme';

const SENSITIVITY = [
  { value: 1, label: 'Low' },
  { value: 2, label: 'Medium' },
  { value: 3, label: 'High' },
];

export default function Safety() {
  const { settings: s, update } = useApp();
  const safety = useSafety();
  const { refreshSOS, subscribeMotion } = safety;
  const router = useRouter();
  const [motion, setMotion] = useState(null);
  const [contacts, setContacts] = useState([]);
  const [address, setAddress] = useState('');
  const pos = safety.position?.coords;
  const alert = safety.activeSOS;
  const deviceMode = s.mode === 'device';

  useFocusEffect(
    useCallback(() => {
      refreshSOS();
      api.get('/contacts/').then((c) => {
        setContacts(c);
        cacheContacts(c);
      }).catch(() => {});
      return subscribeMotion(setMotion);
    }, [refreshSOS, subscribeMotion]),
  );

  const lat = pos ? Math.round(pos.latitude * 2000) / 2000 : null;
  const lng = pos ? Math.round(pos.longitude * 2000) / 2000 : null;
  useEffect(() => {
    if (lat !== null) describePlace(lat, lng).then(setAddress);
  }, [lat, lng]);

  const shareLocation = () => {
    if (!pos) return say('Location not available yet');
    Share.share({ message: `My current location: ${mapsUrl(pos.latitude, pos.longitude)}${address ? `\n${address}` : ''}` });
  };

  return (
    <Screen title="Safety" subtitle={safety.motionOn ? 'Fall watch is active' : 'Fall watch is off'}>
      {alert && (
        <Card style={{ backgroundColor: '#3a0d0b', borderColor: C.red }} title="Emergency alert active" icon="alarm-light" color={C.red}>
          <Row icon="clock-outline" label="Started" value={ago(alert.created_at)} />
          <Row icon="flash" label="Trigger" value={alert.trigger_display} />
          {alert.latitude != null && <Row icon="map-marker" label="Shared location" value={`${alert.latitude.toFixed(4)}, ${alert.longitude.toFixed(4)}`} />}
          <Button label="I'm safe — cancel alert" icon="check-circle" color={C.green} onPress={safety.cancelSOS} />
          <Button label="Share live tracking link" icon="share-variant" variant="outline" color={C.fg} onPress={() => Share.share({ message: `Track me live: ${alert.track_url}` })} />
        </Card>
      )}

      <Pulse active={!alert} size={190}>
      <Pressable
        style={({ pressed }) => [st.sos, pressed && { transform: [{ scale: 0.95 }] }]}
        onPress={() => {
          buzz.strong();
          safety.startCountdown('app', 'SOS button pressed', 3);
        }}
        onLongPress={() => safety.fire('app')}
        accessibilityRole="button"
        accessibilityLabel="Emergency SOS. Tap to send alert after 3 seconds. Long press to send immediately."
      >
        <Icon name="alarm-light" size={56} color="#fff" />
        <Text style={st.sosText}>SOS</Text>
        <Text style={st.sosSub}>Tap · hold to send now</Text>
      </Pressable>
      </Pulse>

      <View style={{ flexDirection: 'row', gap: 12 }}>
        <Tile label="Medical ID" sub="For responders" icon="medical-bag" color={C.red} onPress={() => router.push('/medical')} />
        <Tile label="Places" sub="Navigation" icon="navigation-variant" color={C.orange} onPress={() => router.push('/places')} />
      </View>

      {safety.lastResult && !['sent', 'opened'].includes(safety.lastResult.sms) && (
        <Card title="Emergency message" icon="message-alert" color={C.orange}>
          <Text style={T.body} selectable>{safety.lastResult.message}</Text>
          <Button label="Share message" icon="share" onPress={() => Share.share({ message: safety.lastResult.message })} />
        </Card>
      )}

      <Card title="Fall detection" icon="human-handsdown" right={<Text style={{ color: safety.motionOn ? C.green : C.mut, fontWeight: '700' }}>{safety.motionOn ? 'ACTIVE' : 'OFF'}</Text>}>
        <Toggle label="Detect falls" sub={deviceMode ? 'Glasses IMU (MPU6050) watches for falls' : 'Uses phone accelerometer + gyroscope'} value={s.fallDetection} onChange={(v) => update({ fallDetection: v })} />
        {deviceMode && <Toggle label="Phone sensors as backup" sub="Also watch with the phone IMU" value={s.phoneImuBackup} onChange={(v) => update({ phoneImuBackup: v })} />}
        <Text style={T.mut}>Sensitivity</Text>
        <Chips options={SENSITIVITY} value={s.fallSensitivity} onChange={(v) => update({ fallSensitivity: v })} />
        <Toggle label="Shake phone for SOS" sub="Shake hard 5 times to start the alert countdown" value={s.shakeSOS} onChange={(v) => update({ shakeSOS: v })} />
        {motion && (
          <View style={{ gap: 6 }}>
            <Text style={T.mut}>Live motion: {fixed(motion.m, 2, ' g')} · rotation {fixed(motion.gyro, 1, ' rad/s')}</Text>
            <Meter value={motion.m} max={3} color={motion.m > 2 ? C.red : motion.m < 0.5 ? C.orange : C.green} />
          </View>
        )}
        <Button label="Test fall alert" icon="test-tube" variant="outline" onPress={() => safety.startCountdown('fall', 'Test fall alert')} />
      </Card>

      <Card title="My location" icon="crosshairs-gps" color={C.green}>
        <Toggle label="Share location with server" sub="Used by SOS and live tracking" value={s.trackLocation} onChange={(v) => update({ trackLocation: v })} />
        {pos ? (
          <>
            <Text style={T.body}>{address || 'Looking up address…'}</Text>
            <Row icon="map-marker" label="Coordinates" value={`${pos.latitude.toFixed(5)}, ${pos.longitude.toFixed(5)}`} />
            <Row icon="target" label="Accuracy" value={`±${Math.round(pos.accuracy || 0)} m`} />
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Button style={{ flex: 1 }} label="Speak" icon="volume-high" onPress={() => say(address ? `You are near ${address}` : 'Address unavailable', { force: true })} />
              <Button style={{ flex: 1 }} label="Share" icon="share-variant" variant="outline" onPress={shareLocation} />
            </View>
          </>
        ) : (
          <Text style={T.mut}>{s.trackLocation ? 'Waiting for GPS…' : 'Location sharing is off.'}</Text>
        )}
      </Card>

      <Card title="Emergency contacts" icon="account-group" right={<Text style={{ color: C.y, fontWeight: '700' }} onPress={() => router.push('/contacts')}>Manage</Text>}>
        {contacts.length ? (
          contacts.slice(0, 4).map((c) => (
            <Row
              key={c.id}
              icon="account"
              label={c.name}
              sub={`${c.relation || 'Contact'} · ${c.phone}`}
              right={<Button label="Call" icon="phone" style={{ minHeight: 44 }} onPress={() => Linking.openURL(`tel:${c.phone}`)} />}
            />
          ))
        ) : (
          <>
            <Text style={T.body}>Add at least one contact so SOS alerts reach someone.</Text>
            <Button label="Add contact" icon="account-plus" onPress={() => router.push('/contacts')} />
          </>
        )}
      </Card>
    </Screen>
  );
}

const st = StyleSheet.create({
  sos: { width: 190, height: 190, borderRadius: 95, backgroundColor: C.red, alignItems: 'center', justifyContent: 'center', gap: 2, borderWidth: 6, borderColor: '#ff8a82' },
  sosText: { color: '#fff', fontSize: 44, fontWeight: '900', letterSpacing: 4 },
  sosSub: { color: '#ffe3e1', fontSize: 13, fontWeight: '700' },
});
