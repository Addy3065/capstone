import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import SOSCamera from '../components/SOSCamera';

import { api, onConnectionChange } from './api';
import { watchPosition } from './location';
import { startMotion } from './motion';
import { ensureSOSPermissions, sendSOS } from './sos';
import { buzz, isScreenReaderOn, say, setSOSLock } from './speech';
import { stopListening } from './voice';
import { useApp } from './store';
import { C } from './theme';

const SafetyContext = createContext(null);

let quietUntil = 0;
export const quietDeviceVision = (ms = 30000) => {
  quietUntil = Date.now() + ms;
};

// While walking guidance runs on the glasses feed, it already speaks camera and LiDAR hazards live,
// so the slower event feed stays quiet about them.
let glassesGuide = false;
export const setGlassesGuide = (on) => {
  glassesGuide = on;
};

// Glasses buttons: 'sos' is handled here, 'mode' and 'voice' by the VoiceBar (it has the router and mic).
const buttonListeners = new Set();
export const onGlassesButton = (fn) => {
  buttonListeners.add(fn);
  return () => buttonListeners.delete(fn);
};

const DEVICE_ANNOUNCE = {
  obstacle: (e) => [e.message, buzz.warning],
  sos: (e) => [e.message, buzz.error],
  detection: (e) => [e.message, buzz.tap],
  ocr: (e) => [e.message, buzz.tap],
  battery: (e) => [e.message, buzz.warning],
};

