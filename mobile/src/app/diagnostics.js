import { Camera } from 'expo-camera';
import * as Location from 'expo-location';
import * as Network from 'expo-network';
import { Accelerometer, Gyroscope } from 'expo-sensors';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Share, Text, View } from 'react-native';

import { Button, Card, Icon, Screen, T } from '../components/ui';
import { api, normalizeUrl } from '../lib/api';
import { say } from '../lib/speech';
import { useApp } from '../lib/store';
import { C } from '../lib/theme';

const TEST_JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCABIAGADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCKiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKAP/9k=';

const STATE = { ok: ['check-circle', C.green], warn: ['alert', C.orange], fail: ['close-circle', C.red] };

export default function Diagnostics() {
  const { settings } = useApp();
  const [steps, setSteps] = useState([]);
  const [running, setRunning] = useState(false);
  const runId = useRef(0);

  const run = useCallback(async () => {
    const id = ++runId.current;
    setRunning(true);
    setSteps([]);
    const add = (s) => id === runId.current && setSteps((list) => [...list, s]);
    const base = normalizeUrl(settings.serverUrl);
    add({ name: 'Server address', state: base ? 'ok' : 'fail', detail: base || 'Not set. Open Settings → Server.' });

    let phoneIp = '';
    try {
      const net = await Network.getNetworkStateAsync();
      phoneIp = await Network.getIpAddressAsync();
      const host = base.replace(/^https?:\/\//, '').split(':')[0];
      const sameLan = !/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.split('.').slice(0, 3).join('.') === phoneIp.split('.').slice(0, 3).join('.');
      add({
        name: 'Phone network',
        state: !net.isConnected ? 'fail' : sameLan ? 'ok' : 'warn',
        detail: `${net.type} · phone IP ${phoneIp}${sameLan ? '' : ` — server ${host} is on a different network`}`,
      });
    } catch {
      add({ name: 'Phone network', state: 'warn', detail: 'Could not read network state' });
    }

    let reachable = false;
    try {
      const t0 = Date.now();
      const h = await api.get('/health/', { timeout: 8000, retries: 0 });
      reachable = true;
      const v = h.vision || {};
      add({ name: 'Server reachable', state: 'ok', detail: `${Date.now() - t0} ms` });
      add({
        name: 'AI models',
        state: v.ready ? 'ok' : 'warn',
        detail: v.ready ? `${v.detector}${v.depth_loaded ? ' + depth' : ''}${v.ocr_loaded ? ' + OCR' : ''}` : v.loading ? 'Still loading on the server — wait a minute' : 'Will load on first request (slow first time)',
      });
    } catch (e) {
      add({ name: 'Server reachable', state: 'fail', detail: e.message });
    }

    if (reachable) {
      try {
        const me = await api.get('/auth/me/', { retries: 0 });
        add({ name: 'Signed in', state: 'ok', detail: me.username });
        const t0 = Date.now();
        await api.image('/vision/detect/', TEST_JPEG, { source: 'phone' });
        add({ name: 'Image upload + detection', state: 'ok', detail: `${Date.now() - t0} ms round trip` });
      } catch (e) {
        add({ name: e.status === 401 ? 'Signed in' : 'Image upload + detection', state: 'fail', detail: e.message });
      }
    }

    const loc = await Location.getForegroundPermissionsAsync().catch(() => ({}));
    const cam = await Camera.getCameraPermissionsAsync().catch(() => ({}));
    add({ name: 'Camera permission', state: cam?.granted ? 'ok' : 'warn', detail: cam?.granted ? 'Allowed' : 'Not allowed yet' });
    add({ name: 'Location permission', state: loc.granted ? 'ok' : 'warn', detail: loc.granted ? 'Allowed' : 'Not allowed yet' });
    const [acc, gyro] = await Promise.all([
      Accelerometer.isAvailableAsync().catch(() => false),
      Gyroscope.isAvailableAsync().catch(() => false),
    ]);
    add({ name: 'Motion sensors', state: acc ? (gyro ? 'ok' : 'warn') : 'fail', detail: `Accelerometer ${acc ? 'yes' : 'no'} · Gyroscope ${gyro ? 'yes' : 'no'}` });
    if (id === runId.current) setRunning(false);
  }, [settings.serverUrl]);

  useEffect(() => {
    const t = setTimeout(run, 0);
    return () => clearTimeout(t);
  }, [run]);

  useEffect(() => {
    if (running || !steps.length) return;
    const bad = steps.filter((s) => s.state === 'fail');
    say(bad.length ? `${bad.length} problem found. ${bad[0].name}: ${bad[0].detail}` : 'All checks passed');
  }, [running, steps]);

  const report = steps.map((s) => `${s.state.toUpperCase()}  ${s.name}: ${s.detail}`).join('\n');

  return (
    <Screen padTop={false}>
      <Card>
        {steps.map((s) => {
          const [icon, color] = STATE[s.state];
          return (
            <View key={s.name} style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }} accessible accessibilityLabel={`${s.name}: ${s.state}. ${s.detail}`}>
              <Icon name={icon} size={24} color={color} />
              <View style={{ flex: 1 }}>
                <Text style={T.h2}>{s.name}</Text>
                <Text style={T.mut} selectable>{s.detail}</Text>
              </View>
            </View>
          );
        })}
        {running && <ActivityIndicator color={C.y} />}
      </Card>
      <Card title="If the server can't be reached" icon="lightbulb-on" color={C.blue}>
        <Text style={T.body}>• Start the server with run.sh / run.bat (it listens on 0.0.0.0:8000).</Text>
        <Text style={T.body}>• Phone and computer must be on the same Wi-Fi (not guest Wi-Fi or mobile data).</Text>
        <Text style={T.body}>• Windows: allow Python through the firewall for Private networks.</Text>
        <Text style={T.body}>• Use the computer Wi-Fi IP (ipconfig / ifconfig), not 127.0.0.1.</Text>
      </Card>
      <Button big label="Run again" icon="refresh" onPress={run} loading={running} />
      <Button label="Share report" icon="share-variant" variant="outline" disabled={!steps.length} onPress={() => Share.share({ message: `Vision Assist connection test\n${settings.serverUrl}\n\n${report}` })} />
    </Screen>
  );
}
