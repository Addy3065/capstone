import { useCameraPermissions } from 'expo-camera';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import { Accelerometer } from 'expo-sensors';
import { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import ServerFinder from '../components/ServerFinder';
import { Button, Card, Icon, Screen, T } from '../components/ui';
import { ensureLocationPermission } from '../lib/location';
import { buzz, say } from '../lib/speech';
import { useApp } from '../lib/store';
import { C } from '../lib/theme';

const FEATURES = [
  ['eye', 'Describe surroundings', 'Objects, direction and distance in meters'],
  ['text-recognition', 'Read text aloud', 'Signs, labels, letters and menus'],
  ['magnify-scan', 'Find things', 'Guides you to a chair, bottle, door bench…'],
  ['shield-check', 'Fall detection & SOS', 'Alerts family with your live location'],
  ['navigation-variant', 'Walking guide', 'Saved places with spoken directions'],
  ['glasses', 'Smart glasses', 'Works with or without the wearable'],
];

const STEPS = ['Welcome', 'Mode', 'Permissions', 'Server'];

export default function Welcome() {
  const router = useRouter();
  const { settings, update } = useApp();
  const [step, setStep] = useState(0);
  const [cam, requestCam] = useCameraPermissions();
  const [loc, setLoc] = useState(false);
  const [motion, setMotion] = useState(Platform.OS === 'android');
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const lines = [
      'Welcome to Vision Assist. Your eyes, assistant and safety companion.',
      'Choose how you will use the app. Phone only, or with smart glasses.',
      'Allow camera, location and motion so every feature works.',
      'Connect to your Vision Assist server.',
    ];
    say(lines[step]);
  }, [step]);

  const next = () => {
    buzz.medium();
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };

  const finish = () => {
    update({ onboarded: true });
    router.replace(settings.token ? '/home' : '/login');
  };

  const perms = [
    { key: 'camera', icon: 'camera', label: 'Camera', sub: 'Describe surroundings and read text', ok: cam?.granted, ask: requestCam },
    { key: 'loc', icon: 'map-marker', label: 'Location', sub: 'Where am I, walking guide, SOS location', ok: loc, ask: async () => setLoc(await ensureLocationPermission()) },
    {
      key: 'motion', icon: 'axis-arrow', label: 'Motion sensors', sub: 'Fall detection and shake for SOS', ok: motion,
      ask: async () => setMotion((await Accelerometer.requestPermissionsAsync().catch(() => ({ granted: true }))).granted),
    },
  ];

  return (
    <Screen>
      <View style={st.dots}>
        {STEPS.map((label, i) => (
          <View key={label} style={[st.dot, i <= step && { backgroundColor: C.y, width: i === step ? 28 : 10 }]} />
        ))}
      </View>

      {step === 0 && (
        <>
          <LinearGradient colors={['#2b2500', C.bg]} style={st.hero}>
            <View style={st.logo}>
              <Icon name="glasses" size={56} color="#000" />
            </View>
            <Text style={st.heroTitle}>Vision Assist</Text>
            <Text style={st.heroSub}>See, read, navigate and stay safe — with your phone or smart glasses.</Text>
          </LinearGradient>
          {FEATURES.map(([icon, title, sub]) => (
            <View key={title} style={st.feature} accessible accessibilityLabel={`${title}. ${sub}`}>
              <View style={st.featureIcon}><Icon name={icon} size={24} color={C.y} /></View>
              <View style={{ flex: 1 }}>
                <Text style={T.h2}>{title}</Text>
                <Text style={T.mut}>{sub}</Text>
              </View>
            </View>
          ))}
          <Button big label="Get started" icon="arrow-right" onPress={next} />
        </>
      )}

      {step === 1 && (
        <>
          <Text style={st.stepTitle}>How will you use it?</Text>
          {[
            { value: 'phone', icon: 'cellphone', title: 'Phone only', sub: 'No hardware. Uses the phone camera, GPS and motion sensors.' },
            { value: 'device', icon: 'glasses', title: 'With smart glasses', sub: 'Glasses camera, ultrasonic sensor, GPS, IMU and SOS button. Phone acts as backup.' },
          ].map((m) => {
            const active = settings.mode === m.value;
            return (
              <Pressable
                key={m.value}
                onPress={() => { buzz.tap(); update({ mode: m.value }); say(m.title); }}
                style={[st.mode, active && { borderColor: C.y, backgroundColor: '#2b2500' }]}
                accessibilityRole="radio"
                accessibilityState={{ selected: active }}
                accessibilityLabel={`${m.title}. ${m.sub}`}
              >
                <Icon name={m.icon} size={40} color={active ? C.y : C.fg} />
                <View style={{ flex: 1 }}>
                  <Text style={T.h2}>{m.title}</Text>
                  <Text style={T.mut}>{m.sub}</Text>
                </View>
                <Icon name={active ? 'radiobox-marked' : 'radiobox-blank'} size={26} color={active ? C.y : C.mut} />
              </Pressable>
            );
          })}
          <Text style={T.mut}>You can change this any time in Settings.</Text>
          <Button big label="Continue" icon="arrow-right" onPress={next} />
        </>
      )}

      {step === 2 && (
        <>
          <Text style={st.stepTitle}>Allow access</Text>
          <Card>
            {perms.map((p) => (
              <View key={p.key} style={st.perm}>
                <Icon name={p.icon} size={26} color={p.ok ? C.green : C.y} />
                <View style={{ flex: 1 }}>
                  <Text style={T.h2}>{p.label}</Text>
                  <Text style={T.mut}>{p.sub}</Text>
                </View>
                {p.ok ? (
                  <Icon name="check-circle" size={28} color={C.green} accessibilityLabel={`${p.label} allowed`} />
                ) : (
                  <Button label="Allow" style={{ minHeight: 44 }} onPress={p.ask} />
                )}
              </View>
            ))}
          </Card>
          <Button big label="Continue" icon="arrow-right" onPress={next} />
        </>
      )}

      {step === 3 && (
        <>
          <Text style={st.stepTitle}>Connect to server</Text>
          <Card>
            <Text style={T.mut}>
              Start the backend on your computer with run.sh / run.bat. Keep the phone on the same Wi-Fi, then tap Find on Wi-Fi or type the address shown in the terminal.
            </Text>
            <ServerFinder
              value={settings.serverUrl}
              onConnected={(url) => {
                update({ serverUrl: url });
                setConnected(true);
              }}
            />
          </Card>
          <Button big label={connected ? 'Continue to sign in' : 'Skip for now'} icon="arrow-right" onPress={finish} variant={connected ? 'solid' : 'outline'} />
        </>
      )}

      {step > 0 && <Button label="Back" icon="arrow-left" variant="ghost" color={C.mut} onPress={() => setStep(step - 1)} />}
    </Screen>
  );
}

