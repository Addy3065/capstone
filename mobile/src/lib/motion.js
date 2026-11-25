import { Accelerometer, Gyroscope } from 'expo-sensors';

const PROFILES = {
  1: { freefall: 0.35, impact: 3.0, gyro: 5 },
  2: { freefall: 0.5, impact: 2.5, gyro: 4 },
  3: { freefall: 0.6, impact: 2.0, gyro: 3 },
};

const angleBetween = (a, b) => {
  const dot = a.x * b.x + a.y * b.y + a.z * b.z;
  const n = Math.hypot(a.x, a.y, a.z) * Math.hypot(b.x, b.y, b.z) || 1;
  return (Math.acos(Math.max(-1, Math.min(1, dot / n))) * 180) / Math.PI;
};

export function startMotion({ sensitivity = 2, fall = true, shake = false, onFall, onShake, onSample, onStatus }) {
  const p = PROFILES[sensitivity] || PROFILES[2];
  let orient = { x: 0, y: 0, z: 1 };
  let freefallAt = 0;
  let freefallOrient = null;
  let impact = null;
  let lastFall = 0;
  let peaks = [];
  let lastShake = 0;
  let lastSample = 0;
  let gyroPeak = 0;
  let gyroPeakAt = 0;

  const onGyro = ({ x, y, z }) => {
    const w = Math.hypot(x, y, z);
    if (w > gyroPeak || Date.now() - gyroPeakAt > 3000) {
      gyroPeak = w;
      gyroPeakAt = Date.now();
    }
  };

  const onAccel = ({ x, y, z }) => {
    const now = Date.now();
    const m = Math.hypot(x, y, z);

    if (now - lastSample > 150) {
      lastSample = now;
      onSample?.({ x, y, z, m, gyro: gyroPeak });
    }

    if (shake) {
      if (m > 2.2 && (!peaks.length || now - peaks[peaks.length - 1] > 150)) peaks.push(now);
      peaks = peaks.filter((t) => now - t < 2000);
      if (peaks.length >= 5 && now - lastShake > 6000) {
        lastShake = now;
        peaks = [];
        impact = null;
        onShake?.();
        return;
      }
    }

    if (!fall || now - lastFall < 15000) return;

    if (!impact) {
      orient = { x: orient.x * 0.9 + x * 0.1, y: orient.y * 0.9 + y * 0.1, z: orient.z * 0.9 + z * 0.1 };
      if (m < p.freefall) {
        if (now - freefallAt > 1500) freefallOrient = { ...orient };
        freefallAt = now;
      }
      const hadFreefall = now - freefallAt < 1200;
      if (m > p.impact && (hadFreefall || m > p.impact + 1.5) && now - lastShake > 3000) {
        impact = { at: now, peak: m, hadFreefall, before: freefallOrient || { ...orient }, n: 0, sum: 0, sq: 0, v: { x: 0, y: 0, z: 0 } };
      }
      return;
    }

    const dt = now - impact.at;
    impact.peak = Math.max(impact.peak, m);
    if (dt > 900) {
      impact.n += 1;
      impact.sum += m;
      impact.sq += m * m;
      impact.v = { x: impact.v.x + x, y: impact.v.y + y, z: impact.v.z + z };
    }
    if (dt > 2600) {
      const mean = impact.sum / Math.max(impact.n, 1);
      const sd = Math.sqrt(Math.max(impact.sq / Math.max(impact.n, 1) - mean * mean, 0));
      const angle = angleBetween(impact.before, impact.v);
      const still = sd < 0.25 && mean > 0.7 && mean < 1.3;
      const rotated = angle > 40 || gyroPeak > p.gyro;
      if (still && (rotated || impact.hadFreefall)) {
        lastFall = now;
        onFall?.({ peak: +impact.peak.toFixed(2), angle: Math.round(angle), freefall: impact.hadFreefall, gyro: +gyroPeak.toFixed(1) });
      }
      impact = null;
    }
  };

  const subs = [];
  let stopped = false;
  (async () => {
    const [accOk, gyroOk] = await Promise.all([
      Accelerometer.isAvailableAsync().catch(() => false),
      Gyroscope.isAvailableAsync().catch(() => false),
    ]);
    if (stopped) return;
    try {
      if (gyroOk) {
        Gyroscope.setUpdateInterval(40);
        subs.push(Gyroscope.addListener(onGyro));
      }
    } catch {}
    try {
      if (accOk) {
        Accelerometer.setUpdateInterval(40);
        subs.push(Accelerometer.addListener(onAccel));
      }
    } catch {
      onStatus?.(false);
      return;
    }
    onStatus?.(accOk, gyroOk);
  })();

  return () => {
    stopped = true;
    subs.forEach((sub) => sub.remove());
  };
}
