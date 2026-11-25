import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import * as Location from 'expo-location';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Button, Card, Empty, Icon, Row, Screen, T } from '../components/ui';
import { api } from '../lib/api';
import { bearing, clockOf, distanceM, formatDistance, relative, spokenDistance, turnHint } from '../lib/geo';
import { ensureLocationPermission } from '../lib/location';
import { buzz, say } from '../lib/speech';
import { C } from '../lib/theme';

export default function Guide() {
  const { id } = useLocalSearchParams();
  const router = useRouter();
  const [place, setPlace] = useState(null);
  const [pos, setPos] = useState(null);
  const [heading, setHeading] = useState(null);
  const [error, setError] = useState(null);
  const last = useRef({ at: 0, clock: null, aligned: false, arrived: false });

  useEffect(() => {
    api.get(`/places/${id}/`).then(setPlace).catch((e) => setError(e.message));
  }, [id]);

  useEffect(() => {
    let subs = [];
    let stopped = false;
    activateKeepAwakeAsync('guide').catch(() => {});
    (async () => {
      if (!(await ensureLocationPermission())) return setError('Location permission is needed for the walking guide.');
      const p = await Location.watchPositionAsync({ accuracy: Location.Accuracy.BestForNavigation, timeInterval: 2000, distanceInterval: 1 }, setPos);
      const h = await Location.watchHeadingAsync((v) => setHeading(v.trueHeading >= 0 ? v.trueHeading : v.magHeading)).catch(() => null);
      subs = [p, h].filter(Boolean);
      if (stopped) subs.forEach((s) => s.remove());
    })().catch((e) => setError(e.message));
    return () => {
      stopped = true;
      subs.forEach((s) => s.remove());
      deactivateKeepAwake('guide').catch(() => {});
    };
  }, []);

  const here = pos?.coords;
  const dist = here && place ? distanceM(here, place) : null;
  const target = here && place ? bearing(here, place) : null;
  const facing = heading ?? (here?.speed > 0.6 && here?.heading >= 0 ? here.heading : null);
  const rel = target != null && facing != null ? relative(target, facing) : null;
  const clock = rel != null ? clockOf(rel) : null;
  const arriveRadius = Math.max(12, Math.min(here?.accuracy || 12, 30));
  const arrived = dist != null && dist <= arriveRadius;

  const instruction = () => {
    if (dist == null) return 'Waiting for GPS';
    if (rel == null) return `${place.name} is ${spokenDistance(dist)} away. Turn slowly so I can find your direction.`;
    return `${place.name}, ${spokenDistance(dist)}, at ${clock} o'clock, ${turnHint(rel)}.`;
  };

  useEffect(() => {
    if (!place || dist == null) return;
    if (arrived) {
      if (!last.current.arrived) {
        last.current.arrived = true;
        buzz.success();
        say(`You have arrived at ${place.name}.`, { force: true });
      }
      return;
    }
    last.current.arrived = false;
    const now = Date.now();
    const aligned = rel != null && Math.abs(rel) < 15;
    if (aligned && !last.current.aligned) buzz.medium();
    const clockJump = clock != null && last.current.clock != null && Math.min(Math.abs(clock - last.current.clock), 12 - Math.abs(clock - last.current.clock)) >= 2;
    if (now - last.current.at > 15000 || clockJump) {
      say(instruction());
      last.current.at = now;
      last.current.clock = clock;
    }
    last.current.aligned = aligned;
  });

  if (error) return <Screen padTop={false}><Empty icon="alert-circle" text={error} /></Screen>;
  if (!place) return <Screen padTop={false}><Empty icon="map-search" text="Loading place…" /></Screen>;

  return (
    <Screen padTop={false}>
      <Text style={st.name} accessibilityRole="header">{place.name}</Text>
      {place.address ? <Text style={[T.mut, { textAlign: 'center' }]}>{place.address}</Text> : null}

      <View style={st.compass} accessible accessibilityLabel={arrived ? 'Arrived' : instruction()}>
        {arrived ? (
          <Icon name="flag-checkered" size={110} color={C.green} />
        ) : (
          <View style={{ transform: [{ rotate: `${rel ?? 0}deg` }] }}>
            <Icon name="navigation" size={130} color={rel == null ? C.mut : Math.abs(rel) < 15 ? C.green : C.y} />
          </View>
        )}
      </View>

      <Text style={st.distance}>{arrived ? 'Arrived' : formatDistance(dist)}</Text>
      <Text style={st.hint}>{arrived ? `You are at ${place.name}` : rel == null ? 'Finding direction…' : `${clock} o'clock · ${turnHint(rel)}`}</Text>

      <Card>
        <Row icon="crosshairs-gps" label="GPS accuracy" value={here ? `±${Math.round(here.accuracy || 0)} m` : '…'} />
        <Row icon="compass" label="Facing" value={facing != null ? `${Math.round(facing)}°` : 'unknown'} />
      </Card>
      <Button big label="Speak directions" icon="volume-high" onPress={() => say(arrived ? `You are at ${place.name}` : instruction(), { force: true })} />
      <Button label="Stop guide" icon="stop-circle" variant="outline" color={C.red} onPress={() => router.back()} />
      <Text style={[T.mut, { textAlign: 'center' }]}>Straight-line guidance. Always use your cane or guide dog and take care at crossings.</Text>
    </Screen>
  );
}

const st = StyleSheet.create({
  name: { color: C.fg, fontSize: 28, fontWeight: '900', textAlign: 'center' },
  compass: { alignSelf: 'center', width: 230, height: 230, borderRadius: 115, borderWidth: 3, borderColor: C.border, backgroundColor: C.card, alignItems: 'center', justifyContent: 'center', marginVertical: 8 },
  distance: { color: C.fg, fontSize: 52, fontWeight: '900', textAlign: 'center' },
  hint: { color: C.y, fontSize: 20, fontWeight: '700', textAlign: 'center' },
});
