import * as Battery from 'expo-battery';
import { useRouter } from 'expo-router';
import { useCallback } from 'react';

import { api } from './api';
import { HELP } from './commands';
import { describeHere } from './location';
import { useSafety } from './safety';
import { say, stopSpeaking } from './speech';
import { useApp } from './store';

export function useAssistant() {
  const router = useRouter();
  const safety = useSafety();
  const { settings, update } = useApp();

  return useCallback(
    async (cmd) => {
      if (!cmd) return;
      switch (cmd.type) {
        case 'sos':
          safety.startCountdown('app', 'Voice SOS', 3);
          break;
        case 'stop':
          stopSpeaking();
          break;
        case 'help':
          say(HELP);
          break;
        case 'vision':
          if (cmd.target) update({ findTarget: cmd.target });
          router.push(`/vision?task=${cmd.task}&auto=1&t=${Date.now()}`);
          break;
        case 'guide': {
          const places = await api.get('/places/').catch(() => []);
          const want = (cmd.place || '').toLowerCase();
          const hit = want && places.find((p) => p.name.toLowerCase().includes(want) || want.includes(p.name.toLowerCase()) || p.kind === want);
          if (hit) router.push(`/guide?id=${hit.id}`);
          else {
            say(want ? `I could not find ${want} in your saved places.` : 'Which place? Opening your saved places.');
            router.push('/places');
          }
          break;
        }
        case 'places':
          router.push('/places');
          break;
        case 'where': {
          say('Finding your location');
          const devices = settings.mode === 'device' ? await api.get('/devices/').catch(() => []) : [];
          const here = await describeHere(devices[0]).catch((e) => ({ text: e.message }));
          say(here.text);
          break;
        }
        case 'time': {
          const now = new Date();
          say(`It is ${now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}, ${now.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}.`);
          break;
        }
        case 'battery': {
          const level = await Battery.getBatteryLevelAsync().catch(() => -1);
          say(level >= 0 ? `Phone battery is ${Math.round(level * 100)} percent.` : 'Battery level is not available.');
          break;
        }
        case 'medical':
          router.push('/medical');
          break;
        default:
          say(`Sorry, I did not understand "${cmd.text}". Say help to hear what I can do.`);
      }
    },
    [router, safety, settings.mode, update],
  );
}
