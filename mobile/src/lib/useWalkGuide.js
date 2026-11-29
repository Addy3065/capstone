import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from './api';
import { setGlassesGuide, useSafety } from './safety';
import { buzz, say, stopSpeaking } from './speech';
import { useApp } from './store';
import { walkFrame } from './vision';

// How often an unchanged instruction is repeated while walking.
const REPEAT_MS = { stop: 3000, caution: 6000, clear: 15000 };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Live footpath guidance. Phone camera: frames flow back-to-back to /vision/walk/. Glasses (Glasses
// mode and online): the ESP32-CAM streams to the server and the phone polls /device/live/, which
// fuses the camera result with the LiDAR distance. Either way the result is spoken the same way. `hazardsOnly` (used during route navigation) keeps quiet while the path is clear,
// so turn-by-turn directions are not drowned out.
export function useWalkGuide({ hazardsOnly = false } = {}) {
  const cam = useRef(null);
  const running = useRef(false);
  const memory = useRef({ key: '', level: 'clear', lastSpoken: 0 });
  const [walk, setWalk] = useState(null);
  const [looping, setLooping] = useState(false);
  const [error, setError] = useState(null);
  const [pictureSize, setPictureSize] = useState(undefined);
  const { sos } = useSafety();
  const { settings } = useApp();
  const resumeAfterSOS = useRef(false);
  const [source, setSource] = useState('phone');
  const sourceRef = useRef('phone');

  const handle = (res) => {
    const m = memory.current;
    const now = Date.now();
    const changed = res.key !== m.key;
    if (hazardsOnly && res.level === 'clear') {
      if (m.level !== 'clear') say('Path clear', { interrupt: false });
    } else if (changed || now - m.lastSpoken > REPEAT_MS[res.level]) {
      if (res.level === 'stop') buzz.error();
      else if (res.level === 'caution' && changed) buzz.warning();
      // A new stop always cuts in; other updates wait for the current sentence unless something changed.
      say(res.level === 'clear' && !changed ? 'Clear' : res.speak, { interrupt: changed || res.level === 'stop' });
      m.lastSpoken = now;
    }
    m.key = res.key;
    m.level = res.level;
  };

  const shot = async () => {
    if (!cam.current) throw new Error('Camera is not ready yet.');
    const pic = await cam.current.takePictureAsync({ quality: 0.5, shutterSound: false });
    return pic.uri;
  };

  // The next frame is captured while the previous one is being analysed.
  const loop = async () => {
    let inFlight = null;
    while (running.current) {
      try {
        const uri = await shot();
        if (inFlight) await inFlight;
        if (!running.current) break;
        inFlight = walkFrame(uri)
          .then((res) => {
            if (!running.current) return;
            setWalk(res);
            setError(null);
            handle(res);
          })
          .catch(async (e) => {
            setError(e.message);
            if (running.current && Date.now() - memory.current.lastSpoken > (hazardsOnly ? 30000 : 6000)) {
              say('Connection slow. Walk carefully.', { interrupt: false });
              memory.current.lastSpoken = Date.now();
            }
            await wait(1500);
          });
      } catch (e) {
        setError(e.message);
        await wait(1000);
      }
    }
  };

  const glassesLoop = async () => {
    let lastFeed = Date.now();
    while (running.current) {
      try {
        const res = await api.get('/device/live/', { timeout: 4000, retries: 0 });
        if (!running.current) break;
        if (res.camera || res.distance_cm != null) {
          lastFeed = Date.now();
          setWalk(res);
          setError(null);
          handle(res);
        } else if (Date.now() - lastFeed > 8000) {
          setError('The glasses are not sending anything.');
          say('Glasses camera is not sending. Check the glasses.', { interrupt: false });
          lastFeed = Date.now();
        }
      } catch (e) {
        setError(e.message);
      }
      await wait(400);
    }
  };

  const loopRef = useRef(null);
  useEffect(() => {
    loopRef.current = { phone: loop, glasses: glassesLoop };
  });

  const start = useCallback(async (announce = 'default') => {
    if (running.current) return;
    running.current = true;
    memory.current = { key: '', level: 'clear', lastSpoken: 0 };
    setWalk(null);
    setLooping(true);
    activateKeepAwakeAsync('walk').catch(() => {});
    let glasses = false;
    if (settings.mode === 'device') {
      const devices = await api.get('/devices/').catch(() => []);
      glasses = !!devices?.[0]?.is_online;
    }
    if (!running.current) return;
    sourceRef.current = glasses ? 'glasses' : 'phone';
    setSource(sourceRef.current);
    setGlassesGuide(glasses);
    if (announce === 'default') {
      say(glasses ? 'Walking guidance on, using your glasses.' : 'Walking guidance on. Hold the phone at chest height.');
    } else if (announce) say(announce);
    setTimeout(() => loopRef.current[sourceRef.current](), glasses ? 0 : 800);
  }, [settings.mode]);

  const stop = useCallback((announce) => {
    if (!running.current) return;
    running.current = false;
    setLooping(false);
    setGlassesGuide(false);
    deactivateKeepAwake('walk').catch(() => {});
    stopSpeaking();
    if (announce) say(announce);
  }, []);

  // SOS pauses guidance (the screen also drops its camera); it picks up again quietly afterwards.
  useEffect(() => {
    if (sos && running.current) {
      resumeAfterSOS.current = true;
      stop();
    } else if (!sos && resumeAfterSOS.current) {
      resumeAfterSOS.current = false;
      start(null);
    }
  }, [sos, start, stop]);

  useEffect(() => () => {
    if (running.current) setGlassesGuide(false);
    running.current = false;
    deactivateKeepAwake('walk').catch(() => {});
  }, []);

  // Live guidance only needs a small frame; capturing one is much faster than a full photo.
  const pickSize = useCallback(async () => {
    if (pictureSize !== undefined) return;
    try {
      const sizes = (await cam.current?.getAvailablePictureSizesAsync()) || [];
      const dims = sizes
        .map((v) => ({ v, n: v.split('x').map(Number) }))
        .filter(({ n }) => n.length === 2 && Math.max(...n) >= 640)
        .sort((a, b) => a.n[0] * a.n[1] - b.n[0] * b.n[1]);
      setPictureSize(dims[0]?.v ?? null);
    } catch {
      setPictureSize(null);
    }
  }, [pictureSize]);

  return { cam, walk, setWalk, looping, error, start, stop, pictureSize, pickSize, source };
}
