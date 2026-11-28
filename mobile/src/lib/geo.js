const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;

export function distanceM(a, b) {
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function bearing(a, b) {
  const y = Math.sin(rad(b.longitude - a.longitude)) * Math.cos(rad(b.latitude));
  const x =
    Math.cos(rad(a.latitude)) * Math.sin(rad(b.latitude)) -
    Math.sin(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.cos(rad(b.longitude - a.longitude));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export const relative = (target, heading) => ((target - heading + 540) % 360) - 180;

export function clockOf(rel) {
  const h = Math.round(((rel + 360) % 360) / 30) % 12;
  return h === 0 ? 12 : h;
}

export function formatDistance(m) {
  if (m == null) return '–';
  if (m < 1000) return `${Math.round(m)} m`;
  return `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
}

export function spokenDistance(m) {
  if (m < 1000) return `${Math.round(m / 5) * 5 || Math.round(m)} meters`;
  return `${(m / 1000).toFixed(1)} kilometers`;
}

export function turnHint(rel) {
  const a = Math.abs(rel);
  if (a < 20) return 'straight ahead';
  if (a > 150) return 'behind you';
  return `${a < 60 ? 'slightly ' : ''}to your ${rel > 0 ? 'right' : 'left'}`;
}

// Shortest distance in metres from a point to a path of [lat, lng] pairs (flat-earth, fine at street scale).
export function distanceToPath(p, path) {
  if (!path?.length) return Infinity;
  const kx = 111320 * Math.cos(rad(p.latitude));
  const ky = 110540;
  const xy = ([lat, lng]) => [(lng - p.longitude) * kx, (lat - p.latitude) * ky];
  let best = Infinity;
  for (let i = 0; i < path.length - 1; i += 1) {
    const [ax, ay] = xy(path[i]);
    const [bx, by] = xy(path[i + 1]);
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return path.length === 1 ? Math.hypot(...xy(path[0])) : best;
}

export const spokenDuration = (s) => (s < 90 ? 'about a minute' : `about ${Math.round(s / 60)} minutes`);
