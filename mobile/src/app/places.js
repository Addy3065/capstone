import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';

import { Button, Card, Chips, Empty, Field, Icon, Screen, T } from '../components/ui';
import { api } from '../lib/api';
import { bearing, distanceM, formatDistance, spokenDistance } from '../lib/geo';
import { compass, currentPosition, describePlace } from '../lib/location';
import { useSafety } from '../lib/safety';
import { buzz, say } from '../lib/speech';
import { C } from '../lib/theme';

export const KINDS = [
  { value: 'home', label: 'Home', icon: 'home' },
  { value: 'work', label: 'Work', icon: 'briefcase' },
  { value: 'transit', label: 'Bus stop', icon: 'bus-stop' },
  { value: 'shop', label: 'Shop', icon: 'store' },
  { value: 'health', label: 'Hospital', icon: 'hospital-building' },
  { value: 'other', label: 'Other', icon: 'map-marker' },
];
const kindIcon = (k) => KINDS.find((x) => x.value === k)?.icon || 'map-marker';

export default function Places() {
  const router = useRouter();
  const { position } = useSafety();
  const [places, setPlaces] = useState([]);
  const [name, setName] = useState('');
  const [kind, setKind] = useState('home');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const here = position?.coords;

  const load = useCallback(() => api.get('/places/').then(setPlaces).catch((e) => setError(e.message)), []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      say('Saving this place');
      const pos = await currentPosition();
      const { latitude, longitude } = pos.coords;
      const address = await describePlace(latitude, longitude);
      const label = name.trim() || KINDS.find((k) => k.value === kind).label;
      await api.post('/places/', { name: label, kind, latitude, longitude, address });
      buzz.success();
      say(`${label} saved`);
      setName('');
      load();
    } catch (e) {
      setError(e.message);
      say(e.message);
    } finally {
      setBusy(false);
    }
  };

  const remove = (p) =>
    Alert.alert('Delete place?', p.name, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => api.del(`/places/${p.id}/`).then(load).catch(() => {}) },
    ]);

  const withDistance = places
    .map((p) => ({ ...p, d: here ? distanceM(here, p) : null, b: here ? bearing(here, p) : null }))
    .sort((a, b) => (a.d ?? 0) - (b.d ?? 0));

  const readAll = () =>
    say(
      withDistance.length
        ? withDistance.map((p) => (p.d != null ? `${p.name}, ${spokenDistance(p.d)} ${compass(p.b)}` : p.name)).join('. ')
        : 'No saved places yet',
      { force: true },
    );

  return (
    <Screen padTop={false}>
      <Card title="Save where I am" icon="map-marker-plus" color={C.green}>
        <Chips options={KINDS} value={kind} onChange={setKind} scroll />
        <Field label="Name (optional)" value={name} onChangeText={setName} placeholder="e.g. Grandma's house" />
        {error && <Text style={{ color: C.red }}>{error}</Text>}
        <Button label="Save current location" icon="content-save" onPress={save} loading={busy} />
      </Card>

      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Text style={[T.h2, { flex: 1 }]}>My places</Text>
        <Button label="Read all" icon="volume-high" variant="ghost" style={{ minHeight: 42 }} onPress={readAll} />
      </View>

      {withDistance.length ? (
        withDistance.map((p) => (
          <Pressable
            key={p.id}
            style={({ pressed }) => [st.place, pressed && { opacity: 0.7 }]}
            onPress={() => router.push(`/guide?id=${p.id}`)}
            onLongPress={() => remove(p)}
            accessibilityRole="button"
            accessibilityLabel={`${p.name}${p.d != null ? `, ${spokenDistance(p.d)} ${compass(p.b)}` : ''}. Tap to start walking guide. Long press to delete.`}
          >
            <View style={st.placeIcon}><Icon name={kindIcon(p.kind)} size={26} color={C.y} /></View>
            <View style={{ flex: 1 }}>
              <Text style={T.h2}>{p.name}</Text>
              <Text style={T.mut} numberOfLines={1}>{p.address || `${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}`}</Text>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={{ color: C.fg, fontWeight: '800', fontSize: 16 }}>{formatDistance(p.d)}</Text>
              {p.b != null && <Text style={T.mut}>{compass(p.b)}</Text>}
            </View>
            <Icon name="navigation-variant" size={24} color={C.y} />
          </Pressable>
        ))
      ) : (
        <Empty icon="map-marker-star" text="Save places you visit often. Then tap a place for spoken walking directions." />
      )}
    </Screen>
  );
}

const st = StyleSheet.create({
  place: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: C.card, borderRadius: 16, padding: 14, borderWidth: 1, borderColor: C.border },
  placeIcon: { width: 46, height: 46, borderRadius: 14, backgroundColor: '#2b2500', alignItems: 'center', justifyContent: 'center' },
});
