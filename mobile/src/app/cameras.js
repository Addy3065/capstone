import * as Clipboard from 'expo-clipboard';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, Image, Text, View } from 'react-native';

import { Banner, Button, Card, Chips, Empty, Field, Icon, Pill, Row, Screen, T } from '../components/ui';
import { api, serverUrl } from '../lib/api';
import { ago } from '../lib/format';
import { buzz, say } from '../lib/speech';
import { useApp } from '../lib/store';
import { C } from '../lib/theme';

const KINDS = {
  esp32: { label: 'ESP32-CAM glasses', icon: 'glasses', name: 'Camera glasses', placeholder: 'http://192.168.1.50',
    help: 'Flash hardware/esp32cam_glasses/esp32cam_glasses.ino. The camera prints its address in the Serial Monitor.' },
  ipwebcam: { label: 'Phone as camera', icon: 'cellphone-link', name: 'Spare phone camera', placeholder: 'http://192.168.1.60:8080',
    help: 'On a spare Android phone install IP Webcam, tap Start server and type the address it shows. Great for testing or mounting a phone on a chest strap.' },
  droidcam: { label: 'DroidCam', icon: 'cellphone-wireless', name: 'DroidCam', placeholder: 'http://192.168.1.60:4747',
    help: 'Open DroidCam on the other phone and use the Wi-Fi IP and port it shows.' },
  other: { label: 'Snapshot URL', icon: 'link-variant', name: 'Network camera', placeholder: 'http://192.168.1.70/snapshot.jpg',
    help: 'Any camera that returns a JPEG (or MJPEG stream) at a URL.' },
};

