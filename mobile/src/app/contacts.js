import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, Linking, Text, View } from 'react-native';

import { Button, Card, Empty, Field, Icon, Row, Screen, T, Toggle } from '../components/ui';
import { api } from '../lib/api';
import { cacheContacts } from '../lib/sos';
import { say } from '../lib/speech';
import { C } from '../lib/theme';

const BLANK = { name: '', phone: '', relation: '', notify_sms: true, call_on_sos: false };

export default function Contacts() {
  const [list, setList] = useState([]);
  const [form, setForm] = useState(BLANK);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  const load = useCallback(async () => {
    try {
      const data = await api.get('/contacts/');
      setList(data);
      cacheContacts(data);
    } catch (e) {
      setError(e.message);
    }
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post('/contacts/', { ...form, priority: list.length + 1 });
      say(`${form.name} added`);
      setForm(BLANK);
      load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const caller = list.find((c) => c.call_on_sos);
  // The server clears the other contacts when one is chosen, so only one is ever called.
  const setCaller = (c, on) => api.patch(`/contacts/${c.id}/`, { call_on_sos: on }).then(load).catch(() => {});

  const remove = (c) =>
    Alert.alert('Remove contact?', c.name, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => api.del(`/contacts/${c.id}/`).then(load).catch(() => {}) },
    ]);

  return (
    <Screen>
      {list.length ? (
        list.map((c) => (
          <Card key={c.id}>
            <Row icon="account" label={c.name} sub={`${c.relation || 'Contact'} · ${c.phone}`} color={C.y} />
            <Text style={T.mut}>{c.notify_sms ? 'Gets SOS message' : 'No SOS message'}</Text>
            <Toggle label="Call during SOS" value={!!c.call_on_sos} onChange={(v) => setCaller(c, v)} />
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Button style={{ flex: 1 }} label="Call" icon="phone" onPress={() => Linking.openURL(`tel:${c.phone}`)} />
              <Button style={{ flex: 1 }} label="Remove" icon="delete" variant="outline" color={C.red} onPress={() => remove(c)} />
            </View>
          </Card>
        ))
      ) : (
        <Empty icon="account-group" text="No emergency contacts yet" />
      )}

      <Card title="Add contact" icon="account-plus">
        <Field label="Name" value={form.name} onChangeText={set('name')} />
        <Field label="Phone (with country code)" value={form.phone} onChangeText={set('phone')} keyboardType="phone-pad" placeholder="+91…" />
        <Field label="Relation" value={form.relation} onChangeText={set('relation')} placeholder="Mother, friend, caretaker…" />
        <Toggle label="Send SOS message" value={form.notify_sms} onChange={set('notify_sms')} />
        <Toggle
          label="Call during SOS"
          sub={caller ? `Only one contact is called. This replaces ${caller.name}.` : 'Only one contact is called.'}
          value={form.call_on_sos}
          onChange={set('call_on_sos')}
        />
        {error && <Text style={{ color: C.red }}>{error}</Text>}
        <Button label="Save contact" icon="content-save" onPress={add} loading={busy} disabled={!form.name || !form.phone} />
      </Card>
      <Text style={[T.mut, { textAlign: 'center' }]}>
        <Icon name="information-outline" size={14} color={C.mut} /> SOS texts your live location to these contacts automatically and calls the one marked for calls.
      </Text>
    </Screen>
  );
}
