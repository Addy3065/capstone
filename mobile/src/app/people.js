import { CameraView, useCameraPermissions } from 'expo-camera';
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Alert, Image, Pressable, StyleSheet, Text, View } from 'react-native';

import { Banner, Button, Card, Chips, Empty, Field, Icon, Screen, T } from '../components/ui';
import { api } from '../lib/api';
import { useSafety } from '../lib/safety';
import { buzz, say } from '../lib/speech';
import { C } from '../lib/theme';
import { shrink } from '../lib/vision';

export default function People() {
  const [people, setPeople] = useState([]);
  const [cameras, setCameras] = useState([]);
  const [permission, requestPermission] = useCameraPermissions();
  const cam = useRef(null);
  const [name, setName] = useState('');
  const [relation, setRelation] = useState('');
  const [facing, setFacing] = useState('back');
  const [source, setSource] = useState('phone');
  const [target, setTarget] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [focused, setFocused] = useState(false);
  const { sos } = useSafety();

  const load = useCallback(() => {
    api.get('/people/').then(setPeople).catch((e) => setMsg({ ok: false, text: e.message }));
    api.get('/cameras/').then(setCameras).catch(() => {});
  }, []);
  useFocusEffect(useCallback(() => {
    setFocused(true);
    load();
    return () => setFocused(false);
  }, [load]));

  const photo = async () => {
    if (source !== 'phone') return { camera_id: Number(source.slice(4)) };
    const pic = await cam.current.takePictureAsync({ quality: 0.8, shutterSound: false });
    const small = await shrink(pic.uri, 1024);
    return { image_b64: small.base64 };
  };

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const body = await photo();
      if (target) {
        await api.post(`/people/${target.id}/add_photo/`, body, { timeout: 60000 });
        say(`Added another photo of ${target.name}`);
      } else {
        await api.post('/people/', { ...body, name: name.trim(), relation }, { timeout: 60000 });
        say(`${name.trim()} saved. I will tell you when I see them.`);
        setName('');
        setRelation('');
      }
      buzz.success();
      setTarget(null);
      load();
    } catch (e) {
      setMsg({ ok: false, text: e.message });
      say(e.message);
      buzz.error();
    } finally {
      setBusy(false);
    }
  };

  const remove = (p) =>
    Alert.alert('Forget this person?', p.name, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Forget', style: 'destructive', onPress: () => api.del(`/people/${p.id}/`).then(load).catch(() => {}) },
    ]);

  const sources = [{ value: 'phone', label: 'Phone camera', icon: 'cellphone' }, ...cameras.map((c) => ({ value: `cam:${c.id}`, label: c.name, icon: 'cctv' }))];

  return (
    <Screen padTop={false}>
      <Text style={T.mut}>Save family and friends. In People mode the app says their name, like “Ravi at 12 o’clock, 2 meters”.</Text>

      {people.length ? people.map((p) => (
        <View key={p.id} style={st.person}>
          {p.photo ? <Image source={{ uri: p.photo }} style={st.photo} /> : <View style={st.photo}><Icon name="account" size={30} color={C.mut} /></View>}
          <View style={{ flex: 1 }}>
            <Text style={T.h2}>{p.name}</Text>
            <Text style={T.mut}>{[p.relation, `${p.samples} photo${p.samples === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</Text>
          </View>
          <Pressable onPress={() => { setTarget(p); say(`Take another photo of ${p.name}`); }} style={st.icon} accessibilityRole="button" accessibilityLabel={`Add photo of ${p.name}`}>
            <Icon name="camera-plus" size={24} color={C.y} />
          </Pressable>
          <Pressable onPress={() => remove(p)} style={st.icon} accessibilityRole="button" accessibilityLabel={`Forget ${p.name}`}>
            <Icon name="delete" size={24} color={C.red} />
          </Pressable>
        </View>
      )) : <Empty icon="account-heart" text="No known people yet." />}

      <Card title={target ? `More photos of ${target.name}` : 'Add a person'} icon={target ? 'camera-plus' : 'account-plus'} color={C.green}>
        {!target && (
          <>
            <Field label="Name" value={name} onChangeText={setName} placeholder="e.g. Ravi" />
            <Field label="Relation (optional)" value={relation} onChangeText={setRelation} placeholder="Brother, friend, doctor…" />
          </>
        )}
        {sources.length > 1 && <Chips scroll value={source} onChange={setSource} options={sources} />}
        {source === 'phone' && !permission?.granted && <Button label="Allow camera" icon="camera" onPress={requestPermission} />}
        {source === 'phone' && permission?.granted && focused && !sos && (
          <View style={st.cam}>
            <CameraView ref={cam} style={StyleSheet.absoluteFill} facing={facing} animateShutter={false} />
            <Pressable style={st.flip} onPress={() => setFacing((f) => (f === 'back' ? 'front' : 'back'))} accessibilityRole="button" accessibilityLabel="Switch camera">
              <Icon name="camera-flip" size={24} color="#fff" />
            </Pressable>
          </View>
        )}
        <Text style={T.mut}>Face the camera straight on, in good light. Add 2–3 photos for better recognition.</Text>
        {msg && <Banner title="Not saved" text={msg.text} />}
        <Button big label={target ? 'Take photo' : 'Save person'} icon="camera" onPress={save} loading={busy} disabled={!target && !name.trim()} />
        {target && <Button label="Cancel" variant="ghost" color={C.mut} onPress={() => setTarget(null)} />}
      </Card>
    </Screen>
  );
}

const st = StyleSheet.create({
  person: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: C.card, borderRadius: 16, padding: 12, borderWidth: 1, borderColor: C.border },
  photo: { width: 56, height: 56, borderRadius: 28, backgroundColor: C.card2, alignItems: 'center', justifyContent: 'center' },
  icon: { width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', backgroundColor: C.card2 },
  cam: { height: 300, borderRadius: 16, overflow: 'hidden', backgroundColor: '#000' },
  flip: { position: 'absolute', right: 12, top: 12, width: 44, height: 44, borderRadius: 22, backgroundColor: '#000a', alignItems: 'center', justifyContent: 'center' },
});
