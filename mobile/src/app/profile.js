import { useEffect, useState } from 'react';
import { Text } from 'react-native';

import { Button, Card, Field, Screen, T } from '../components/ui';
import { api } from '../lib/api';
import { say } from '../lib/speech';
import { useApp } from '../lib/store';
import { C } from '../lib/theme';

const FIELDS = [
  ['full_name', 'Full name'],
  ['phone', 'Phone'],
  ['blood_group', 'Blood group'],
  ['home_address', 'Home address'],
];

export default function Profile() {
  const { setUser } = useApp();
  const [p, setP] = useState(null);
  const [email, setEmail] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get('/auth/me/').then((u) => {
      setP(u.profile);
      setEmail(u.email || '');
      setUser(u);
    }).catch((e) => setMsg({ ok: false, text: e.message }));
  }, [setUser]);

  const save = async () => {
    setBusy(true);
    try {
      const { full_name, phone, blood_group, home_address, medical_notes } = p;
      const u = await api.patch('/auth/me/', { email, profile: { full_name, phone, blood_group, home_address, medical_notes } });
      setUser(u);
      setMsg({ ok: true, text: 'Saved' });
      say('Profile saved');
    } catch (e) {
      setMsg({ ok: false, text: e.message });
    } finally {
      setBusy(false);
    }
  };

  if (!p) return <Screen><Text style={T.mut}>{msg?.text || 'Loading…'}</Text></Screen>;
  const set = (k) => (v) => setP((x) => ({ ...x, [k]: v }));

  return (
    <Screen>
      <Card title="Personal details" icon="account">
        {FIELDS.map(([k, label]) => (
          <Field key={k} label={label} value={p[k] || ''} onChangeText={set(k)} />
        ))}
        <Field label="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" />
      </Card>
      <Card title="Medical notes" icon="medical-bag" color={C.red}>
        <Text style={T.mut}>Shown to your contacts on the live SOS tracking page.</Text>
        <Field value={p.medical_notes || ''} onChangeText={set('medical_notes')} multiline style={{ minHeight: 110, textAlignVertical: 'top', paddingTop: 12, backgroundColor: C.card2, color: C.fg, borderRadius: 12, paddingHorizontal: 14, fontSize: 17, borderWidth: 1, borderColor: C.border }} placeholder="Allergies, conditions, medicines…" />
      </Card>
      {msg && <Text style={{ color: msg.ok ? C.green : C.red, fontSize: 16 }}>{msg.text}</Text>}
      <Button big label="Save" icon="content-save" onPress={save} loading={busy} />
    </Screen>
  );
}