export function SafetyProvider({ children }) {
  const { settings } = useApp();
  const [countdown, setCountdown] = useState(null);
  const [activeSOS, setActiveSOS] = useState(null);
  const [position, setPosition] = useState(null);
  const [lastResult, setLastResult] = useState(null);
  const [server, setServer] = useState({ online: null, vision: null, detail: '' });
  const [sensors, setSensors] = useState(null);
  const listeners = useRef(new Set());
  const timer = useRef(null);
  const lastEventId = useRef(null);
  const lastPost = useRef(0);
  const sosRef = useRef(null);
  const s = settings;

  useEffect(() => {
    sosRef.current = activeSOS;
  }, [activeSOS]);

  // During an SOS (countdown or active) every other feature pauses: no other speech, no voice
  // commands, no walk guidance or navigation, and no camera except the 5 SOS photos.
  const sos = !!countdown || !!activeSOS;
  useEffect(() => {
    setSOSLock(sos);
    if (sos) stopListening();
  }, [sos]);

  // Existing installs never saw the onboarding prompt for texts and calls.
  useEffect(() => {
    if (s.token) ensureSOSPermissions();
  }, [s.token]);

  const refreshSOS = useCallback(() => api.get('/sos/active/').then(setActiveSOS).catch(() => {}), []);

  const checkServer = useCallback(async () => {
    try {
      const h = await api.get('/health/', { timeout: 6000, retries: 0 });
      setServer({ online: true, vision: h.vision, detail: '' });
      return true;
    } catch (e) {
      setServer((prev) => ({ ...prev, online: false, detail: e.message }));
      return false;
    }
  }, []);

  useEffect(
    () =>
      onConnectionChange((ok, detail) =>
        setServer((prev) => (prev.online === ok ? prev : { ...prev, online: ok, detail: detail || '' })),
      ),
    [],
  );

  useEffect(() => {
    if (!s.token || !s.serverUrl) return undefined;
    checkServer();
    const id = setInterval(checkServer, 15000);
    return () => clearInterval(id);
  }, [s.token, s.serverUrl, checkServer]);

  const fire = useCallback(
    async (trigger) => {
      say('Sending emergency alert now.', { force: true });
      const res = await sendSOS({ trigger, name: s.user?.profile?.full_name || s.user?.username });
      setLastResult(res);
      if (res.alert) setActiveSOS(res.alert);
      const text = {
        sent: `Emergency message sent to your contacts.`,
        opened: 'Emergency message is ready in your messages app. Press send.',
        failed: 'Could not send the emergency text.',
        none: 'No contacts to text.',
      }[res.sms];
      say(`${text}${res.caller ? ` Calling ${res.caller}.` : ''}`, { force: true });
      buzz.error();
      return res;
    },
    [s.user],
  );

  const stopTimer = () => {
    clearInterval(timer.current);
    timer.current = null;
  };

  const startCountdown = useCallback(
    (trigger, reason, seconds) => {
      if (timer.current || sosRef.current) return;
      let left = seconds ?? s.sosCountdown;
      setCountdown({ left, trigger, reason });
      buzz.error();
      say(`${reason}. Sending emergency alert in ${left} seconds. Double tap anywhere on the screen if you are safe.`, { force: true });
      timer.current = setInterval(() => {
        left -= 1;
        buzz.warning();
        if (left <= 0) {
          stopTimer();
          setCountdown(null);
          fire(trigger);
          return;
        }
        if (left <= 5) say(String(left), { force: true });
        setCountdown({ left, trigger, reason });
      }, 1000);
    },
    [s.sosCountdown, fire],
  );

  const cancelCountdown = useCallback(() => {
    if (!timer.current) return;
    stopTimer();
    setCountdown(null);
    buzz.success();
    say('S O S stopped. You are safe.', { force: true });
    api.post('/events/', { kind: 'sos', severity: 'info', source: 'phone', message: 'Alert countdown cancelled by user' }).catch(() => {});
  }, []);

  const cancelSOS = useCallback(async () => {
    const alert = sosRef.current;
    if (!alert) return;
    try {
      await api.post(`/sos/${alert.id}/cancel/`);
    } catch {}
    setActiveSOS(null);
    buzz.success();
    say('S O S stopped. You are safe. Your contacts have been told.', { force: true });
  }, []);

  useEffect(() => () => stopTimer(), []);

  // The SOS screen stops on a double tap anywhere. With TalkBack on, its own double tap activates
  // the screen once, so a single activation counts.
  const lastTap = useRef(0);
  const onSOSTap = () => {
    const now = Date.now();
    if (!isScreenReaderOn() && now - lastTap.current > 450) {
      lastTap.current = now;
      return;
    }
    lastTap.current = 0;
    if (timer.current) cancelCountdown();
    else cancelSOS();
  };

  const phoneImu = s.fallDetection && (s.mode === 'phone' || s.phoneImuBackup);
  const motionOn = !!s.token && (phoneImu || s.shakeSOS);
  useEffect(() => {
    if (!motionOn) return undefined;
    const stop = startMotion({
      sensitivity: s.fallSensitivity,
      fall: phoneImu,
      shake: s.shakeSOS,
      onSample: (v) => listeners.current.forEach((fn) => fn(v)),
      onStatus: (acc, gyro) => setSensors({ acc: !!acc, gyro: !!gyro }),
      onFall: (info) => {
        api.post('/events/', {
          kind: 'fall', severity: 'critical', source: 'phone', message: 'Fall detected by phone sensors', data: info,
        }).catch(() => {});
        startCountdown('fall', 'Fall detected');
      },
      onShake: () => startCountdown('shake', 'Shake detected'),
    });
    return stop;
  }, [motionOn, phoneImu, s.shakeSOS, s.fallSensitivity, startCountdown]);

  useEffect(() => {
    if (!s.token || !s.trackLocation) return undefined;
    return watchPosition(
      (pos) => {
        setPosition(pos);
        const now = Date.now();
        const gap = sosRef.current ? 5000 : 15000;
        if (now - lastPost.current < gap) return;
        lastPost.current = now;
        const { latitude, longitude, accuracy, speed, heading } = pos.coords;
        api.post('/locations/', { latitude, longitude, accuracy, speed, heading, source: 'phone' }).catch(() => {});
      },
      { interval: 5000, distance: 5 },
    );
  }, [s.token, s.trackLocation]);

  const fallRef = useRef({});
  useEffect(() => {
    fallRef.current = { on: s.fallDetection, start: startCountdown, sos: !!timer.current || !!sosRef.current };
  });

  useEffect(() => {
    if (!s.token) return undefined;
    let alive = true;
    lastEventId.current = null;
    refreshSOS();
    const poll = async () => {
      try {
        if (lastEventId.current === null) {
          const latest = await api.get('/events/?limit=1');
          lastEventId.current = latest?.[0]?.id ?? 0;
          return;
        }
        const events = await api.get(`/events/?since_id=${lastEventId.current}&limit=20`);
        if (!alive || !events?.length) return;
        lastEventId.current = events[events.length - 1].id;
        if (events.some((e) => e.kind === 'sos')) refreshSOS();
        // A fall seen by the glasses starts the same countdown as a phone fall; the phone sends the SOS.
        if (fallRef.current.on && events.some((e) => e.kind === 'fall' && e.source === 'device')) {
          fallRef.current.start('fall', 'Fall detected by your glasses');
        }
        const presses = events.filter((e) => e.kind === 'button' && e.source === 'device');
        presses.forEach((e) => {
          const action = e.data?.action;
          if (action === 'sos') fallRef.current.start('device_button', 'S O S button pressed on your glasses');
          else if (action && !fallRef.current.sos) buttonListeners.forEach((fn) => fn(action));
        });
        const device = events.filter((e) => (e.source === 'device' || e.source === 'camera') && e.kind !== 'button')
          .filter((e) => !(glassesGuide && (e.kind === 'obstacle' || e.kind === 'detection')));
        if (s.announceDeviceEvents && device.length) {
          const e = device.find((x) => x.severity === 'critical') || device[device.length - 1];
          const handler = DEVICE_ANNOUNCE[e.kind];
          const quiet = Date.now() < quietUntil && (e.kind === 'detection' || e.kind === 'ocr');
          if (handler && !quiet) {
            const [text, haptic] = handler(e);
            haptic();
            say(text);
          }
        }
      } catch {}
    };
    poll();
    // Faster with glasses, so their buttons respond within about a second.
    const id = setInterval(poll, s.mode === 'device' ? 1000 : 3000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [s.token, s.mode, s.announceDeviceEvents, refreshSOS]);

  useEffect(() => {
    if (s.keepAwake) activateKeepAwakeAsync('guardian').catch(() => {});
    else deactivateKeepAwake('guardian').catch(() => {});
  }, [s.keepAwake]);

  const subscribeMotion = useCallback((fn) => {
    listeners.current.add(fn);
    return () => listeners.current.delete(fn);
  }, []);

  const value = useMemo(
    () => ({
      sos, countdown, startCountdown, cancelCountdown, activeSOS, refreshSOS, cancelSOS, fire,
      position, lastResult, motionOn, subscribeMotion, server, checkServer, sensors,
    }),
    [sos, countdown, startCountdown, cancelCountdown, activeSOS, refreshSOS, cancelSOS, fire, position, lastResult, motionOn, subscribeMotion, server, checkServer, sensors],
  );

  return (
    <SafetyContext.Provider value={value}>
      {children}
      <Modal visible={!!countdown || !!activeSOS} animationType="fade" transparent={false} statusBarTranslucent onRequestClose={() => {}}>
        <View style={st.root}>
        <SOSCamera alertId={activeSOS?.id} />
        <Pressable
          style={st.modal}
          onPress={onSOSTap}
          accessibilityRole="button"
          accessibilityLabel={countdown
            ? `S O S. ${countdown.reason}. Sending alert in ${countdown.left} seconds. Double tap if you are safe.`
            : 'S O S active. Your contacts have been alerted. Double tap if you are safe.'}
        >
          <Text style={st.sos}>SOS</Text>
          <Text style={st.info}>{countdown ? `${countdown.reason}\nSending alert in ${countdown.left}` : 'Alert sent to your contacts'}</Text>
          <Text style={st.hint}>{"Double-tap anywhere if you're safe"}</Text>
        </Pressable>
        </View>
      </Modal>
    </SafetyContext.Provider>
  );
}

export const useSafety = () => useContext(SafetyContext);

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  modal: { flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center', padding: 32, gap: 24 },
  sos: { color: C.red, fontSize: 120, fontWeight: '800', letterSpacing: 4 },
  info: { color: C.fg, fontSize: 22, fontWeight: '600', textAlign: 'center', lineHeight: 30 },
  hint: { color: C.mut, fontSize: 17, textAlign: 'center', position: 'absolute', bottom: 64, left: 32, right: 32 },
});
