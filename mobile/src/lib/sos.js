import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SMS from 'expo-sms';
import { Linking, PermissionsAndroid, Platform } from 'react-native';

import Emergency from '../../modules/emergency';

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

const SMS_PERM = PermissionsAndroid.PERMISSIONS.SEND_SMS;
const CALL_PERM = PermissionsAndroid.PERMISSIONS.CALL_PHONE;

// Lets SOS send the text and start the call by itself. Asked once (onboarding / app start).
export async function ensureSOSPermissions() {
  if (Platform.OS !== 'android' || !Emergency) return false;
  try {
    const res = await PermissionsAndroid.requestMultiple([SMS_PERM, CALL_PERM]);
    return res[SMS_PERM] === 'granted';
  } catch {
    return false;
  }
}

const granted = (perm) =>
  Platform.OS === 'android' && Emergency ? PermissionsAndroid.check(perm).catch(() => false) : false;

// Background SMS when allowed, otherwise the SMS app opens with the message ready.
async function textContacts(phones, message) {
  if (!phones.length) return 'none';
  if (await granted(SMS_PERM)) {
    try {
      await Emergency.sendSms(phones, message);
      return 'sent';
    } catch {}
  }
  if (await SMS.isAvailableAsync()) {
    try {
      await SMS.sendSMSAsync(phones, message);
      return 'opened';
    } catch {}
  }
  return 'failed';
}

async function callContact(phone) {
  if (await granted(CALL_PERM)) {
    try {
      await Emergency.call(phone);
      return;
    } catch {}
  }
  Linking.openURL(`tel:${phone}`).catch(() => {});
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
  const sms = await textContacts(phones, message);
  const caller = contacts.find((c) => c.call_on_sos); // at most one; the server keeps it that way
  if (caller) callContact(caller.phone);

  return { alert, message, error, sms, caller: caller?.name, contacts: contacts.length, latitude: lat, longitude: lng, address };
}
