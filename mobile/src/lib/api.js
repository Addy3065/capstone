import * as Network from 'expo-network';

let cfg = { baseUrl: '', token: '' };
const listeners = new Set();

export const configureApi = (next) => {
  cfg = { ...cfg, ...next };
};

export const serverUrl = () => cfg.baseUrl;
export const authHeaders = () => (cfg.token ? { Authorization: `Token ${cfg.token}` } : {});

export function normalizeUrl(raw) {
  let url = String(raw || '').trim().replace(/\s+/g, '');
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  url = url.replace(/\/+$/, '').replace(/\/api$/i, '');
  if (!/:\d+$/.test(url.replace(/^https?:\/\//i, '')) && /^http:\/\/[\d.]+$/i.test(url)) url += ':8000';
  return url;
}

export const onConnectionChange = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const report = (ok, detail) => listeners.forEach((fn) => fn(ok, detail));

export class ApiError extends Error {
  constructor(message, { status = 0, data = null, network = false } = {}) {
    super(message);
    this.status = status;
    this.data = data;
    this.network = network;
  }
}

function errorMessage(data, status) {
  if (status === 401) return 'Session expired. Please sign in again.';
  if (status === 413) return 'Image too large for the server.';
  if (status === 503) return data?.detail || 'Vision models are not installed on the server.';
  if (status >= 500) return `Server error (${status}). Check the Django terminal for details.`;
  if (!data) return `Request failed (${status})`;
  if (typeof data === 'string') return data.slice(0, 160);
  if (data.detail) return data.detail;
  const first = Object.entries(data)[0];
  if (first) return `${first[0]}: ${[].concat(first[1]).join(' ')}`;
  return `Request failed (${status})`;
}

async function once(url, init, timeout) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function request(path, { method = 'GET', body, timeout = 20000, base, retries = 1, auth = true } = {}) {
  const root = normalizeUrl(base ?? cfg.baseUrl);
  if (!root) throw new ApiError('Server address is not set. Open Settings → Server.');
  const url = `${root}/api${path}`;
  const headers = { Accept: 'application/json' };
  if (auth && cfg.token) headers.Authorization = `Token ${cfg.token}`;
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let res;
  for (let attempt = 0; ; attempt += 1) {
    try {
      res = await once(url, init, timeout);
      break;
    } catch (e) {
      const timedOut = e?.name === 'AbortError';
      if (attempt < retries && !timedOut) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      const reason = timedOut ? `no reply within ${Math.round(timeout / 1000)} s` : e?.message || 'network error';
      report(false, reason);
      throw new ApiError(
        timedOut
          ? `Server at ${root} is not responding (${reason}). It may still be loading the AI models.`
          : `Cannot reach ${root} (${reason}). Check that the phone and server are on the same Wi-Fi and the server is running.`,
        { network: true },
      );
    }
  }

  report(true);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (res.status === 401 && auth && cfg.token) cfg.onUnauthorized?.();
  if (!res.ok) throw new ApiError(errorMessage(data, res.status), { status: res.status, data });
  return data;
}

export const api = {
  get: (p, o) => request(p, o),
  post: (p, body, o) => request(p, { retries: 0, ...o, method: 'POST', body: body ?? {} }),
  patch: (p, body, o) => request(p, { retries: 0, ...o, method: 'PATCH', body }),
  del: (p, o) => request(p, { retries: 0, ...o, method: 'DELETE' }),
  image: (p, base64, fields = {}, o) =>
    request(p, { timeout: 120000, retries: 1, ...o, method: 'POST', body: { image_b64: base64, ...fields } }),
};

export async function discoverServers({ port = 8000, onProgress } = {}) {
  const ip = await Network.getIpAddressAsync().catch(() => null);
  if (!ip || !/^\d+\.\d+\.\d+\.\d+$/.test(ip) || ip === '0.0.0.0') {
    throw new Error('Connect the phone to Wi-Fi first.');
  }
  const prefix = ip.split('.').slice(0, 3).join('.');
  const hosts = Array.from({ length: 254 }, (_, i) => `${prefix}.${i + 1}`);
  const found = [];
  let done = 0;
  const probe = async (host) => {
    const base = `http://${host}:${port}`;
    try {
      const res = await once(`${base}/api/health/`, { headers: { Accept: 'application/json' } }, 1500);
      const data = await res.json();
      if (data?.status === 'ok') found.push({ url: base, vision: data.vision });
    } catch {}
    done += 1;
    onProgress?.(done / hosts.length);
  };
  const queue = [...hosts];
  await Promise.all(
    Array.from({ length: 32 }, async () => {
      while (queue.length) await probe(queue.shift());
    }),
  );
  return { phoneIp: ip, servers: found };
}
