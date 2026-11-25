import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Image, Linking, RefreshControl, Text, View } from 'react-native';

import { Card, Chips, Empty, Row, Screen, T } from '../components/ui';
import { api } from '../lib/api';
import { ago } from '../lib/format';
import { say } from '../lib/speech';
import { C, eventIcon, severityColor } from '../lib/theme';

const TABS = [
  { value: 'events', label: 'Events', icon: 'bell' },
  { value: 'vision', label: 'Vision', icon: 'eye' },
  { value: 'sos', label: 'SOS', icon: 'alarm-light' },
];

export default function History() {
  const [tab, setTab] = useState('events');
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (which = tab) => {
    setLoading(true);
    try {
      const path = { events: '/events/?limit=100', vision: '/vision/history/?limit=50', sos: '/sos/' }[which];
      setItems(await api.get(path));
      if (which === 'events') api.post('/events/ack_all/').catch(() => {});
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [tab]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  return (
    <Screen refreshControl={<RefreshControl refreshing={loading} tintColor={C.y} onRefresh={() => load()} />}>
      <Chips options={TABS} value={tab} onChange={(v) => { setTab(v); setItems([]); load(v); }} />
      {!items.length && !loading && <Empty text="Nothing here yet" />}
      {tab === 'events' &&
        items.map((e) => (
          <Card key={e.id} style={{ gap: 4 }}>
            <Row icon={eventIcon[e.kind] || 'information'} color={severityColor(e.severity)} label={e.message} sub={`${e.kind_display} · ${e.source} · ${ago(e.created_at)}`} />
          </Card>
        ))}
      {tab === 'vision' &&
        items.map((v) => (
          <Card key={v.id}>
            <View style={{ flexDirection: 'row', gap: 12 }}>
              {v.image ? <Image source={{ uri: v.image }} style={{ width: 72, height: 72, borderRadius: 10 }} /> : null}
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={T.body} onPress={() => say(v.summary, { force: true })}>{v.summary}</Text>
                <Text style={T.mut}>{v.task} · {v.source} · {ago(v.created_at)} · {v.latency_ms} ms</Text>
              </View>
            </View>
          </Card>
        ))}
      {tab === 'sos' &&
        items.map((a) => (
          <Card key={a.id} title={a.trigger_display} icon="alarm-light" color={a.status === 'active' ? C.red : C.mut}>
            <Row icon="flag" label="Status" value={a.status} />
            <Row icon="clock-outline" label="When" value={ago(a.created_at)} />
            {a.maps_url ? <Text style={{ color: C.y, fontWeight: '700' }} onPress={() => Linking.openURL(a.maps_url)}>Open location</Text> : null}
          </Card>
        ))}
    </Screen>
  );
}
