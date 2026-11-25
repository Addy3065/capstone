import { useState } from 'react';
import { Text, View } from 'react-native';

import { api, discoverServers, normalizeUrl } from '../lib/api';
import { buzz, say } from '../lib/speech';
import { C } from '../lib/theme';
import { Button, Field, Icon, ProgressBar, T } from './ui';

export default function ServerFinder({ value, onConnected }) {
  const [url, setUrl] = useState(value || '');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [status, setStatus] = useState(null);
  const [found, setFound] = useState([]);

  const test = async (target = url) => {
    const base = normalizeUrl(target);
    if (!base) return setStatus({ ok: false, text: 'Enter the server address, e.g. 192.168.1.5:8000' });
    setBusy(true);
    setUrl(base);
    try {
      const t0 = Date.now();
      const h = await api.get('/health/', { base, timeout: 6000, retries: 0, auth: false });
      const v = h.vision || {};
      const models = v.ready ? 'AI models ready' : v.loading ? 'AI models loading…' : 'AI models load on first use';
      setStatus({ ok: true, text: `Connected in ${Date.now() - t0} ms · ${models}` });
      buzz.success();
      say('Server connected');
      onConnected?.(base, h);
    } catch (e) {
      setStatus({ ok: false, text: e.message });
      buzz.error();
    } finally {
      setBusy(false);
    }
  };

  const scan = async () => {
    setProgress(0);
    setFound([]);
    setStatus(null);
    say('Searching your Wi-Fi for the server');
    try {
      const { servers, phoneIp } = await discoverServers({ onProgress: setProgress });
      setFound(servers);
      if (servers.length === 1) {
        await test(servers[0].url);
      } else if (!servers.length) {
        setStatus({ ok: false, text: `No server found on ${phoneIp.split('.').slice(0, 3).join('.')}.x port 8000. Is "run.sh" running and the PC firewall allowing port 8000?` });
        say('No server found');
      } else {
        say(`${servers.length} servers found`);
      }
    } catch (e) {
      setStatus({ ok: false, text: e.message });
    } finally {
      setProgress(null);
    }
  };

  return (
    <View style={{ gap: 12 }}>
      <Field
        label="Server address"
        value={url}
        onChangeText={setUrl}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        placeholder="192.168.1.5:8000"
        onSubmitEditing={() => test()}
      />
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button style={{ flex: 1 }} label="Connect" icon="lan-connect" onPress={() => test()} loading={busy} />
        <Button style={{ flex: 1 }} label="Find on Wi-Fi" icon="radar" variant="outline" onPress={scan} disabled={progress !== null} />
      </View>
      {progress !== null && (
        <View style={{ gap: 6 }}>
          <Text style={T.mut}>Scanning network… {Math.round(progress * 100)}%</Text>
          <ProgressBar value={progress} />
        </View>
      )}
      {found.length > 1 &&
        found.map((f) => (
          <Button key={f.url} label={f.url} icon="server" variant="outline" color={C.fg} onPress={() => test(f.url)} />
        ))}
      {status && (
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
          <Icon name={status.ok ? 'check-circle' : 'alert-circle'} size={20} color={status.ok ? C.green : C.red} />
          <Text style={{ color: status.ok ? C.green : C.red, fontSize: 15, flex: 1 }}>{status.text}</Text>
        </View>
      )}
    </View>
  );
}
