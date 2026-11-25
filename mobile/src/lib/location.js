import * as Location from 'expo-location';

const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);

export async function ensureLocationPermission() {
  const current = await Location.getForegroundPermissionsAsync();
  if (current.granted) return true;
  const { granted } = await Location.requestForegroundPermissionsAsync();
  return granted;
}

export async function currentPosition() {
  if (!(await ensureLocationPermission())) throw new Error('Location permission denied');
  try {
    return await withTimeout(Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }), 12000);
  } catch {
    const last = await Location.getLastKnownPositionAsync();
    if (last) return last;
    throw new Error('Could not get GPS location');
  }
}

export async function describePlace(latitude, longitude) {
  try {
    const [a] = await withTimeout(Location.reverseGeocodeAsync({ latitude, longitude }), 8000);
    if (!a) return '';
    const parts = [a.name, a.street, a.district || a.subregion, a.city, a.region];
    return [...new Set(parts.filter(Boolean))].join(', ');
  } catch {
    return '';
  }
}

const DIRS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
export const compass = (deg) => DIRS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

export async function headingOnce() {
  try {
    const h = await withTimeout(Location.getHeadingAsync(), 3000);
    return h.trueHeading >= 0 ? h.trueHeading : h.magHeading;
  } catch {
    return null;
  }
}

export const mapsUrl = (lat, lng) => `https://maps.google.com/?q=${lat.toFixed(6)},${lng.toFixed(6)}`;

export function watchPosition(onUpdate, { interval = 15000, distance = 10 } = {}) {
  let sub = null;
  let stopped = false;
  ensureLocationPermission()
    .then((ok) => {
      if (!ok || stopped) return null;
      return Location.watchPositionAsync(
        { accuracy: Location.Accuracy.High, timeInterval: interval, distanceInterval: distance },
        onUpdate,
      );
    })
    .then((s) => {
      if (stopped) s?.remove();
      else sub = s;
    })
    .catch(() => {});
  return () => {
    stopped = true;
    sub?.remove();
  };
}

export async function describeHere(device) {
  let lat;
  let lng;
  let source = 'phone GPS';
  if (device?.gps_fix && device?.is_online) {
    lat = device.latitude;
    lng = device.longitude;
    source = 'glasses GPS';
  } else {
    const pos = await currentPosition();
    lat = pos.coords.latitude;
    lng = pos.coords.longitude;
  }
  const [place, heading] = await Promise.all([describePlace(lat, lng), headingOnce()]);
  const facing = heading != null ? ` You are facing ${compass(heading)}.` : '';
  const text = place ? `You are near ${place}.${facing}` : `Latitude ${lat.toFixed(4)}, longitude ${lng.toFixed(4)}.${facing}`;
  return { text, source, latitude: lat, longitude: lng };
}
