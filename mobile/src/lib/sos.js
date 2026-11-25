import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SMS from 'expo-sms';
import { Linking } from 'react-native';

import { api } from './api';
import { currentPosition, describePlace, mapsUrl } from './location';

const CONTACTS_KEY = 'visionassist.contacts.v1';

export const cacheContacts = (list) => AsyncStorage.setItem(CONTACTS_KEY, JSON.stringify(list || [])).catch(() => {});

export async function cachedContacts() {
  try {
    return JSON.parse((await AsyncStorage.getItem(CONTACTS_KEY)) || '[]');
  } catch {
    return [];
  }
}

export async function sendSOS({ trigger = 'app', note = '', name = 'Vision Assist user' } = {}) {
  let lat = null;
  let lng = null;
  let address = '';
  try {
    const pos = await currentPosition();
    lat = pos.coords.latitude;
    lng = pos.coords.longitude;
    address = await describePlace(lat, lng);
  } catch {}

  let alert = null;
  let error = null;
  try {
    alert = await api.post('/sos/', { trigger, latitude: lat, longitude: lng, address, note });
    if (alert?.contacts) cacheContacts(alert.contacts);
  } catch (e) {
    error = e;
  }

  const contacts = alert?.contacts ?? (await cachedContacts());
  const message =
    alert?.message ??
    [`EMERGENCY SOS from ${name}.`, lat != null ? `Location: ${mapsUrl(lat, lng)}` : 'Location unavailable.', address]
      .filter(Boolean)
      .join('\n');

  const phones = contacts.filter((c) => c.notify_sms !== false).map((c) => c.phone);
  let smsOpened = false;
  if (phones.length && (await SMS.isAvailableAsync())) {
    try {
      await SMS.sendSMSAsync(phones, message);
      smsOpened = true;
    } catch {}
  }
  const caller = contacts.find((c) => c.call_on_sos);
  if (caller) Linking.openURL(`tel:${caller.phone}`).catch(() => {});

  return { alert, message, error, smsOpened, contacts: contacts.length, latitude: lat, longitude: lng, address };
}
