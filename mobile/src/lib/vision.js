import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

import { api } from './api';

export async function shrink(uri, width = 960, compress = 0.72) {
  const image = await ImageManipulator.manipulate(uri).resize({ width }).renderAsync();
  return image.saveAsync({ compress, format: SaveFormat.JPEG, base64: true });
}

export async function analyze(task, uri) {
  const small = await shrink(uri);
  const result = await api.image(`/vision/${task}/`, small.base64, { source: 'phone' });
  return { ...result, localUri: small.uri };
}

export const proximityColor = (p) => (p === 'very close' ? '#FF453A' : p === 'near' ? '#FF9F0A' : '#32D74B');

// One live walking-guidance frame: small and light so the round trip stays fast.
export async function walkFrame(uri) {
  const small = await shrink(uri, 480, 0.55);
  const result = await api.image('/vision/walk/', small.base64, { source: 'phone' }, { timeout: 8000, retries: 0 });
  return { ...result, localUri: small.uri };
}

export const levelColor = (l) => (l === 'stop' ? '#FF453A' : l === 'caution' ? '#FF9F0A' : '#32D74B');
