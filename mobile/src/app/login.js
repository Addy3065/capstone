import { useRouter } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import ServerFinder from '../components/ServerFinder';
import { Button, Card, Chips, Field, Icon, Screen, T } from '../components/ui';
import { api } from '../lib/api';
import { buzz, say } from '../lib/speech';
import { useApp } from '../lib/store';
import { C } from '../lib/theme';

export default function Login() {
  const { settings, update, signIn, quickStart } = useApp();
  const router = useRouter();
  const [tab, setTab] = useState('login');
  const [editServer, setEditServer] = useState(!settings.serverUrl);
  const [form, setForm] = useState({ username: '', password: '', full_name: '', phone: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  const submit = async () => {
    if (!settings.serverUrl) {
      setEditServer(true);
      return setMsg('Connect to the server first.');
    }
    setBusy(true);
    setMsg(null);
    try {
      const path = tab === 'login' ? '/auth/login/' : '/auth/register/';
      const body = { ...form, username: form.username.trim() };
      const res = await api.post(path, body);
      signIn(res.token, res.user);
      buzz.success();
      say(`Welcome ${res.user.profile?.full_name || res.user.username}`);
      router.replace('/home');
    } catch (e) {
      setMsg(e.message);
      buzz.error();
      say(e.message);
    } finally {
      setBusy(false);
    }
  };

  const quick = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await quickStart();
      buzz.success();
      say('Account created. Welcome.');
      router.replace('/home');
    } catch (e) {
      setMsg(e.message);
      say(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: C.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Screen>
        <View style={st.brand}>
          <View style={st.logo}><Icon name="glasses" size={40} color="#000" /></View>
          <Text style={st.title}>Vision Assist</Text>
          <Text style={[T.mut, { textAlign: 'center' }]}>Sign in to sync your contacts, places and glasses</Text>
        </View>

        {editServer ? (
          <Card title="Server" icon="server-network">
            <ServerFinder
              value={settings.serverUrl}
              onConnected={(url) => {
                update({ serverUrl: url });
                setEditServer(false);
                setMsg(null);
              }}
            />
          </Card>
        ) : (
          <Pressable style={st.server} onPress={() => setEditServer(true)} accessibilityRole="button" accessibilityLabel={`Server ${settings.serverUrl}. Tap to change`}>
            <Icon name="server-network" size={22} color={C.green} />
            <View style={{ flex: 1 }}>
              <Text style={T.mut}>Server</Text>
              <Text style={{ color: C.fg, fontSize: 16, fontWeight: '700' }}>{settings.serverUrl}</Text>
            </View>
            <Text style={{ color: C.y, fontWeight: '800' }}>Change</Text>
          </Pressable>
        )}

        <Card>
          <Chips
            value={tab}
            onChange={(v) => { setTab(v); setMsg(null); }}
            options={[
              { value: 'login', label: 'Sign in', icon: 'login' },
              { value: 'register', label: 'New account', icon: 'account-plus' },
            ]}
          />
          {tab === 'register' && <Field label="Full name" value={form.full_name} onChangeText={set('full_name')} />}
          <Field label="Username" value={form.username} onChangeText={set('username')} autoCapitalize="none" autoCorrect={false} />
          <Field label="Password" value={form.password} onChangeText={set('password')} secureTextEntry onSubmitEditing={submit} />
          {tab === 'register' && <Field label="Phone" value={form.phone} onChangeText={set('phone')} keyboardType="phone-pad" />}
          {msg && (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Icon name="alert-circle" size={20} color={C.red} />
              <Text style={{ color: C.red, fontSize: 15, flex: 1 }}>{msg}</Text>
            </View>
          )}
          <Button big label={tab === 'login' ? 'Sign in' : 'Create account'} icon="arrow-right-circle" onPress={submit} loading={busy} disabled={!form.username || !form.password} />
          {tab === 'login' && <Text style={[T.mut, { textAlign: 'center' }]}>Demo: demo / demo123</Text>}
        </Card>
        <Button big label="Start without typing" icon="account-arrow-right" variant="outline" hint="Creates a private account for you automatically" onPress={quick} disabled={busy} />
      </Screen>
    </KeyboardAvoidingView>
  );
}

const st = StyleSheet.create({
  brand: { alignItems: 'center', gap: 8, marginVertical: 14 },
  logo: { width: 76, height: 76, borderRadius: 24, backgroundColor: C.y, alignItems: 'center', justifyContent: 'center' },
  title: { color: C.fg, fontSize: 30, fontWeight: '900' },
  server: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: C.card, borderRadius: 16, padding: 14, borderWidth: 1, borderColor: C.border },
});
