import * as Clipboard from 'expo-clipboard';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, Share, StyleSheet, Text, View } from 'react-native';

import { Banner, Button, Card, Chips, Empty, Icon, Row, Screen, T } from '../../components/ui';
import { api } from '../../lib/api';
import { quietDeviceVision, useSafety } from '../../lib/safety';
import { buzz, say, stopSpeaking } from '../../lib/speech';
import { useApp } from '../../lib/store';
import { C } from '../../lib/theme';
import { analyze, levelColor, proximityColor, walkFrame } from '../../lib/vision';

const MODES = [
  { value: 'walk', label: 'Walk', icon: 'walk' },
  { value: 'ocr', label: 'Read', icon: 'text-recognition' },
  { value: 'money', label: 'Money', icon: 'cash' },
  { value: 'color', label: 'Color', icon: 'palette' },
  { value: 'people', label: 'People', icon: 'account-group' },
];

const HINTS = {
  walk: 'Hold the phone at chest height, camera facing forward, then start',
  ocr: 'Hold text 20–40 cm away, then tap',
  money: 'Hold one note flat, fully in view, in good light',
  color: 'Point at clothing or an object up close',
  people: 'Point at faces. Add known people in Settings',
};

// How often an unchanged instruction is repeated while walking.
const REPEAT_MS = { stop: 3000, caution: 6000, clear: 15000 };
const LEVEL_LABEL = { stop: 'Stop', caution: 'Caution', clear: 'Clear' };

