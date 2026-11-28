import { CameraView } from 'expo-camera';
import { useEffect, useRef } from 'react';
import { AppState, StyleSheet } from 'react-native';

import { api } from '../lib/api';
import { shrink } from '../lib/vision';

const SHOTS = 5;
const GAP_MS = 30000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Sits behind the black SOS screen. Once the alert exists it takes 5 photos (right away, then every
// 30 s) and uploads them for the family view. Android blocks the camera while the app is in the
// background (e.g. during the SOS call), so a due photo waits until the app is back in front.
export default function SOSCamera({ alertId }) {
  const cam = useRef(null);
  const ready = useRef(false);

  useEffect(() => {
    if (!alertId) return undefined;
    let alive = true;
    const start = Date.now();
    (async () => {
      for (let n = 0; n < SHOTS && alive; n++) {
        await wait(Math.max(0, start + n * GAP_MS - Date.now()));
        for (let attempt = 0; attempt < 3 && alive; attempt++) {
          while (alive && (AppState.currentState !== 'active' || !ready.current || !cam.current)) await wait(1000);
          if (!alive) return;
          try {
            const pic = await cam.current.takePictureAsync({ quality: 0.7, shutterSound: false });
            const small = await shrink(pic.uri, 1024, 0.7);
            await api.image(`/sos/${alertId}/photo/`, small.base64, { source: 'phone' }, { timeout: 30000, retries: 1 });
            break;
          } catch (e) {
            if (e?.status === 409 || e?.status === 404) return; // already has 5 photos, or alert gone
            await wait(3000);
          }
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [alertId]);

  return (
    <CameraView
      ref={cam}
      style={StyleSheet.absoluteFill}
      facing="back"
      animateShutter={false}
      onCameraReady={() => {
        ready.current = true;
      }}
    />
  );
}
