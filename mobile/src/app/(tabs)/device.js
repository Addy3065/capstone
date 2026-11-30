import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, Linking, Text, View } from 'react-native';

import { Button, Card, Chips, Dot, Empty, Field, Icon, Meter, Row, Screen, T } from '../../components/ui';
import { api } from '../../lib/api';
import { ago, fixed, time } from '../../lib/format';
import { mapsUrl } from '../../lib/location';
import { quietDeviceVision } from '../../lib/safety';
import { buzz, say } from '../../lib/speech';
import { useApp } from '../../lib/store';
import { C, eventIcon, severityColor } from '../../lib/theme';

const ACTIONS = [
  { command: 'detect', label: 'Detect', icon: 'eye' },
  { command: 'ocr', label: 'Read text', icon: 'text-recognition' },
  { command: 'beep', label: 'Find glasses', icon: 'volume-high' },
  { command: 'reboot', label: 'Reboot', icon: 'restart' },
];

export default function DeviceScreen() {
  const { settings, update } = useApp();
  const [devices, setDevices] = useState(null);
  const [events, setEvents] = useState([]);
  const [commands, setCommands] = useState([]);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const device = devices?.[0];

  const load = useCallback(async () => {
    try {
      const list = await api.get('/devices/');
      setDevices(list);
      setError(null);
      if (list[0]) {
        const [ev, cmds] = await Promise.all([
          api.get('/events/?source=device&limit=12'),
          api.get(`/devices/${list[0].id}/commands/`),
        ]);
        setEvents(ev);
        setCommands(cmds.slice(0, 6));
      }
    } catch (e) {
      setError(e.message);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
      const id = setInterval(load, 3000);
      return () => clearInterval(id);
    }, [load]),
  );

  const pair = async () => {
    setBusy(true);
    try {
      const d = await api.post('/devices/pair/', { pairing_code: code.trim() });
      say(`${d.name} paired`);
      buzz.success();
      setCode('');
      update({ mode: 'device', cameraSource: 'glasses' }); // glasses become the camera for every mode
      load();
    } catch (e) {
      say(e.message);
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const send = async (command, payload = {}) => {
    try {
      if (command === 'detect' || command === 'ocr') quietDeviceVision(1000);
      await api.post(`/devices/${device.id}/commands/`, { command, payload });
      buzz.success();
      say(command === 'speak' ? 'Message sent to glasses' : 'Command sent');
      load();
    } catch (e) {
      say(e.message);
    }
  };

  const unpair = () =>
    Alert.alert('Unpair glasses?', 'The glasses will need a new pairing code to connect again.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Unpair', style: 'destructive', onPress: () => api.del(`/devices/${device.id}/`).then(load).catch(() => {}) },
    ]);

  if (devices === null) {
    return (
      <Screen title="Glasses">
        <Empty text={error || 'Loading…'} icon={error ? 'wifi-off' : 'glasses'} />
      </Screen>
    );
  }

  const latest = device?.latest || {};
  const dist = device?.distance_cm;
  const distColor = dist == null ? C.mut : dist < settings.obstacleCm * 0.5 ? C.red : dist < settings.obstacleCm ? C.orange : C.green;

  return (
    <Screen title="Glasses" right={device ? <Dot on={device.is_online} /> : null}>
      {settings.mode !== 'device' && (
        <Card title="Phone mode is on" icon="cellphone" color={C.orange}>
          <Text style={T.body}>The app is using the phone camera, GPS and motion sensors. Switch to Glasses mode to use the wearable hardware.</Text>
          <Chips
            value={settings.mode}
            onChange={(v) => update(v === 'device' ? { mode: v, cameraSource: 'glasses' } : { mode: v })}
            options={[
              { value: 'phone', label: 'Phone only', icon: 'cellphone' },
              { value: 'device', label: 'Glasses', icon: 'glasses' },
            ]}
          />
        </Card>
      )}

      {!device ? (
        <Card title="Pair your glasses" icon="link-variant">
          <Text style={T.body}>Switch on the glasses (or run the simulator). They speak and print a 6-digit pairing code. Enter it below.</Text>
          <Field label="Pairing code" value={code} onChangeText={setCode} keyboardType="number-pad" maxLength={6} placeholder="123456" />
          {error && <Text style={{ color: C.red }}>{error}</Text>}
          <Button big label="Pair glasses" icon="link" onPress={pair} loading={busy} disabled={code.trim().length !== 6} />
        </Card>
      ) : (
        <>
          <Card title={device.name} icon="glasses" color={device.is_online ? C.green : C.red}>
            <Row icon="access-point" label={device.is_online ? 'Online' : 'Offline'} sub={`Last seen ${ago(device.last_seen)}`} right={<Dot on={device.is_online} />} />
            <Row icon="identifier" label="Device ID" value={device.device_id} />
            {device.firmware ? <Row icon="chip" label="Firmware" value={device.firmware} /> : null}
          </Card>

          <Card title="Power" icon={device.is_charging ? 'battery-charging' : 'battery'} color={device.battery_percent < 20 ? C.red : C.green}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 10 }}>
              <Text style={T.big}>{fixed(device.battery_percent, 0, '%')}</Text>
              <Text style={T.mut}>{fixed(device.battery_voltage, 2, ' V')} {device.is_charging ? '· charging' : ''}</Text>
            </View>
            <Meter value={device.battery_percent} color={device.battery_percent < 20 ? C.red : C.green} />
            {latest.rails
              ? Object.entries(latest.rails).map(([k, v]) => <Row key={k} icon="flash" label={k} value={fixed(v, 2, ' V')} />)
              : null}
          </Card>

          <Card title="LiDAR distance (VL53L0X)" icon="signal-distance-variant" color={distColor}>
            <Text style={[T.big, { color: distColor }]} accessibilityLabel={`Obstacle distance ${dist == null ? 'unknown' : `${Math.round(dist)} centimeters`}`}>
              {dist == null ? '–' : `${Math.round(dist)} cm`}
            </Text>
            <Meter value={dist == null ? 0 : 400 - Math.min(dist, 400)} max={400} color={distColor} />
            <Text style={T.mut}>Alert below {settings.obstacleCm} cm</Text>
          </Card>

          <Card title="GPS (NEO-6M)" icon="crosshairs-gps" color={device.gps_fix ? C.green : C.orange}>
            <Row icon="satellite-variant" label={device.gps_fix ? 'Fix acquired' : 'Searching for satellites'} value={device.satellites ?? '–'} />
            {device.gps_fix && device.latitude != null && (
              <>
                <Row icon="map-marker" label="Position" value={`${device.latitude.toFixed(5)}, ${device.longitude.toFixed(5)}`} />
                <Button label="Open in maps" icon="map" variant="outline" onPress={() => Linking.openURL(mapsUrl(device.latitude, device.longitude))} />
              </>
            )}
            {!device.gps_fix && <Text style={T.mut}>Phone GPS is used until the glasses get a fix.</Text>}
          </Card>

          <Card title="Motion (MPU6050)" icon="axis-arrow">
            <Row icon="arrow-expand-all" label="Accel (g)" value={latest.accel ? latest.accel.map((v) => Number(v).toFixed(2)).join(' / ') : '–'} />
            <Row icon="rotate-3d-variant" label="Gyro (°/s)" value={latest.gyro ? latest.gyro.map((v) => Number(v).toFixed(0)).join(' / ') : '–'} />
            <Row icon="thermometer" label="Board temp" value={fixed(latest.temperature_c, 1, ' °C')} />
            <Row icon="cpu-64-bit" label="CPU load" value={fixed(latest.cpu_load, 0, '%')} />
          </Card>

          <Card title="Remote control" icon="remote">
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              {ACTIONS.map((a) => (
                <Button
                  key={a.command}
                  style={{ flexBasis: '47%', flexGrow: 1 }}
                  label={a.label}
                  icon={a.icon}
                  variant={a.command === 'reboot' ? 'outline' : 'solid'}
                  color={a.command === 'reboot' ? C.orange : C.y}
                  disabled={!device.is_online}
                  onPress={() => send(a.command)}
                />
              ))}
            </View>
            <Field label="Speak through glasses" value={message} onChangeText={setMessage} placeholder="Type a message" />
            <Button label="Send message" icon="send" disabled={!message.trim()} onPress={() => { send('speak', { text: message.trim() }); setMessage(''); }} />
            {commands.map((c) => (
              <Row key={c.id} icon="console-line" label={c.command} sub={time(c.created_at)} value={c.status} />
            ))}
          </Card>

          <Card title="Glasses events" icon="history">
            {events.length ? (
              events.map((e) => (
                <Row key={e.id} icon={eventIcon[e.kind] || 'information'} color={severityColor(e.severity)} label={e.message} sub={ago(e.created_at)} />
              ))
            ) : (
              <Empty text="No events yet" />
            )}
          </Card>

          <Button label="Unpair glasses" icon="link-variant-off" variant="outline" color={C.red} onPress={unpair} />
        </>
      )}
      <View style={{ height: 8 }} />
      <Text style={[T.mut, { textAlign: 'center' }]}>
        <Icon name="information-outline" size={14} color={C.mut} /> Hardware: Raspberry Pi CM4 · CSI camera · MPU6050 · HC-SR04 · NEO-6M · MAX98357A
      </Text>
    </Screen>
  );
}