const pickMode = (task) => (task === 'detect' || task === 'scan' || task === 'find' ? 'walk' : MODES.some((m) => m.value === task) ? task : 'walk');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export default function Vision() {
  const params = useLocalSearchParams();
  const router = useRouter();
  const { settings, update } = useApp();
  const { server } = useSafety();
  const [permission, requestPermission] = useCameraPermissions();
  const cam = useRef(null);
  const busyRef = useRef(false);
  const loopRef = useRef(false);
  const memory = useRef({ key: '', lastSpoken: 0 });
  const handled = useRef('');
  const [mode, setMode] = useState(pickMode(params.task));
  const [modeParam, setModeParam] = useState(params.task);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [torch, setTorch] = useState(false);
  const [looping, setLooping] = useState(false);
  const [focused, setFocused] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [device, setDevice] = useState(null);
  const [cameras, setCameras] = useState([]);
  const [tick, setTick] = useState(0);
  const [walk, setWalk] = useState(null);
  const [pictureSize, setPictureSize] = useState(undefined);

  if (params.task !== modeParam) {
    setModeParam(params.task);
    if (params.task) setMode(pickMode(params.task));
  }

  const continuous = mode === 'walk';
  const wifi = cameras.find((c) => `cam:${c.id}` === settings.cameraSource);
  const glassesOk = settings.mode === 'device' && device?.is_online;
  const source = continuous ? 'phone' : wifi ? 'wifi' : settings.cameraSource === 'glasses' && glassesOk ? 'glasses' : 'phone';
  const canCapture = source !== 'phone' || ready;

  const stopLoop = useCallback((announce) => {
    if (!loopRef.current) return;
    loopRef.current = false;
    setLooping(false);
    deactivateKeepAwake('vision').catch(() => {});
    stopSpeaking();
    if (announce) say(announce);
  }, []);

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      api.get('/devices/').then((d) => setDevice(d?.[0] || null)).catch(() => {});
      api.get('/cameras/').then(setCameras).catch(() => {});
      return () => {
        setFocused(false);
        setReady(false);
        setTorch(false);
        stopLoop();
      };
    }, [stopLoop]),
  );

  useEffect(() => {
    if (!focused || source !== 'wifi' || busy) return undefined;
    const id = setInterval(() => setTick((t) => t + 1), 900);
    return () => clearInterval(id);
  }, [focused, source, busy]);

  const phoneCapture = useCallback(async (task) => {
    if (!cam.current) throw new Error('Camera is not ready yet.');
    const pic = await cam.current.takePictureAsync({ quality: 0.7, shutterSound: false });
    return analyze(task, pic.uri);
  }, []);

  const wifiCapture = useCallback(
    async (task) => {
      const res = await api.post(`/vision/${task}/`, { camera_id: wifi.id }, { timeout: 120000 });
      return { ...res, localUri: res.image };
    },
    [wifi],
  );

  const glassesCapture = useCallback(
    async (task) => {
      const started = Date.now();
      quietDeviceVision(30000);
      await api.post(`/devices/${device.id}/commands/`, { command: 'vision', payload: { task } });
      say('Capturing with glasses');
      for (let i = 0; i < 20; i += 1) {
        await wait(1500);
        const [latest] = await api.get('/vision/history/?limit=1');
        if (latest?.source === 'device' && new Date(latest.created_at).getTime() > started - 2000) {
          return { ...latest, speak: latest.summary, localUri: latest.image };
        }
      }
      throw new Error('Glasses did not respond in time.');
    },
    [device],
  );

  const grab = useCallback(
    (task) => (source === 'wifi' ? wifiCapture(task) : source === 'glasses' ? glassesCapture(task) : phoneCapture(task)),
    [source, wifiCapture, glassesCapture, phoneCapture],
  );

  const capture = useCallback(
    async (task) => {
      if (busyRef.current || !canCapture) return;
      busyRef.current = true;
      setBusy(true);
      setError(null);
      buzz.tap();
      say({ ocr: 'Reading', money: 'Checking the note', color: 'Checking color', people: 'Looking for faces' }[task] || 'Looking');
      try {
        const res = await grab(task);
        setResult(res);
        say(res.speak || res.summary);
        if (res.hazard) buzz.error();
        else buzz.success();
      } catch (e) {
        setError(e.message);
        say(e.message);
        buzz.error();
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [canCapture, grab],
  );

  const onCameraReady = async () => {
    setReady(true);
    if (pictureSize !== undefined) return;
    // Live guidance only needs a small frame; capturing one is much faster than a full photo.
    try {
      const sizes = (await cam.current?.getAvailablePictureSizesAsync()) || [];
      const dims = sizes
        .map((v) => ({ v, n: v.split('x').map(Number) }))
        .filter(({ n }) => n.length === 2 && Math.max(...n) >= 640)
        .sort((a, b) => a.n[0] * a.n[1] - b.n[0] * b.n[1]);
      setPictureSize(dims[0]?.v ?? null);
    } catch {
      setPictureSize(null);
    }
  };

  const walkShot = async () => {
    if (!cam.current) throw new Error('Camera is not ready yet.');
    const pic = await cam.current.takePictureAsync({ quality: 0.5, shutterSound: false });
    return pic.uri;
  };

  const handleWalk = (res) => {
    const m = memory.current;
    const now = Date.now();
    const changed = res.key !== m.key;
    if (changed || now - m.lastSpoken > REPEAT_MS[res.level]) {
      if (res.level === 'stop') buzz.error();
      else if (res.level === 'caution' && changed) buzz.warning();
      // A new stop always cuts in; other updates wait for the current sentence unless something changed.
      say(res.level === 'clear' && !changed ? 'Clear' : res.speak, { interrupt: changed || res.level === 'stop' });
      m.lastSpoken = now;
    }
    m.key = res.key;
  };

  // Frames flow continuously: the next one is captured while the previous one is being analysed.
  const loop = async () => {
    let inFlight = null;
    while (loopRef.current) {
      try {
        const uri = await walkShot();
        if (inFlight) await inFlight;
        if (!loopRef.current) break;
        inFlight = walkFrame(uri)
          .then((res) => {
            if (!loopRef.current) return;
            setWalk(res);
            setError(null);
            handleWalk(res);
          })
          .catch(async (e) => {
            setError(e.message);
            if (loopRef.current && Date.now() - memory.current.lastSpoken > 6000) {
              say('Connection slow. Walk carefully.', { interrupt: false });
              memory.current.lastSpoken = Date.now();
            }
            await wait(1500);
          });
      } catch (e) {
        setError(e.message);
        await wait(1000);
      }
    }
  };

  const startLoop = () => {
    if (!canCapture) return;
    loopRef.current = true;
    memory.current = { key: '', lastSpoken: 0 };
    setWalk(null);
    setLooping(true);
    activateKeepAwakeAsync('vision').catch(() => {});
    say('Walking guidance on. Hold the phone at chest height.');
    setTimeout(loop, 800);
  };

  const actions = useRef({});
  useEffect(() => {
    actions.current = { capture, startLoop };
  });

  useEffect(() => {
    const key = `${params.task}-${params.t}`;
    const task = pickMode(params.task);
    if (!params.auto || !focused || handled.current === key || !canCapture) return undefined;
    handled.current = key;
    const t = setTimeout(() => (task === 'walk' ? actions.current.startLoop() : actions.current.capture(task)), 500);
    return () => clearTimeout(t);
  }, [params.auto, params.task, params.t, focused, canCapture]);

  useEffect(() => () => {
    loopRef.current = false;
    deactivateKeepAwake('vision').catch(() => {});
  }, []);

  const changeMode = (m) => {
    stopLoop();
    setMode(m);
    setResult(null);
    setWalk(null);
    setError(null);
    say(MODES.find((x) => x.value === m).label);
  };

  const onPress = () => {
    if (continuous) return looping ? stopLoop('Walking guidance off') : startLoop();
    return capture(mode);
  };

  const sources = [{ value: 'phone', label: 'Phone', icon: 'cellphone' }];
  if (settings.mode === 'device' && device) sources.push({ value: 'glasses', label: glassesOk ? 'Glasses' : 'Glasses (off)', icon: 'glasses' });
  cameras.forEach((c) => sources.push({ value: `cam:${c.id}`, label: c.name, icon: 'cctv' }));
  const sourceValue = source === 'wifi' ? settings.cameraSource : source;

  const granted = permission?.granted;
  const mainLabel = continuous
    ? looping ? 'Stop guidance' : 'Start walking guidance'
    : busy ? 'Working…' : MODES.find((m) => m.value === mode).label;

  return (
    <Screen title="Vision" subtitle={HINTS[mode]} right={busy ? <ActivityIndicator color={C.y} /> : null}>
      {server.online === false && <Banner title="Server offline" text="Vision needs the server. Open Settings → Run connection test." />}
      <Chips options={MODES} value={mode} onChange={changeMode} />

      {!continuous && (
        <View style={{ gap: 6 }}>
          <Text style={T.mut}>Camera</Text>
          <Chips
            scroll
            value={sourceValue}
            onChange={(v) => {
              stopLoop();
              if (v === 'add') return router.push('/cameras');
              if (v === 'glasses' && !glassesOk) say('Glasses are offline. Using the phone camera.');
              return update({ cameraSource: v });
            }}
            options={[...sources, { value: 'add', label: 'Add camera', icon: 'plus' }]}
          />
        </View>
      )}

      {source === 'phone' && !granted && (
        <Card title="Camera permission" icon="camera">
          <Text style={T.body}>Allow camera access so the app can guide you while walking and read text.</Text>
          <Button label="Allow camera" icon="camera" onPress={requestPermission} />
        </Card>
      )}

      {source === 'phone' && granted && (
        <Pressable style={[st.camWrap, looping && { borderColor: levelColor(walk?.level) }]} onPress={onPress} accessibilityRole="button" accessibilityLabel={`Phone camera. ${mainLabel}`}>
          {focused && (
            <CameraView
              ref={cam}
              style={StyleSheet.absoluteFill}
              facing="back"
              enableTorch={torch}
              animateShutter={false}
              pictureSize={continuous && pictureSize ? pictureSize : undefined}
              onCameraReady={onCameraReady}
            />
          )}
          <CamOverlay busy={busy} looping={looping} walk={looping ? walk : null} torch={torch} onTorch={() => setTorch((t) => !t)} />
          {!ready && focused && <ActivityIndicator style={StyleSheet.absoluteFill} color={C.y} />}
        </Pressable>
      )}

      {source === 'wifi' && (
        <Pressable style={[st.camWrap, looping && { borderColor: C.blue }]} onPress={onPress} accessibilityRole="button" accessibilityLabel={`${wifi.name}. ${mainLabel}`}>
          {focused && <Image source={{ uri: `${wifi.snapshot_url}?t=${tick}` }} style={StyleSheet.absoluteFill} resizeMode="cover" fadeDuration={0} />}
          <CamOverlay busy={busy} label={wifi.name} />
        </Pressable>
      )}

      {source === 'glasses' && (
        <Card title={device?.name || 'Smart glasses'} icon="glasses" color={C.blue}>
          <Text style={T.body}>Capture uses the camera on your glasses. The result is also spoken through the glasses speaker.</Text>
        </Card>
      )}

      <Button
        big
        label={mainLabel}
        icon={continuous ? (looping ? 'stop-circle' : 'play-circle') : MODES.find((m) => m.value === mode).icon}
        color={looping ? C.red : C.y}
        textColor={looping ? '#fff' : '#000'}
        onPress={onPress}
        disabled={(busy && !continuous) || !canCapture || (source === 'phone' && !granted)}
      />

      {continuous && walk && <WalkCard walk={walk} />}

      {error && <Banner title="Something went wrong" text={error} />}

      {result && !continuous ? (
        <ResultView result={result} onClear={() => setResult(null)} />
      ) : !looping && !walk ? (
        <Empty icon={MODES.find((m) => m.value === mode).icon} text={HINTS[mode]} />
      ) : null}

      {mode === 'people' && (
        <Button label="Manage known people" icon="account-cog" variant="ghost" onPress={() => router.push('/people')} />
      )}
    </Screen>
  );
}

function CamOverlay({ busy, looping, walk, torch, onTorch, label }) {
  const color = levelColor(walk?.level);
  return (
    <>
      <View style={st.camTop}>
        {(busy || looping || label) && (
          <View style={[st.camBadge, looping && walk && { backgroundColor: color }]}>
            <Icon name={looping ? 'walk' : busy ? 'progress-clock' : 'cctv'} size={16} color="#000" />
            <Text style={{ color: '#000', fontWeight: '700' }}>{looping ? (walk ? LEVEL_LABEL[walk.level].toUpperCase() : 'STARTING') : busy ? 'ANALYZING' : label}</Text>
          </View>
        )}
        <View style={{ flex: 1 }} />
        {onTorch && (
          <Pressable onPress={onTorch} style={st.torch} accessibilityRole="button" accessibilityLabel={torch ? 'Turn light off' : 'Turn light on'}>
            <Icon name={torch ? 'flashlight-off' : 'flashlight'} size={22} color="#fff" />
          </Pressable>
        )}
      </View>
      {walk?.objects?.filter((o) => o.in_path).map((o, i) => (
        <View key={i} style={[st.box, { borderColor: proximityColor(o.proximity), left: `${o.box[0] * 100}%`, top: `${o.box[1] * 100}%`, width: `${(o.box[2] - o.box[0]) * 100}%`, height: `${(o.box[3] - o.box[1]) * 100}%` }]} />
      ))}
      {walk?.tactile && (
        <View style={[st.box, { borderColor: C.y, borderStyle: 'dashed', left: `${walk.tactile.box[0] * 100}%`, top: `${walk.tactile.box[1] * 100}%`, width: `${(walk.tactile.box[2] - walk.tactile.box[0]) * 100}%`, height: `${(walk.tactile.box[3] - walk.tactile.box[1]) * 100}%` }]} />
      )}
    </>
  );
}

function WalkCard({ walk }) {
  const color = levelColor(walk.level);
  const path = (walk.objects || []).filter((o) => o.in_path).slice(0, 3);
  return (
    <Card style={{ borderColor: color }}>
      <View accessible accessibilityLiveRegion="polite" accessibilityLabel={walk.speak} style={{ gap: 4 }}>
        <Text style={[st.level, { color }]}>{LEVEL_LABEL[walk.level]}</Text>
        <Text style={[T.body, { fontSize: 19, lineHeight: 26 }]}>{walk.speak}</Text>
      </View>
      {path.map((o, i) => (
        <Row key={i} icon="alert-circle-outline" color={proximityColor(o.proximity)} label={o.label} sub={o.side} value={`${o.distance_m.toFixed(1)} m`} />
      ))}
      {walk.tactile ? (
        <Row icon="dots-grid" color={C.y} label={walk.tactile.kind === 'warning' ? 'Warning blocks (dots)' : 'Guide blocks (lines)'} sub="Braille blocks" />
      ) : null}
      <Text style={T.mut}>Server {walk.latency_ms} ms</Text>
    </Card>
  );
}

function ResultView({ result, onClear }) {
  const objects = result.detections || [];
  const extra = result.extra || {};
  const ratio = result.width && result.height ? result.width / result.height : 3 / 4;
  const spoken = result.speak || result.summary;
  const isText = result.task === 'ocr' && result.text;
  return (
    <Card title={result.hazard ? 'Caution' : 'Result'} icon={result.hazard ? 'alert' : 'check-circle'} color={result.hazard ? C.red : C.green}>
      {extra.denomination ? <Text style={st.money}>₹{extra.denomination}</Text> : null}
      {extra.colors ? (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {extra.colors.slice(0, 3).map((c) => (
            <View key={c.name} style={{ flex: c.share, minWidth: 60, gap: 4 }}>
              <View style={{ height: 56, borderRadius: 12, backgroundColor: `rgb(${c.rgb.join(',')})`, borderWidth: 1, borderColor: C.border }} />
              <Text style={T.mut}>{c.name}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {isText ? (
        <View style={st.textBox}><Text style={[T.body, { fontSize: 19, lineHeight: 27 }]} selectable>{result.text}</Text></View>
      ) : (
        <Text style={[T.body, { fontSize: 18 }]} selectable>{spoken}</Text>
      )}
      {result.localUri ? (
        <View style={{ width: '100%', aspectRatio: ratio, borderRadius: 14, overflow: 'hidden', backgroundColor: '#000' }}>
          <Image source={{ uri: result.localUri }} style={StyleSheet.absoluteFill} resizeMode="stretch" />
          {objects.map((o, i) => (
            <View key={i} style={[st.box, { borderColor: proximityColor(o.proximity), left: `${o.box[0] * 100}%`, top: `${o.box[1] * 100}%`, width: `${(o.box[2] - o.box[0]) * 100}%`, height: `${(o.box[3] - o.box[1]) * 100}%` }]}>
              <Text style={[st.boxLabel, { backgroundColor: proximityColor(o.proximity) }]}>{o.name || o.label}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {objects.slice(0, 8).map((o, i) => (
        <Row key={i} icon={o.label === 'person' || result.task === 'people' ? 'account' : 'cube-outline'} color={proximityColor(o.proximity)} label={`${o.name || o.label} · ${o.clock}`}
          sub={`${o.side} · ${o.proximity}`} value={o.distance_m ? `${o.distance_m.toFixed(1)} m` : undefined} />
      ))}
      {result.latency_ms ? <Text style={T.mut}>Processed in {(result.latency_ms / 1000).toFixed(1)} s · {result.source}</Text> : null}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button style={{ flex: 1 }} label="Speak" icon="volume-high" onPress={() => say(isText ? result.text : spoken, { force: true })} />
        {isText ? (
          <>
            <Button style={{ flex: 1 }} label="Copy" icon="content-copy" variant="ghost" onPress={() => Clipboard.setStringAsync(result.text).then(() => say('Copied'))} />
            <Button style={{ flex: 1 }} label="Share" icon="share-variant" variant="ghost" onPress={() => Share.share({ message: result.text })} />
          </>
        ) : (
          <Button style={{ flex: 1 }} label="Clear" icon="close" variant="ghost" onPress={onClear} />
        )}
      </View>
    </Card>
  );
}

const st = StyleSheet.create({
  camWrap: { height: 400, borderRadius: 22, overflow: 'hidden', backgroundColor: '#000', borderWidth: 3, borderColor: C.border },
  camTop: { position: 'absolute', top: 12, left: 12, right: 12, flexDirection: 'row', alignItems: 'center' },
  camBadge: { backgroundColor: C.y, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 6, flexDirection: 'row', gap: 6, alignItems: 'center', maxWidth: '75%' },
  torch: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#000a', alignItems: 'center', justifyContent: 'center' },
  level: { fontSize: 28, fontWeight: '700' },
  box: { position: 'absolute', borderWidth: 2, borderRadius: 4 },
  boxLabel: { color: '#000', fontSize: 11, fontWeight: '800', paddingHorizontal: 4, alignSelf: 'flex-start' },
  textBox: { backgroundColor: C.card2, borderRadius: 12, padding: 14 },
  money: { color: C.green, fontSize: 56, fontWeight: '900', textAlign: 'center' },
});
