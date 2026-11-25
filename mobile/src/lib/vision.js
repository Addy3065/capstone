import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

import { api } from './api';

export async function shrink(uri, width = 960) {
  const image = await ImageManipulator.manipulate(uri).resize({ width }).renderAsync();
  return image.saveAsync({ compress: 0.72, format: SaveFormat.JPEG, base64: true });
}

export async function analyze(task, uri) {
  const small = await shrink(uri);
  const result = await api.image(`/vision/${task}/`, small.base64, { source: 'phone' });
  return { ...result, localUri: small.uri };
}

export const proximityColor = (p) => (p === 'very close' ? '#FF453A' : p === 'near' ? '#FF9F0A' : '#32D74B');

export { FIND_TARGETS } from './targets';

const PRODUCT_CODES = ['ean13', 'ean8', 'upc_a', 'upc_e', 'org.gs1.EAN-13', 'org.gs1.EAN-8', 'org.gs1.UPC-E'];

export async function describeCode(data, type = '') {
  const isProduct = /^\d{8,14}$/.test(data) && (PRODUCT_CODES.includes(type) || !type.includes('qr'));
  if (isProduct) {
    try {
      const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${data}.json?fields=product_name,brands,quantity,allergens_tags,nutrition_grades`);
      const json = await res.json();
      const p = json.product;
      if (json.status === 1 && p?.product_name) {
        const parts = [p.product_name, p.brands && `by ${p.brands.split(',')[0]}`, p.quantity].filter(Boolean).join(', ');
        const allergens = (p.allergens_tags || []).map((a) => a.replace(/^\w+:/, '')).slice(0, 4);
        return {
          data, icon: 'package-variant', title: 'Product',
          speak: `${parts}.${allergens.length ? ` Contains ${allergens.join(', ')}.` : ''}${p.nutrition_grades ? ` Nutrition grade ${p.nutrition_grades.toUpperCase()}.` : ''}`,
        };
      }
    } catch {}
    return { data, icon: 'barcode', title: 'Barcode', speak: `Barcode ${data.split('').join(' ')}. Product not found in the online database.` };
  }
  if (/^https?:\/\//i.test(data)) {
    const host = data.replace(/^https?:\/\//i, '').split('/')[0];
    return { data, icon: 'link-variant', title: 'Link', speak: `QR code with a web link to ${host}.` };
  }
  if (/^upi:\/\//i.test(data)) {
    const name = decodeURIComponent((data.match(/[?&]pn=([^&]+)/) || [])[1] || 'unknown');
    return { data, icon: 'qrcode', title: 'UPI payment code', speak: `UPI payment code for ${name}.` };
  }
  if (/^WIFI:/i.test(data)) {
    const ssid = (data.match(/S:([^;]+)/) || [])[1];
    return { data, icon: 'wifi', title: 'Wi-Fi', speak: `Wi-Fi network ${ssid || ''}.` };
  }
  return { data, icon: 'qrcode', title: 'QR code', speak: `QR code says: ${data}` };
}