const st = StyleSheet.create({
  dots: { flexDirection: 'row', gap: 6, justifyContent: 'center', marginBottom: 4 },
  dot: { height: 10, width: 10, borderRadius: 5, backgroundColor: C.border },
  hero: { borderRadius: 24, padding: 24, alignItems: 'center', gap: 10, borderWidth: 1, borderColor: '#4a4000' },
  logo: { width: 96, height: 96, borderRadius: 30, backgroundColor: C.y, alignItems: 'center', justifyContent: 'center' },
  heroTitle: { color: C.fg, fontSize: 32, fontWeight: '900' },
  heroSub: { color: C.mut, fontSize: 16, textAlign: 'center', lineHeight: 22 },
  feature: { flexDirection: 'row', gap: 14, alignItems: 'center', paddingVertical: 4 },
  featureIcon: { width: 46, height: 46, borderRadius: 14, backgroundColor: '#2b2500', alignItems: 'center', justifyContent: 'center' },
  stepTitle: { color: C.fg, fontSize: 28, fontWeight: '800', marginVertical: 6 },
  mode: { flexDirection: 'row', gap: 14, alignItems: 'center', padding: 18, borderRadius: 18, borderWidth: 2, borderColor: C.border, backgroundColor: C.card },
  perm: { flexDirection: 'row', gap: 12, alignItems: 'center', paddingVertical: 6 },
});
