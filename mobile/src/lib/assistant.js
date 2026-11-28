import * as Battery from 'expo-battery';
import { useRouter } from 'expo-router';
import { useCallback } from 'react';

import { api } from './api';
import { HELP } from './commands';
import { currentPosition, describeHere } from './location';
import { useSafety } from './safety';
import { say, sayUI, stopSpeaking } from './speech';
import { useApp } from './store';

export function useAssistant() {
  const router = useRouter();
  const safety = useSafety();
  const { settings } = useApp();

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
          router.push(`/vision?task=${cmd.task}&auto=1&t=${Date.now()}`);
          break;
        case 'page':
          sayUI(cmd.name);
          router.navigate(cmd.path);
          break;
        case 'back':
          if (router.canGoBack()) router.back();
          else router.navigate('/home');
          break;
        case 'guide': {
          const want = (cmd.place || '').toLowerCase();
          if (!want) {
            say('Where to? Opening your places.');
            router.push('/places');
            break;
          }
          // A saved place wins; otherwise search the map near the user.
          const places = await api.get('/places/').catch(() => []);
          const hit = places.find((p) => p.name.toLowerCase().includes(want) || want.includes(p.name.toLowerCase()) || p.kind === want);
          if (hit) {
            router.push(`/guide?id=${hit.id}`);
            break;
          }
          say(`Searching for ${want}`);
          try {
            const here = safety.position || (await currentPosition());
            const [top] = await api.get(`/places/search/?q=${encodeURIComponent(want)}&near=${here.coords.latitude},${here.coords.longitude}`);
            if (!top) throw new Error(`I could not find ${want} on the map.`);
            router.push({ pathname: '/guide', params: { lat: top.latitude, lng: top.longitude, name: top.name, address: top.address } });
          } catch (e) {
            say(e.message);
            router.push('/places');
          }
          break;
        }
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
    [router, safety, settings.mode],
  );
}
