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
import { FIND_TARGETS, analyze, describeCode, proximityColor } from '../../lib/vision';

const MODES = [
  { value: 'detect', label: 'Describe', icon: 'eye' },
  { value: 'ocr', label: 'Read', icon: 'text-recognition' },
  { value: 'find', label: 'Find', icon: 'magnify-scan' },
  { value: 'scan', label: 'Obstacles', icon: 'radar' },
  { value: 'money', label: 'Money', icon: 'cash' },
  { value: 'color', label: 'Color', icon: 'palette' },
  { value: 'people', label: 'People', icon: 'account-group' },
  { value: 'qr', label: 'Barcode', icon: 'barcode-scan' },
];

const HINTS = {
  detect: 'Tap the camera to hear what is in front of you',
  ocr: 'Hold text 20–40 cm away, then tap',
  find: 'Choose an object, start, then turn slowly',
  scan: 'Hold the camera at chest height and start',
  money: 'Hold one note flat, fully in view, in good light',
  color: 'Point at clothing or an object up close',
  people: 'Point at faces. Add known people in Settings',
  qr: 'Move a barcode or QR code slowly in front of the phone',
};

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
  const memory = useRef({ key: '', misses: 0, lastSpoken: 0 });
  const lastCode = useRef({ data: '', at: 0 });
  const handled = useRef('');
  const [mode, setMode] = useState(params.task || 'detect');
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
  const [found, setFound] = useState(null);
  const [code, setCode] = useState(null);

  if (params.task !== modeParam) {
    setModeParam(params.task);
    if (params.task) setMode(params.task);
  }

  const continuous = mode === 'find' || mode === 'scan';
  const wifi = cameras.find((c) => `cam:${c.id}` === settings.cameraSource);
  const glassesOk = settings.mode === 'device' && device?.is_online;
  const source = mode === 'qr' ? 'phone' : wifi ? 'wifi' : settings.cameraSource === 'glasses' && glassesOk && !continuous ? 'glasses' : 'phone';
  const target = settings.findTarget;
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

  const handleScan = (res) => {
    const near = res.detections?.[0];
    const key = near ? `${near.label}-${near.proximity}-${near.clock}` : 'none';
    if (res.hazard) {
      buzz.error();
      say(res.speak);
    } else if (key !== memory.current.key) {
      if (near?.proximity === 'near') buzz.warning();
      say(near ? res.speak.split('.')[0] : 'Path looks clear');
    }
    memory.current.key = key;
  };

  const handleFind = (res) => {
    const hits = (res.detections || []).filter((o) => o.label === target);
    const m = memory.current;
    if (!hits.length) {
      setFound(null);
      m.misses += 1;
      if (m.misses % 3 === 0) say(`No ${target} yet. Turn slowly.`);
      return;
    }
    const o = hits[0];
    setFound(o);
    m.misses = 0;
    const dist = o.distance_m ? `${o.distance_m.toFixed(1)} meters` : o.proximity;
    const key = `${o.clock}-${o.proximity}`;
    if (o.proximity === 'very close') buzz.success();
    else buzz.medium();
    if (key !== m.key || Date.now() - m.lastSpoken > 6000) {
      say(o.proximity === 'very close' && o.side === 'ahead' ? `${target} right in front of you, ${dist}` : `${target} at ${o.clock}, ${dist}`);
      m.lastSpoken = Date.now();
    }
    m.key = key;
  };

  const loop = async () => {
    while (loopRef.current) {
      try {
        const res = await grab('detect');
        if (!loopRef.current) break;
        setResult(res);
        setError(null);
        if (mode === 'find') handleFind(res);
        else handleScan(res);
      } catch (e) {
        setError(e.message);
        await wait(2000);
      }
      await wait(Math.max(400, settings.scanInterval * (mode === 'find' ? 500 : 1000)));
    }
  };

  const startLoop = () => {
    if (!canCapture) return;
    loopRef.current = true;
    memory.current = { key: '', misses: 0, lastSpoken: 0 };
    setFound(null);
    setLooping(true);
    activateKeepAwakeAsync('vision').catch(() => {});
    say(mode === 'find' ? `Looking for ${target}. Turn slowly.` : 'Obstacle scanning started.');
    setTimeout(loop, 1200);
  };

  const onBarcode = async ({ data, type }) => {
    const now = Date.now();
    if (!data || (data === lastCode.current.data && now - lastCode.current.at < 6000)) return;
    lastCode.current = { data, at: now };
    buzz.success();
    const info = await describeCode(data, type);
    setCode(info);
    say(info.speak);
  };

  const actions = useRef({});
  useEffect(() => {
    actions.current = { capture, startLoop };
  });

  useEffect(() => {
    const key = `${params.task}-${params.t}`;
    const task = params.task || 'detect';
    if (!params.auto || !focused || handled.current === key || !canCapture || task === 'qr') return undefined;
    handled.current = key;
    const t = setTimeout(() => (task === 'find' || task === 'scan' ? actions.current.startLoop() : actions.current.capture(task)), 500);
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
    setFound(null);
    setError(null);
    setCode(null);
    say(MODES.find((x) => x.value === m).label);
  };

  const onPress = () => {
    if (mode === 'qr') return say(HINTS.qr);
    if (continuous) return looping ? stopLoop('Stopped') : startLoop();
    return capture(mode);
  };

  const sources = [{ value: 'phone', label: 'Phone', icon: 'cellphone' }];
  if (settings.mode === 'device' && device) sources.push({ value: 'glasses', label: glassesOk ? 'Glasses' : 'Glasses (off)', icon: 'glasses' });
  cameras.forEach((c) => sources.push({ value: `cam:${c.id}`, label: c.name, icon: 'cctv' }));
  const sourceValue = mode === 'qr' ? 'phone' : source === 'wifi' ? settings.cameraSource : source;

  const granted = permission?.granted;
  const mainLabel = mode === 'qr'
    ? 'Scanning for codes…'
    : continuous
      ? looping ? 'Stop' : mode === 'find' ? `Start finding ${target}` : 'Start scanning'
      : busy ? 'Working…' : MODES.find((m) => m.value === mode).label;

  return (
    <Screen title="Vision" subtitle={HINTS[mode]} right={busy ? <ActivityIndicator color={C.y} /> : null}>
      {server.online === false && <Banner title="Server offline" text="Vision needs the server. Open Settings → Run connection test." />}
      <Chips options={MODES} value={mode} onChange={changeMode} />

      {mode !== 'qr' && (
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

      {mode === 'find' && (
        <Chips scroll value={target} onChange={(v) => { stopLoop(); update({ findTarget: v }); say(v); }} options={FIND_TARGETS.map(([label, icon]) => ({ value: label, label, icon }))} />
      )}

      {source === 'phone' && !granted && (
        <Card title="Camera permission" icon="camera">
          <Text style={T.body}>Allow camera access so the app can describe your surroundings and read text.</Text>
          <Button label="Allow camera" icon="camera" onPress={requestPermission} />
        </Card>
      )}

      {source === 'phone' && granted && (
        <Pressable style={[st.camWrap, looping && { borderColor: C.blue }]} onPress={onPress} accessibilityRole="button" accessibilityLabel={`Phone camera. ${mainLabel}`}>
          {focused && (
            <CameraView
              ref={cam}
              style={StyleSheet.absoluteFill}
              facing="back"
              enableTorch={torch}
              animateShutter={false}
              onCameraReady={() => setReady(true)}
              barcodeScannerSettings={mode === 'qr' ? { barcodeTypes: ['qr', 'ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39'] } : undefined}
              onBarcodeScanned={mode === 'qr' ? onBarcode : undefined}
            />
          )}
          <CamOverlay busy={busy} looping={looping} mode={mode} torch={torch} onTorch={() => setTorch((t) => !t)} found={looping ? found : null} />
          {!ready && focused && <ActivityIndicator style={StyleSheet.absoluteFill} color={C.y} />}
        </Pressable>
      )}

      {source === 'wifi' && (
        <Pressable style={[st.camWrap, looping && { borderColor: C.blue }]} onPress={onPress} accessibilityRole="button" accessibilityLabel={`${wifi.name}. ${mainLabel}`}>
          {focused && <Image source={{ uri: `${wifi.snapshot_url}?t=${tick}` }} style={StyleSheet.absoluteFill} resizeMode="cover" fadeDuration={0} />}
          <CamOverlay busy={busy} looping={looping} mode={mode} label={wifi.name} found={looping ? found : null} />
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
        icon={mode === 'qr' ? 'barcode-scan' : continuous ? (looping ? 'stop-circle' : 'play-circle') : MODES.find((m) => m.value === mode).icon}
        color={looping ? C.red : C.y}
        textColor={looping ? '#fff' : '#000'}
        onPress={onPress}
        disabled={(busy && !continuous) || !canCapture || (source === 'phone' && !granted)}
      />

      {mode === 'find' && looping && (
        <Card style={{ borderColor: found ? C.green : C.border }}>
          <Row icon={found ? 'target' : 'magnify'} color={found ? C.green : C.mut} label={found ? `${target} at ${found.clock}` : `Searching for ${target}…`}
            sub={found ? `${found.side} · ${found.proximity}` : 'Turn slowly in a circle'} value={found?.distance_m ? `${found.distance_m.toFixed(1)} m` : undefined} />
        </Card>
      )}

      {mode === 'qr' && code && (
        <Card title={code.title} icon={code.icon} color={C.green}>
          <Text style={[T.body, { fontSize: 18 }]} selectable>{code.speak}</Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button style={{ flex: 1 }} label="Speak" icon="volume-high" onPress={() => say(code.speak, { force: true })} />
            <Button style={{ flex: 1 }} label="Copy" icon="content-copy" variant="ghost" onPress={() => Clipboard.setStringAsync(code.data).then(() => say('Copied'))} />
          </View>
        </Card>
      )}

      {error && <Banner title="Something went wrong" text={error} />}

      {result && mode !== 'qr' && !(mode === 'find' && looping) ? (
        <ResultView result={result} onClear={() => setResult(null)} />
      ) : !looping && !code ? (
        <Empty icon={MODES.find((m) => m.value === mode).icon} text={HINTS[mode]} />
      ) : null}

      {mode === 'people' && (
        <Button label="Manage known people" icon="account-cog" variant="ghost" onPress={() => router.push('/people')} />
      )}
    </Screen>
  );
}

function CamOverlay({ busy, looping, mode, torch, onTorch, found, label }) {
  return (
    <>
      <View style={st.camTop}>
        {(busy || looping || label) && (
          <View style={st.camBadge}>
            <Icon name={looping ? 'radar' : busy ? 'progress-clock' : 'cctv'} size={16} color="#000" />
            <Text style={{ color: '#000', fontWeight: '800' }}>{looping ? (mode === 'find' ? 'FINDING' : 'SCANNING') : busy ? 'ANALYZING' : label}</Text>
          </View>
        )}
        <View style={{ flex: 1 }} />
        {onTorch && (
          <Pressable onPress={onTorch} style={st.torch} accessibilityRole="button" accessibilityLabel={torch ? 'Turn light off' : 'Turn light on'}>
            <Icon name={torch ? 'flashlight-off' : 'flashlight'} size={22} color="#fff" />
          </Pressable>
        )}
      </View>
      {found && (
        <View style={[st.findBox, { left: `${found.box[0] * 100}%`, top: `${found.box[1] * 100}%`, width: `${(found.box[2] - found.box[0]) * 100}%`, height: `${(found.box[3] - found.box[1]) * 100}%` }]} />
      )}
    </>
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
  findBox: { position: 'absolute', borderWidth: 3, borderColor: '#BF5AF2', borderRadius: 8 },
  box: { position: 'absolute', borderWidth: 2, borderRadius: 4 },
  boxLabel: { color: '#000', fontSize: 11, fontWeight: '800', paddingHorizontal: 4, alignSelf: 'flex-start' },
  textBox: { backgroundColor: C.card2, borderRadius: 12, padding: 14 },
  money: { color: C.green, fontSize: 56, fontWeight: '900', textAlign: 'center' },
});
