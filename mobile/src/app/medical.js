import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';

import { Button, Card, Empty, Icon, Row, Screen } from '../components/ui';
import { api } from '../lib/api';
import { cachedContacts, cacheContacts } from '../lib/sos';
import { say } from '../lib/speech';
import { useApp } from '../lib/store';
import { C } from '../lib/theme';

export default function Medical() {
  const { settings, setUser } = useApp();
  const router = useRouter();
  const [user, setU] = useState(settings.user);
  const [contacts, setContacts] = useState([]);

  useFocusEffect(
    useCallback(() => {
      cachedContacts().then(setContacts);
      api.get('/auth/me/').then((u) => { setU(u); setUser(u); }).catch(() => {});
      api.get('/contacts/').then((c) => { setContacts(c); cacheContacts(c); }).catch(() => {});
    }, [setUser]),
  );

  const p = user?.profile || {};
  const name = p.full_name || user?.username || 'Not set';
  const text = `Medical ID. Name ${name}. ${p.blood_group ? `Blood group ${p.blood_group}.` : ''} ${p.medical_notes ? `Notes: ${p.medical_notes}.` : ''} I am visually impaired.`;

  return (
    <Screen padTop={false}>
      <View style={st.card} accessible accessibilityLabel={text}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Icon name="medical-bag" size={30} color="#fff" />
          <Text style={st.head}>MEDICAL ID</Text>
        </View>
        <Text style={st.name}>{name}</Text>
        <Text style={st.line}>Visually impaired · uses Vision Assist</Text>
        <View style={st.grid}>
          <View style={st.cell}><Text style={st.k}>Blood</Text><Text style={st.v}>{p.blood_group || '–'}</Text></View>
          <View style={st.cell}><Text style={st.k}>Phone</Text><Text style={st.v}>{p.phone || '–'}</Text></View>
        </View>
        <Text style={st.k}>Conditions, allergies, medicines</Text>
        <Text style={st.notes}>{p.medical_notes || 'Not added'}</Text>
        {p.home_address ? (<><Text style={st.k}>Home</Text><Text style={st.notes}>{p.home_address}</Text></>) : null}
      </View>

      <Card title="Emergency contacts" icon="phone" color={C.green}>
        {contacts.length ? contacts.map((c) => (
          <Row key={c.id ?? c.phone} icon="account" label={c.name} sub={`${c.relation || 'Contact'} · ${c.phone}`}
            right={<Button label="Call" icon="phone" color={C.green} style={{ minHeight: 44 }} onPress={() => Linking.openURL(`tel:${c.phone}`)} />} />
        )) : <Empty text="No contacts added" />}
      </Card>
      <Button big label="Read aloud" icon="volume-high" onPress={() => say(text, { force: true })} />
      <Button label="Edit medical info" icon="pencil" variant="outline" onPress={() => router.push('/profile')} />
    </Screen>
  );
}

const st = StyleSheet.create({
  card: { backgroundColor: '#7a1410', borderRadius: 22, padding: 20, gap: 8, borderWidth: 2, borderColor: C.red },
  head: { color: '#fff', fontSize: 18, fontWeight: '900', letterSpacing: 2 },
  name: { color: '#fff', fontSize: 32, fontWeight: '900' },
  line: { color: '#ffd5d2', fontSize: 15 },
  grid: { flexDirection: 'row', gap: 10, marginVertical: 6 },
  cell: { flex: 1, backgroundColor: '#00000033', borderRadius: 14, padding: 12 },
  k: { color: '#ffb3ad', fontSize: 13, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 1 },
  v: { color: '#fff', fontSize: 24, fontWeight: '900', marginTop: 2 },
  notes: { color: '#fff', fontSize: 18, lineHeight: 25 },
});
