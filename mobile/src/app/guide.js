import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Location from 'expo-location';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import GlassesFeed from '../components/GlassesFeed';
import { Button, Card, Empty, Row, Screen, T } from '../components/ui';
import { api } from '../lib/api';
import { useSafety } from '../lib/safety';
import { bearing, distanceM, distanceToPath, formatDistance, relative, spokenDistance, spokenDuration, turnHint } from '../lib/geo';
import { ensureLocationPermission } from '../lib/location';
import { buzz, say } from '../lib/speech';
import { C } from '../lib/theme';
import { useWalkGuide } from '../lib/useWalkGuide';
import { levelColor } from '../lib/vision';

const PREPARE_M = 40; // "In 40 meters, turn left"
const OFF_ROUTE_M = 30;
const LEVEL = { stop: 'Stop', caution: 'Caution', clear: 'Path clear' };

const pt = (s) => ({ latitude: s.lat, longitude: s.lng });

// Turn-by-turn walking navigation on OpenStreetMap footpaths, with live camera hazard guidance running
// the whole way: obstacles, steps, curbs and open drains cut in over the directions.
export default function Guide() {
  const params = useLocalSearchParams();
  const router = useRouter();
  const [permission, requestPermission] = useCameraPermissions();
  const { cam, walk, looping, start, stop, pictureSize, pickSize, source } = useWalkGuide({ hazardsOnly: true });
  const [saved, setSaved] = useState(null);
  const [pos, setPos] = useState(null);
  const [route, setRoute] = useState(null);
  const [next, setNext] = useState(1);
  const [arrived, setArrived] = useState(false);
  const [focused, setFocused] = useState(false);
  const { sos } = useSafety();
  const [camReady, setCamReady] = useState(false);
  const [error, setError] = useState(null);
  const heading = useRef(null);
  const nav = useRef({ warned: -1, off: 0, lastPlan: 0, planning: false, arrived: false });

  const [picked] = useState(() => (params.lat ? { name: params.name || 'your destination', latitude: Number(params.lat), longitude: Number(params.lng) } : null));
  const dest = saved || picked;
  useEffect(() => {
    if (params.id) api.get(`/places/${params.id}/`).then(setSaved).catch((e) => setError(e.message));
  }, [params.id]);

  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => {
      setFocused(false);
      setCamReady(false);
      stop();
    };
  }, [stop]));

  useEffect(() => {
    let subs = [];
    let stopped = false;
    (async () => {
      if (!(await ensureLocationPermission())) return setError('Location permission is needed for navigation.');
      const p = await Location.watchPositionAsync({ accuracy: Location.Accuracy.BestForNavigation, timeInterval: 1000, distanceInterval: 1 }, setPos);
      const h = await Location.watchHeadingAsync((v) => { heading.current = v.trueHeading >= 0 ? v.trueHeading : v.magHeading; }).catch(() => null);
      subs = [p, h].filter(Boolean);
      if (stopped) subs.forEach((s) => s.remove());
    })().catch((e) => setError(e.message));
    return () => {
      stopped = true;
      subs.forEach((s) => s.remove());
    };
  }, []);

  // Which way to face for the first leg, as a clock hint relative to where the phone points.
  const facingHint = (here, r) => {
    const target = r.path[Math.min(3, r.path.length - 1)];
    if (heading.current == null || !target) return '';
    return `, ${turnHint(relative(bearing(here, { latitude: target[0], longitude: target[1] }), heading.current))}`;
  };

  const plan = async (here, reroute) => {
    const n = nav.current;
    if (n.planning) return;
    n.planning = true;
    n.lastPlan = Date.now();
    try {
      say(reroute ? 'You are off the route. Finding a new route.' : `Finding a walking route to ${dest.name}.`, { interrupt: !reroute });
      const r = await api.get(`/route/?from=${here.latitude},${here.longitude}&to=${dest.latitude},${dest.longitude}`, { timeout: 15000 });
      setRoute(r);
      setNext(1);
      setError(null);
      n.warned = -1;
      n.off = 0;
      const first = r.steps[0];
      const head = `${first.text}${facingHint(here, r)}`;
      say(reroute
        ? `New route. ${head}.`
        : `${dest.name}, ${spokenDistance(r.distance_m)}, ${spokenDuration(r.duration_s)}. ${head}. I will warn you about obstacles on the way.`);
    } catch (e) {
      setError(e.message);
      say(`Could not get a route. ${e.message}`);
    } finally {
      n.planning = false;
    }
  };

  // Hazard guidance starts by itself once there is a route and camera access (only once, so a pause sticks).
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!route || !permission?.granted || autoStarted.current || arrived) return undefined;
    autoStarted.current = true;
    const t = setTimeout(() => start(null), 1500);
    return () => clearTimeout(t);
  }, [route, permission?.granted, arrived, start]);

  // Every GPS fix: advance through maneuvers, pre-announce turns, detect arrival and leaving the route.
  useEffect(() => {
    const here = pos?.coords;
    const n = nav.current;
    if (!here || !dest || n.arrived || sos) return; // navigation pauses during an SOS
    if (!route) {
      if (!n.planning && Date.now() - n.lastPlan > 10000) plan(here, false);
      return;
    }
    const acc = Math.min(here.accuracy || 10, 25);
    const reach = Math.max(10, acc);
    if (distanceM(here, dest) <= Math.max(12, acc)) {
      n.arrived = true;
      setArrived(true);
      stop();
      buzz.success();
      say(`You have arrived at ${dest.name}.`, { force: true });
      return;
    }
    const steps = route.steps;
    // GPS can skip a maneuver; take the furthest of the next two that we have reached.
    let i = next;
    for (let k = Math.min(next + 1, steps.length - 2); k >= next; k -= 1) {
      if (k > 0 && distanceM(here, pt(steps[k])) <= reach) { i = k + 1; break; }
    }
    if (i !== next && i < steps.length) {
      const done = steps[i - 1];
      buzz.medium();
      say(`${done.text} now.${done.distance_m > 15 ? ` Then go ${spokenDistance(done.distance_m)}.` : ''}`);
      setNext(i);
      return;
    }
    const upcoming = steps[next];
    const d = upcoming ? distanceM(here, pt(upcoming)) : null;
    if (upcoming && upcoming.type !== 'arrive' && d <= PREPARE_M && d > reach + 5 && n.warned !== next) {
      n.warned = next;
      say(`In ${spokenDistance(d)}, ${upcoming.text.charAt(0).toLowerCase()}${upcoming.text.slice(1)}.`, { interrupt: false });
    }
    const off = distanceToPath(here, route.path) > Math.max(OFF_ROUTE_M, acc * 1.5);
    n.off = off ? n.off + 1 : 0;
    if (n.off >= 3 && Date.now() - n.lastPlan > 20000) plan(here, true);
  }, [pos, route, dest]); // eslint-disable-line react-hooks/exhaustive-deps

  const here = pos?.coords;
  const upcoming = route?.steps[next];
  const toTurn = here && upcoming ? distanceM(here, pt(upcoming)) : null;
  const left = here && dest ? distanceM(here, dest) : null;
  const headline = arrived ? `Arrived at ${dest?.name}` : !route ? 'Finding route…' : next <= 1 && toTurn > PREPARE_M ? route.steps[0].text : upcoming?.text;

  const repeat = () => {
    if (arrived) return say(`You are at ${dest.name}.`, { force: true });
    if (!route || !here) return say('Still finding your route.', { force: true });
    const turn = upcoming && upcoming.type !== 'arrive' ? `In ${spokenDistance(toTurn)}, ${upcoming.text.toLowerCase()}. ` : '';
    return say(`${turn}${dest.name} is ${spokenDistance(left)} away.`, { force: true });
  };

  if (!dest && (error || !params.id)) return <Screen padTop={false}><Empty icon="alert-circle" text={error || 'No destination chosen.'} /></Screen>;
  if (!dest) return <Screen padTop={false}><Empty icon="map-search" text="Loading destination…" /></Screen>;

  const level = walk?.level;
  return (
    <Screen padTop={false}>
      <View accessible accessibilityRole="header" accessibilityLabel={`${headline}. ${toTurn != null && !arrived ? `In ${spokenDistance(toTurn)}` : ''}`}>
        <Text style={st.to}>To {dest.name}</Text>
        <Text style={st.headline}>{headline}</Text>
        {!arrived && toTurn != null && upcoming?.type !== 'arrive' ? <Text style={st.dist}>in {formatDistance(toTurn)}</Text> : null}
      </View>

      {permission?.granted ? (
        <View style={[st.cam, looping && level && { borderColor: levelColor(level) }]}>
          {focused && !arrived && !sos && !(looping && source === 'glasses') && (
            <CameraView
              ref={cam}
              style={StyleSheet.absoluteFill}
              facing="back"
              animateShutter={false}
              pictureSize={pictureSize || undefined}
              onCameraReady={() => { setCamReady(true); pickSize(); }}
            />
          )}
          {focused && looping && source === 'glasses' && <GlassesFeed seq={walk?.seq} live={!!walk?.frame} />}
          <View style={[st.badge, level && { backgroundColor: levelColor(level) }]} accessible accessibilityLiveRegion="polite" accessibilityLabel={walk?.speak || 'Hazard guidance starting'}>
            <Text style={[st.badgeText, !level && { color: C.fg }]}>{looping ? (level ? LEVEL[level] : source === 'glasses' ? 'Watching with glasses' : 'Watching the path') : camReady ? 'Hazard guidance paused' : 'Camera starting'}</Text>
          </View>
        </View>
      ) : (
        <Card>
          <Text style={T.body}>Allow the camera so I can warn you about obstacles, steps and open drains while you walk.</Text>
          <Button label="Allow camera" icon="camera" onPress={requestPermission} />
        </Card>
      )}
      {walk && level !== 'clear' ? <Text style={[T.body, { color: levelColor(level) }]}>{walk.speak}</Text> : null}

      <Card style={{ gap: 0, paddingVertical: 4 }}>
        <Row icon="map-marker-distance" label="Remaining" value={left != null ? formatDistance(left) : '…'} />
        <Row icon="crosshairs-gps" label="GPS accuracy" value={here ? `±${Math.round(here.accuracy || 0)} m` : '…'} />
      </Card>
      {error ? <Text style={{ color: C.red, fontSize: 15 }}>{error}</Text> : null}

      <Button big label="Repeat direction" icon="volume-high" onPress={repeat} />
      {permission?.granted && !arrived ? (
        <Button
          label={looping ? 'Pause hazard guidance' : 'Resume hazard guidance'}
          icon={looping ? 'pause-circle' : 'eye'}
          variant="outline"
          onPress={() => (looping ? stop('Hazard guidance paused') : start('Hazard guidance on'))}
        />
      ) : null}
      <Button label="End navigation" icon="stop-circle" variant="outline" color={C.red} onPress={() => { stop(); say('Navigation ended'); router.back(); }} />
      <Text style={T.mut}>Walking route from {route?.provider || 'OpenStreetMap'}. Keep using your cane or guide dog and take care at crossings.</Text>
    </Screen>
  );
}

const st = StyleSheet.create({
  to: { color: C.mut, fontSize: 15, fontWeight: '600' },
  headline: { color: C.fg, fontSize: 30, fontWeight: '700', letterSpacing: -0.4, marginTop: 4 },
  dist: { color: C.y, fontSize: 22, fontWeight: '600', marginTop: 2 },
  cam: { height: 220, borderRadius: 14, overflow: 'hidden', backgroundColor: '#000', borderWidth: 2, borderColor: C.border },
  badge: { position: 'absolute', left: 10, top: 10, backgroundColor: C.card2, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6 },
  badgeText: { color: '#000', fontWeight: '700', fontSize: 15 },
});
