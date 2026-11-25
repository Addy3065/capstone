import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

import { api, configureApi, normalizeUrl } from './api';
import { configureSpeech } from './speech';

const KEY = 'visionassist.settings.v1';

export const DEFAULTS = {
  onboarded: false,
  serverUrl: '',
  token: '',
  user: null,
  mode: 'phone',
  speechRate: 1,
  voice: true,
  haptics: true,
  fallDetection: true,
  fallSensitivity: 2,
  phoneImuBackup: true,
  shakeSOS: false,
  sosCountdown: 10,
  obstacleCm: 100,
  trackLocation: true,
  scanInterval: 2,
  announceDeviceEvents: true,
  keepAwake: false,
  findTarget: 'bottle',
  cameraSource: 'phone',
};

const SERVER_FIELDS = {
  mode: 'mode',
  speechRate: 'speech_rate',
  fallDetection: 'fall_detection',
  fallSensitivity: 'fall_sensitivity',
  obstacleCm: 'obstacle_alert_cm',
  sosCountdown: 'sos_countdown',
};

const AppContext = createContext(null);

function apply(next) {
  configureApi({ baseUrl: normalizeUrl(next.serverUrl), token: next.token });
  configureSpeech({ rate: next.speechRate, enabled: next.voice, haptics: next.haptics });
}

export function AppProvider({ children }) {
  const [settings, setSettings] = useState(DEFAULTS);
  const [ready, setReady] = useState(false);
  const ref = useRef(DEFAULTS);

  const commit = useCallback((next) => {
    ref.current = next;
    apply(next);
    setSettings(next);
    AsyncStorage.setItem(KEY, JSON.stringify(next)).catch(() => {});
  }, []);

  useEffect(() => {
    AsyncStorage.getItem(KEY)
      .then((raw) => {
        const saved = raw ? { ...DEFAULTS, ...JSON.parse(raw) } : DEFAULTS;
        if (saved.token && saved.serverUrl) saved.onboarded = true;
        ref.current = saved;
        apply(saved);
        setSettings(saved);
      })
      .catch(() => {})
      .finally(() => setReady(true));
  }, []);

  const update = useCallback(
    (patch) => {
      const next = { ...ref.current, ...patch };
      if (patch.serverUrl !== undefined) next.serverUrl = normalizeUrl(patch.serverUrl);
      commit(next);
      const profile = {};
      Object.entries(patch).forEach(([k, v]) => {
        if (SERVER_FIELDS[k]) profile[SERVER_FIELDS[k]] = v;
      });
      if (Object.keys(profile).length && next.token) api.patch('/auth/me/', { profile }).catch(() => {});
    },
    [commit],
  );

  const signIn = useCallback(
    (token, user) => {
      const p = user?.profile || {};
      const s = ref.current;
      commit({
        ...s,
        onboarded: true,
        token,
        user,
        speechRate: p.speech_rate ?? s.speechRate,
        fallDetection: p.fall_detection ?? s.fallDetection,
        fallSensitivity: p.fall_sensitivity ?? s.fallSensitivity,
        obstacleCm: p.obstacle_alert_cm ?? s.obstacleCm,
        sosCountdown: p.sos_countdown ?? s.sosCountdown,
      });
      if (p.mode !== s.mode) api.patch('/auth/me/', { profile: { mode: s.mode } }).catch(() => {});
    },
    [commit],
  );

  const setUser = useCallback((user) => commit({ ...ref.current, user }), [commit]);

  const signOut = useCallback(
    (remote = true) => {
      if (remote) api.post('/auth/logout/').catch(() => {});
      commit({ ...ref.current, token: '', user: null });
    },
    [commit],
  );

  useEffect(() => {
    configureApi({ onUnauthorized: () => signOut(false) });
  }, [signOut]);

  const value = useMemo(
    () => ({ settings, ready, update, signIn, signOut, setUser }),
    [settings, ready, update, signIn, signOut, setUser],
  );
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export const useApp = () => useContext(AppContext);
