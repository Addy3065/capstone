import * as Battery from 'expo-battery';
import { LinearGradient } from 'expo-linear-gradient';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';

import { Banner, Button, Card, Empty, Icon, Pill, Row, Screen, SectionTitle, T, Tile } from '../../components/ui';
import { api } from '../../lib/api';
import { ago, fixed } from '../../lib/format';
import { describeHere } from '../../lib/location';
import { useSafety } from '../../lib/safety';
import { buzz, say } from '../../lib/speech';
import { useApp } from '../../lib/store';
import { C, eventIcon, severityColor } from '../../lib/theme';

const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};

export default function Home() {
  const { settings } = useApp();
  const safety = useSafety();
  const router = useRouter();
  const [battery, setBattery] = useState(-1);
  const [dash, setDash] = useState(null);
  const [where, setWhere] = useState(null);
  const [locating, setLocating] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const deviceMode = settings.mode === 'device';
  const name = dash?.user?.profile?.full_name || settings.user?.profile?.full_name || settings.user?.username || '';
  const { server } = safety;

  const load = useCallback(async () => {
    Battery.getBatteryLevelAsync().then(setBattery).catch(() => {});
    try {
      setDash(await api.get('/dashboard/'));
    } catch {}
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
      const id = setInterval(load, 8000);
      return () => clearInterval(id);
    }, [load]),
  );

  const go = (path) => router.push(path);
  const vision = (task) => go(`/vision?task=${task}&auto=1&t=${Date.now()}`);

  const whereAmI = async () => {
    setLocating(true);
    say('Finding your location');
    try {
      const here = await describeHere(deviceMode ? dash?.device : null);
      setWhere(here);
      say(here.text);
    } catch (e) {
      say(e.message);
      setWhere({ text: e.message, source: '' });
    } finally {
      setLocating(false);
    }
  };

  const dev = dash?.device;
  const today = dash?.today || {};
  const statuses = [
    { label: server.online === false ? 'Offline' : server.online ? 'Online' : 'Server…', icon: 'server', ok: server.online },
    { label: 'Fall watch', icon: 'human-handsdown', ok: deviceMode ? !!dev?.is_online || safety.motionOn : safety.motionOn },
    { label: safety.position ? `GPS ±${Math.round(safety.position.coords.accuracy || 0)}m` : 'GPS…', icon: 'crosshairs-gps', ok: !!safety.position },
    { label: battery >= 0 ? `${Math.round(battery * 100)}%` : 'Battery', icon: 'cellphone', ok: battery < 0 || battery > 0.2 },
  ];
  if (deviceMode) statuses.push({ label: dev ? (dev.is_online ? 'Glasses' : 'Glasses off') : 'No glasses', icon: 'glasses', ok: !!dev?.is_online });

  return (
    <Screen
      title={name ? `${greeting()}, ${name.split(' ')[0]}` : greeting()}
      subtitle={new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}
      right={<Pill text={deviceMode ? 'GLASSES' : 'PHONE'} icon={deviceMode ? 'glasses' : 'cellphone'} color={deviceMode ? C.blue : C.y} />}
      refreshControl={<RefreshControl refreshing={refreshing} tintColor={C.y} onRefresh={async () => { setRefreshing(true); await Promise.all([load(), safety.checkServer()]); setRefreshing(false); }} />}
    >
      {server.online === false && (
        <Banner title="Can't reach the server" text={server.detail || 'Vision features need the server.'} action="Fix" onAction={() => go('/diagnostics')} />
      )}
      {server.online && server.vision && !server.vision.ready && (
        <Banner icon="progress-download" color={C.orange} title="AI models are loading" text="The first scan may take up to a minute." />
      )}
      {safety.activeSOS && (
        <Banner icon="alarm-light" title="Emergency alert active" text={`Contacts notified · ${safety.activeSOS.trigger_display}`} action="I'm safe" onAction={safety.cancelSOS} />
      )}

      <Pressable onPress={() => { buzz.medium(); vision('detect'); }} accessibilityRole="button" accessibilityLabel="Describe surroundings. Opens the camera and tells you what is in front of you.">
        {({ pressed }) => (
          <LinearGradient colors={['#FFD60A', '#FFB800']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[st.hero, pressed && { opacity: 0.85 }]}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={st.heroTitle}>Describe surroundings</Text>
              <Text style={st.heroSub}>Objects, direction and distance</Text>
            </View>
            <View style={st.heroIcon}><Icon name="eye" size={40} color={C.y} /></View>
          </LinearGradient>
        )}
      </Pressable>

      <View style={st.grid}>
        <Tile label="Read text" sub="Signs & labels" icon="text-recognition" color={C.blue} onPress={() => vision('ocr')} />
        <Tile label="Find object" sub="Guide me to it" icon="magnify-scan" color="#BF5AF2" onPress={() => go(`/vision?task=find&t=${Date.now()}`)} />
      </View>
      <View style={st.grid}>
        <Tile label="Money" sub="Rupee notes" icon="cash" color={C.green} onPress={() => vision('money')} />
        <Tile label="Color" sub="Clothes & light" icon="palette" color="#FF6FB5" onPress={() => vision('color')} />
        <Tile label="Who's here" sub="Known faces" icon="account-group" color={C.blue} onPress={() => vision('people')} />
      </View>
      <View style={st.grid}>
        <Tile label={locating ? 'Locating…' : 'Where am I?'} sub="Speak my location" icon="map-marker-radius" color={C.green} onPress={whereAmI} />
        <Tile label="Walking guide" sub="Saved places" icon="navigation-variant" color={C.orange} onPress={() => go('/places')} />
      </View>

      <Pressable
        style={({ pressed }) => [st.sos, pressed && { transform: [{ scale: 0.98 }] }]}
        onPress={() => safety.startCountdown('app', 'SOS button pressed', 3)}
        onLongPress={() => safety.fire('app')}
        accessibilityRole="button"
        accessibilityLabel="Emergency SOS. Tap for 3 second countdown, hold to send immediately."
      >
        <Icon name="alarm-light" size={34} color="#fff" />
        <View style={{ flex: 1 }}>
          <Text style={st.sosTitle}>Emergency SOS</Text>
          <Text style={st.sosSub}>Tap: 3 s countdown · Hold: send now</Text>
        </View>
        <Icon name="chevron-right" size={28} color="#fff" />
      </Pressable>

      {where && (
        <Card title="Your location" icon="map-marker" color={C.green}>
          <Text style={T.body}>{where.text}</Text>
          {where.source ? <Text style={T.mut}>Source: {where.source}</Text> : null}
        </Card>
      )}

      <View style={st.statusRow}>
        {statuses.map((s) => (
          <Pill key={s.icon} text={s.label} icon={s.icon} color={s.ok ? C.green : s.ok === null || s.ok === undefined ? C.mut : C.red} />
        ))}
      </View>

      {deviceMode && (
        <Card title={dev ? dev.name : 'Smart glasses'} icon="glasses" color={C.blue} right={dev ? <Pill text={dev.is_online ? 'ONLINE' : 'OFFLINE'} color={dev.is_online ? C.green : C.red} /> : null}>
          {dev ? (
            <>
              <Row icon="battery" label="Battery" value={fixed(dev.battery_percent, 0, '%')} />
              <Row icon="signal-distance-variant" label="Obstacle ahead" value={fixed(dev.distance_cm, 0, ' cm')} />
              <Row icon="satellite-variant" label="GPS" value={dev.gps_fix ? 'Fix' : 'Searching'} sub={`Seen ${ago(dev.last_seen)}`} />
            </>
          ) : (
            <Button label="Pair your glasses" icon="link-variant" variant="outline" onPress={() => go('/device')} />
          )}
        </Card>
      )}

      <SectionTitle>Today</SectionTitle>
      <View style={st.stats}>
        {[
          ['eye', today.detections, 'Scans', C.y],
          ['text-recognition', today.texts_read, 'Reads', C.blue],
          ['alert-octagon', today.obstacles, 'Obstacles', C.orange],
          ['human-handsdown', today.falls, 'Falls', C.red],
        ].map(([icon, n, label, color]) => (
          <View key={label} style={st.stat} accessible accessibilityLabel={`${n ?? 0} ${label}`}>
            <Icon name={icon} size={20} color={color} />
            <Text style={st.statNum}>{n ?? 0}</Text>
            <Text style={T.mut}>{label}</Text>
          </View>
        ))}
      </View>

      <Tile wide label="Medical ID" sub="Show to responders: blood group, conditions, contacts" icon="medical-bag" color={C.red} onPress={() => go('/medical')} />

      <SectionTitle right={<Text style={{ color: C.y, fontWeight: '700' }} onPress={() => go('/history')}>See all</Text>}>Recent activity</SectionTitle>
      <Card>
        {dash?.recent?.length ? (
          dash.recent.slice(0, 6).map((e) => (
            <Row key={e.id} icon={eventIcon[e.kind] || 'information'} color={severityColor(e.severity)} label={e.message} sub={`${e.kind_display} · ${e.source} · ${ago(e.created_at)}`} />
          ))
        ) : (
          <Empty text={server.online === false ? 'Server offline' : 'No activity yet'} />
        )}
      </Card>
    </Screen>
  );
}

const st = StyleSheet.create({
  hero: { borderRadius: 24, padding: 22, flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 120 },
  heroTitle: { color: '#000', fontSize: 24, fontWeight: '900' },
  heroSub: { color: '#3a3000', fontSize: 15, fontWeight: '600' },
  heroIcon: { width: 70, height: 70, borderRadius: 22, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center' },
  grid: { flexDirection: 'row', gap: 12 },
  sos: { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: C.red, borderRadius: 20, padding: 18, minHeight: 84 },
  sosTitle: { color: '#fff', fontSize: 21, fontWeight: '900' },
  sosSub: { color: '#ffe0de', fontSize: 14, fontWeight: '600' },
  statusRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stats: { flexDirection: 'row', gap: 10 },
  stat: { flex: 1, backgroundColor: C.card, borderRadius: 16, paddingVertical: 14, alignItems: 'center', gap: 4, borderWidth: 1, borderColor: C.border },
  statNum: { color: C.fg, fontSize: 24, fontWeight: '900' },
});