export default function Cameras() {
  const { settings, update } = useApp();
  const [cams, setCams] = useState([]);
  const [kind, setKind] = useState('esp32');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [tests, setTests] = useState({});
  const [open, setOpen] = useState(null);

  const load = useCallback(() => api.get('/cameras/').then(setCams).catch((e) => setMsg({ ok: false, text: e.message })), []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const test = async (cam) => {
    setTests((t) => ({ ...t, [cam.id]: { state: 'busy' } }));
    const t0 = Date.now();
    try {
      await api.get(`/cameras/${cam.id}/snapshot/`, { timeout: 10000, retries: 0 });
      setTests((t) => ({ ...t, [cam.id]: { state: 'ok', ms: Date.now() - t0, stamp: Date.now() } }));
      buzz.success();
      say(`${cam.name} is working`);
    } catch (e) {
      setTests((t) => ({ ...t, [cam.id]: { state: 'fail', text: e.message } }));
      buzz.error();
      say('Camera test failed');
    }
  };

  const add = async () => {
    setBusy(true);
    setMsg(null);
    try {
      let full = url.trim();
      if (!/^https?:\/\//i.test(full)) full = `http://${full}`;
      const cam = await api.post('/cameras/', { kind, name: name.trim() || KINDS[kind].name, url: full });
      setName('');
      setUrl('');
      update({ cameraSource: `cam:${cam.id}` });
      await load();
      setOpen(cam.id);
      test(cam);
    } catch (e) {
      setMsg({ ok: false, text: e.message });
    } finally {
      setBusy(false);
    }
  };

  const patch = (cam, body) => api.patch(`/cameras/${cam.id}/`, body).then(load).catch((e) => setMsg({ ok: false, text: e.message }));

  const remove = (cam) =>
    Alert.alert('Remove camera?', cam.name, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove', style: 'destructive', onPress: async () => {
          await api.del(`/cameras/${cam.id}/`).catch(() => {});
          if (settings.cameraSource === `cam:${cam.id}`) update({ cameraSource: 'phone' });
          load();
        },
      },
    ]);

  return (
    <Screen padTop={false}>
      <Text style={T.mut}>
        Use any Wi-Fi camera as your eyes: ESP32-CAM glasses, a spare phone, or a network camera. Pick it as the camera in the Vision tab.
      </Text>

      {cams.length ? cams.map((cam) => {
        const k = KINDS[cam.kind] || KINDS.other;
        const tst = tests[cam.id];
        const active = settings.cameraSource === `cam:${cam.id}`;
        const expanded = open === cam.id;
        return (
          <Card key={cam.id} title={cam.name} icon={k.icon} color={active ? C.y : C.blue}
            right={active ? <Pill text="IN USE" color={C.y} /> : cam.is_default ? <Pill text="DEFAULT" color={C.mut} /> : null}>
            <Row icon="lan" label={cam.snapshot_url} sub={`${k.label} · ${cam.last_ok ? `worked ${ago(cam.last_ok)}` : 'not tested yet'}`} />
            {tst?.state === 'ok' && (
              <>
                <Image source={{ uri: `${cam.snapshot_url}?t=${tst.stamp}` }} style={{ width: '100%', aspectRatio: 4 / 3, borderRadius: 12, backgroundColor: '#000', transform: [{ rotate: `${cam.rotate}deg` }] }} resizeMode="contain" />
                <Text style={{ color: C.green }}>Server reached the camera in {tst.ms} ms</Text>
              </>
            )}
            {tst?.state === 'fail' && <Text style={{ color: C.red }}>{tst.text}</Text>}
            {!tst && cam.last_error ? <Text style={{ color: C.orange }}>Last error: {cam.last_error}</Text> : null}
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button style={{ flex: 1 }} label="Test" icon="camera-iris" loading={tst?.state === 'busy'} onPress={() => test(cam)} />
              <Button style={{ flex: 1 }} label={active ? 'Using' : 'Use'} icon="check" variant="ghost" disabled={active} onPress={() => { update({ cameraSource: `cam:${cam.id}` }); say(`Using ${cam.name}`); }} />
              <Button style={{ flex: 1 }} label="More" icon={expanded ? 'chevron-up' : 'chevron-down'} variant="ghost" color={C.fg} onPress={() => setOpen(expanded ? null : cam.id)} />
            </View>
            {expanded && (
              <View style={{ gap: 10 }}>
                <Text style={T.mut}>Rotate image (if the camera is mounted sideways)</Text>
                <Chips value={cam.rotate} onChange={(v) => patch(cam, { rotate: v })} options={[0, 90, 180, 270].map((v) => ({ value: v, label: `${v}°` }))} />
                {!cam.is_default && <Button label="Make default" icon="star" variant="ghost" onPress={() => patch(cam, { is_default: true })} />}
                {cam.kind === 'esp32' && (
                  <View style={{ gap: 8, backgroundColor: C.card2, borderRadius: 12, padding: 12 }}>
                    <Text style={T.h2}>Glasses buttons setup</Text>
                    <Text style={T.mut}>Paste these into esp32cam_glasses.ino so the Describe, Read and SOS buttons work:</Text>
                    <Text style={{ color: C.fg, fontFamily: 'monospace' }} selectable>{`SERVER_URL = "${serverUrl()}"`}</Text>
                    <Text style={{ color: C.fg, fontFamily: 'monospace' }} selectable>{`CAMERA_TOKEN = "${cam.token}"`}</Text>
                    <Button label="Copy token" icon="content-copy" variant="ghost" onPress={() => Clipboard.setStringAsync(cam.token).then(() => say('Token copied'))} />
                  </View>
                )}
                <Button label="Remove camera" icon="delete" variant="outline" color={C.red} onPress={() => remove(cam)} />
              </View>
            )}
          </Card>
        );
      }) : <Empty icon="cctv" text="No Wi-Fi cameras yet. Add one below." />}

      <Card title="Add a camera" icon="plus-circle" color={C.green}>
        <Chips value={kind} onChange={setKind} options={Object.entries(KINDS).map(([value, k]) => ({ value, label: k.label, icon: k.icon }))} />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Icon name="information-outline" size={18} color={C.mut} />
          <Text style={[T.mut, { flex: 1 }]}>{KINDS[kind].help}</Text>
        </View>
        <Field label="Camera address" value={url} onChangeText={setUrl} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder={KINDS[kind].placeholder} />
        <Field label="Name" value={name} onChangeText={setName} placeholder={KINDS[kind].name} />
        {msg && <Banner title="Could not save" text={msg.text} />}
        <Button big label="Add & test" icon="cctv" onPress={add} loading={busy} disabled={!url.trim()} />
      </Card>
    </Screen>
  );
}
